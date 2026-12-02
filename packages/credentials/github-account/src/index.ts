/** GitHub account credentials, OAuth Device Flow / PAT sign-in, repository operations, and Remote API. */
import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { AuthorizationMethod } from '@deepseek-ai/dsh-authorization'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CredentialKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-tools'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import { GitHubApiClient } from './api.ts'
import { Config, resolveConfig, type ResolvedGitHubConfig } from './config.ts'
import { GitHubAccountError, toFailureResult } from './errors.ts'
import { GitHubGitOperations, type GitCommandRunner } from './git.ts'
import { registerGitHubTools, type GitHubToolsHandle } from './tools.ts'
import type {
  GitHubAccountView,
  GitHubAuthKind,
  GitHubBranch,
  GitHubCloneInput,
  GitHubCloneResult,
  GitHubCreateReleaseInput,
  GitHubCreateReleaseResult,
  GitHubCreateTagInput,
  GitHubCreateTagResult,
  GitHubDispatchWorkflowInput,
  GitHubDispatchWorkflowResult,
  GitHubDownloadArtifactInput,
  GitHubDownloadArtifactResult,
  GitHubFailureCode,
  GitHubGeneratedNotes,
  GitHubGenerateNotesInput,
  GitHubListReposInput,
  GitHubListWorkflowRunsInput,
  GitHubLocalRepoStatus,
  GitHubPushInput,
  GitHubPushResult,
  GitHubRelease,
  GitHubReleaseAsset,
  GitHubRepositoryPage,
  GitHubResult,
  GitHubWorkflow,
  GitHubWorkflowArtifact,
  GitHubWorkflowRun,
  GitHubWorkflowRunDetail,
} from './types.ts'

export { Config, resolveConfig, type ResolvedGitHubConfig } from './config.ts'
export { GitHubAccountError, redactSecrets, toFailureResult } from './errors.ts'
export { GitHubApiClient, type DeviceCodeResponse, type DeviceTokenPollResult } from './api.ts'
export { GitHubGitOperations, parseGitHubRemoteUrl, createGitRunner, type GitCommandRunner, type GitExecResult, type ParsedGitHubRemote } from './git.ts'
export type {
  GitHubAccountStatus,
  GitHubAccountView,
  GitHubAuthKind,
  GitHubBranch,
  GitHubCloneInput,
  GitHubCloneResult,
  GitHubCommitSummary,
  GitHubCreateReleaseInput,
  GitHubCreateReleaseResult,
  GitHubCreateTagInput,
  GitHubCreateTagResult,
  GitHubDispatchWorkflowInput,
  GitHubDispatchWorkflowResult,
  GitHubDownloadArtifactInput,
  GitHubDownloadArtifactResult,
  GitHubFailureCode,
  GitHubGeneratedNotes,
  GitHubGenerateNotesInput,
  GitHubListReposInput,
  GitHubListWorkflowRunsInput,
  GitHubLocalRepoStatus,
  GitHubPendingDevice,
  GitHubProfile,
  GitHubPushInput,
  GitHubPushResult,
  GitHubRelease,
  GitHubReleaseAsset,
  GitHubRepository,
  GitHubRepositoryPage,
  GitHubResult,
  GitHubWorkflow,
  GitHubWorkflowArtifact,
  GitHubWorkflowJob,
  GitHubWorkflowJobStep,
  GitHubWorkflowRun,
  GitHubWorkflowRunDetail,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** GitHub account credential, repository, push, and release service. */
    githubAccount: GitHubAccount
  }
}

const storedGrantSchema = z.object({
  host: z.string().min(1),
  authKind: z.enum(['device-flow', 'pat']),
  accessToken: z.string().min(1),
  scopes: z.array(z.string()).default([]),
  profile: z.object({
    id: z.number().int().positive(),
    login: z.string().min(1),
    name: z.string().nullable(),
    avatarUrl: z.string(),
    htmlUrl: z.string(),
    email: z.string().nullable(),
  }),
})

type StoredGitHubGrant = z.infer<typeof storedGrantSchema>

interface DeviceAttempt {
  readonly controller: AbortController
  readonly expiresAt: number
  readonly userCode: string
  readonly verificationUri: string
  running: Promise<void> | undefined
}

/** Injectable runtime dependencies for testing `GitHubAccount` without external network or Git processes. */
export interface GitHubAccountDeps {
  readonly fetchImpl?: typeof fetch
  readonly gitRunner?: GitCommandRunner
  readonly extractZip?: (zipPath: string, destinationDir: string, signal?: AbortSignal) => Promise<void>
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly now?: () => number
}

function sanitizeFileSegment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '')
  return cleaned.length > 0 ? cleaned.slice(0, 100) : 'artifact'
}

async function listFilesRecursively(rootDir: string): Promise<string[]> {
  const results: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
      } else if (entry.isFile()) {
        results.push(fullPath)
      }
    }
  }
  await walk(rootDir)
  return results.sort()
}

function defaultExtractZip(zipPath: string, destinationDir: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const isWin = process.platform === 'win32'
    const command = isWin ? 'tar' : 'unzip'
    const args = isWin ? ['-xf', zipPath, '-C', destinationDir] : ['-o', zipPath, '-d', destinationDir]
    const child = spawn(command, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stderr = ''
    const onAbort = (): void => {
      try { child.kill('SIGTERM') } catch (_killErr) { /* already exited */ }
      rejectPromise(new GitHubAccountError('timeout', 'Artifact extraction was cancelled.'))
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4096) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      signal?.removeEventListener('abort', onAbort)
      rejectPromise(new GitHubAccountError('unknown', `Failed to launch "${command}" for ZIP extraction: ${error.message}`, { cause: error }))
    })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (code === 0) resolvePromise()
      else rejectPromise(new GitHubAccountError('unknown', stderr.trim() || `"${command}" exited with code ${code ?? 1}`))
    })
  })
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal.aborted) {
      rejectPromise(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolvePromise()
    }, ms)
    timer.unref?.()
    const onAbort = (): void => {
      clearTimeout(timer)
      rejectPromise(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function contentTypeForAsset(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.zip': return 'application/zip'
    case '.gz':
    case '.tgz': return 'application/gzip'
    case '.tar': return 'application/x-tar'
    case '.json': return 'application/json'
    case '.txt':
    case '.md':
    case '.sha256': return 'text/plain; charset=utf-8'
    case '.exe':
    case '.msi':
    case '.dmg':
    case '.deb':
    case '.rpm':
    case '.appimage':
    default:
      return 'application/octet-stream'
  }
}

/**
 * Host service managing GitHub OAuth Device Flow / PAT credentials, repository listing,
 * controlled Git push/clone/tag, GitHub Releases publishing, and chat tools.
 */
export class GitHubAccount extends TypertRemoteService {
  static inject = ['credentials']
  static Config = Config

  private readonly options: ResolvedGitHubConfig
  private readonly recordKey: CredentialKey
  private readonly api: GitHubApiClient
  private readonly git: GitHubGitOperations
  private readonly extractZip: (zipPath: string, destinationDir: string, signal?: AbortSignal) => Promise<void>
  private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  private readonly now: () => number
  private readonly lifetime = new AbortController()
  private readonly listeners = new Set<() => void>()
  private readonly operations = new Set<Promise<unknown>>()
  private grant: StoredGitHubGrant | undefined
  private attempt: DeviceAttempt | undefined
  private toolsHandle: GitHubToolsHandle | undefined
  private initialization: Promise<void> | undefined
  private view: GitHubAccountView

  /**
   * @param ctx - Cordis context providing `credentials` and optional `authorization`, `tools`, `workspaceRegistry`.
   * @param config - validated GitHub host, OAuth Client ID, and timeout limits.
   * @param deps - optional test doubles for `fetch`, `git`, `sleep`, and clock.
   */
  constructor(ctx: Context, config: Config, deps: GitHubAccountDeps = {}) {
    super(ctx, 'githubAccount')
    this.options = resolveConfig(config)
    this.recordKey = brandString<CredentialKey>(`github-account/${this.options.host}`)
    this.api = new GitHubApiClient(this.options, deps.fetchImpl)
    this.git = new GitHubGitOperations(this.options, deps.gitRunner)
    this.extractZip = deps.extractZip ?? defaultExtractZip
    this.sleep = deps.sleep ?? defaultSleep
    this.now = deps.now ?? (() => Date.now())
    this.view = {
      status: 'signed-out',
      host: this.options.host,
      deviceFlowConfigured: this.options.oauthClientId.length > 0,
      authKind: null,
      profile: null,
      scopes: [],
      pendingDevice: null,
      error: null,
      errorMessage: null,
    }

    ctx.inject(['authorization'], (authScope) => {
      const patMethod: AuthorizationMethod = { id: 'pat', label: 'Sign in with Personal Access Token' }
      const methods: readonly [AuthorizationMethod, ...AuthorizationMethod[]] = this.options.oauthClientId
        ? [{ id: 'device-flow', label: 'Sign in with GitHub (Device Flow)' }, patMethod]
        : [patMethod]
      authScope.effect(() => authScope.authorization.registerFlow({
        key: this.recordKey,
        label: `GitHub (${this.options.host})`,
        methods,
        run: async (session) => {
          if (session.method === 'pat') {
            const token = await session.prompt({
              kind: 'secret',
              message: `Paste a GitHub Personal Access Token for ${this.options.host}`,
            })
            const verified = await this.verifyToken(token.trim(), 'pat', session.signal)
            await session.commit({ kind: 'grant', payload: verified })
            this.applySignedInGrant(verified)
            return
          }
          const challenge = await this.api.requestDeviceCode(session.signal)
          session.notify({
            message: `Open ${challenge.verificationUri} and enter code ${challenge.userCode}`,
            url: challenge.verificationUri,
            code: challenge.userCode,
          })
          const grant = await this.pollUntilAuthorized(
            challenge.deviceCode,
            challenge.interval,
            this.now() + challenge.expiresIn * 1000,
            session.signal,
          )
          await session.commit({ kind: 'grant', payload: grant })
          this.applySignedInGrant(grant)
        },
      }), 'github-account: authorization flow')
    })

    ctx.inject(['tools', 'fs', 'workingDirectory'], (toolScope) => {
      const handle = registerGitHubTools(toolScope, {
        isSignedIn: () => this.grant !== undefined && this.view.status === 'signed-in',
        login: () => this.grant?.profile.login ?? null,
        host: () => this.options.host,
        listRepositories: (input, signal) => this.listRepositories(input, signal),
        inspectRepo: (repoDir, signal) => this.inspectLocalRepo(repoDir, signal),
        cloneRepository: (input, signal) => this.cloneRepository(input, signal),
        pushBranch: (input, signal) => this.pushBranch(input, signal),
        createRelease: (input, signal) => this.createRelease(input, signal),
        listWorkflows: (owner, repo, signal) => this.listWorkflows(owner, repo, signal),
        dispatchWorkflow: (input, signal) => this.dispatchWorkflow(input, signal),
        listWorkflowRuns: (input, signal) => this.listWorkflowRuns(input, signal),
        getWorkflowRunDetail: (owner, repo, runId, signal) => this.getWorkflowRunDetail(owner, repo, runId, signal),
        downloadArtifact: (input, signal) => this.downloadWorkflowArtifact(input, signal),
      })
      this.toolsHandle = handle
      toolScope.effect(() => () => {
        if (this.toolsHandle === handle) this.toolsHandle = undefined
      }, 'github-account: tools handle')
    })

    ctx.effect(() => async () => {
      this.lifetime.abort()
      this.abortAttempt()
      this.notifyListeners()
      await Promise.allSettled([...this.operations])
    }, 'github-account: lifetime teardown')
  }

  [Service.init](): Promise<void> {
    this.initialization = this.track(this.restore())
    return this.initialization
  }

  /**
   * Return the current GitHub access token for trusted in-process Host consumers (never sent to browsers).
   * @returns access token when signed in, or `undefined`.
   */
  getAccessToken(): string | undefined {
    return this.grant?.accessToken
  }

  /**
   * Return the GitHub host served by this instance.
   * @returns normalized GitHub hostname.
   */
  getHost(): string {
    return this.options.host
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.operations.add(promise)
    void promise.finally(() => { this.operations.delete(promise) })
    return promise
  }

  private notifyListeners(): void {
    for (const listener of this.listeners) listener()
  }

  private publish(patch: Partial<GitHubAccountView>): void {
    this.view = { ...this.view, ...patch }
    this.toolsHandle?.reconcile()
    this.notifyListeners()
  }

  private abortAttempt(): void {
    const active = this.attempt
    if (!active) return
    this.attempt = undefined
    active.controller.abort()
  }

  private applySignedInGrant(grant: StoredGitHubGrant): void {
    this.grant = grant
    this.publish({
      status: 'signed-in',
      authKind: grant.authKind,
      profile: grant.profile,
      scopes: grant.scopes,
      pendingDevice: null,
      error: null,
      errorMessage: null,
    })
  }

  private async saveGrant(grant: StoredGitHubGrant): Promise<void> {
    await this.ctx.credentials.modifyRecord(this.recordKey, () => Promise.resolve({
      kind: 'grant',
      payload: grant,
    }))
  }

  private async clearGrant(): Promise<void> {
    await this.ctx.credentials.deleteRecord(this.recordKey)
  }

  private async restore(): Promise<void> {
    try {
      const record = await this.ctx.credentials.readRecord(this.recordKey)
      if (this.lifetime.signal.aborted || record === undefined) return
      if (record.kind !== 'grant') return
      const parsed = storedGrantSchema.safeParse(record.payload)
      if (!parsed.success || parsed.data.host !== this.options.host) return
      this.applySignedInGrant(parsed.data)
    } catch (_storageError) {
      this.publish({
        status: 'signed-out',
        error: 'storage',
        errorMessage: 'Failed to read stored GitHub credentials.',
      })
    }
  }

  private async verifyToken(
    token: string,
    authKind: GitHubAuthKind,
    signal?: AbortSignal,
    grantedScopes: readonly string[] = [],
  ): Promise<StoredGitHubGrant> {
    const trimmed = token.trim()
    if (trimmed.length === 0) {
      throw new GitHubAccountError('validation', 'GitHub access token must not be empty.')
    }
    const { profile, scopes } = await this.api.getAuthenticatedUser(trimmed, signal)
    const mergedScopes = scopes.length > 0 ? [...scopes] : [...grantedScopes]
    return {
      host: this.options.host,
      authKind,
      accessToken: trimmed,
      scopes: mergedScopes,
      profile,
    }
  }

  private async pollUntilAuthorized(
    deviceCode: string,
    initialIntervalSeconds: number,
    expiresAt: number,
    signal: AbortSignal,
  ): Promise<StoredGitHubGrant> {
    let intervalSeconds = Math.max(1, initialIntervalSeconds)
    while (this.now() < expiresAt) {
      await this.sleep(intervalSeconds * 1000, signal)
      if (signal.aborted) {
        throw new GitHubAccountError('denied', 'GitHub authorization was cancelled.')
      }
      const outcome = await this.api.pollDeviceToken(deviceCode, signal)
      if (outcome.status === 'authorized') {
        return await this.verifyToken(outcome.accessToken, 'device-flow', signal, outcome.scopes)
      }
      if (outcome.status === 'expired') {
        throw new GitHubAccountError('expired', 'GitHub device code expired. Please start authorization again.')
      }
      if (outcome.status === 'denied') {
        throw new GitHubAccountError('denied', 'GitHub authorization was declined.')
      }
      if (outcome.interval !== undefined) {
        intervalSeconds = Math.max(intervalSeconds + 1, outcome.interval)
      }
    }
    throw new GitHubAccountError('expired', 'GitHub device code expired before authorization completed.')
  }

  private requireToken(): string {
    if (!this.grant) {
      throw new GitHubAccountError('unauthenticated', 'GitHub account is not signed in.')
    }
    return this.grant.accessToken
  }

  private handleAuthInvalidation(code: GitHubFailureCode, message: string): void {
    if (code !== 'unauthorized') return
    this.grant = undefined
    void this.track(this.clearGrant().catch(() => {
      this.ctx.logger.warn('github-account: failed to clear invalidated grant')
    }))
    this.publish({
      status: 'signed-out',
      authKind: null,
      profile: null,
      scopes: [],
      pendingDevice: null,
      error: 'unauthorized',
      errorMessage: message,
    })
  }

  /**
   * Read the current display-safe GitHub account snapshot.
   * @returns current sanitized account state.
   */
  @Remote
  async getState(): Promise<GitHubAccountView> {
    await this.initialization
    return this.view
  }

  /**
   * Start a GitHub OAuth Device Flow sign-in challenge and poll for completion in the background.
   * @returns updated account view carrying `userCode` and `verificationUri`.
   */
  @Remote
  async startDeviceFlow(): Promise<GitHubAccountView> {
    await this.initialization
    if (!this.options.oauthClientId) {
      this.publish({
        error: 'validation',
        errorMessage: 'GitHub OAuth Client ID is not configured.',
      })
      return this.view
    }
    this.abortAttempt()
    const controller = new AbortController()
    const combined = AbortSignal.any([this.lifetime.signal, controller.signal])
    try {
      const challenge = await this.api.requestDeviceCode(combined)
      if (combined.aborted) return this.view
      const expiresAt = this.now() + challenge.expiresIn * 1000
      const active: DeviceAttempt = {
        controller,
        expiresAt,
        userCode: challenge.userCode,
        verificationUri: challenge.verificationUri,
        running: undefined,
      }
      this.attempt = active
      this.publish({
        status: 'authorizing',
        pendingDevice: {
          userCode: challenge.userCode,
          verificationUri: challenge.verificationUri,
          expiresAt,
        },
        error: null,
        errorMessage: null,
      })
      active.running = this.track((async () => {
        try {
          const grant = await this.pollUntilAuthorized(challenge.deviceCode, challenge.interval, expiresAt, combined)
          if (this.attempt !== active || combined.aborted) return
          await this.saveGrant(grant)
          if (this.attempt !== active || combined.aborted) return
          this.attempt = undefined
          this.applySignedInGrant(grant)
        } catch (error) {
          if (this.attempt !== active || this.lifetime.signal.aborted) return
          this.attempt = undefined
          const failure = toFailureResult(error)
          this.publish({
            status: this.grant ? 'signed-in' : 'signed-out',
            pendingDevice: null,
            error: failure.ok ? null : failure.error,
            errorMessage: failure.ok ? null : failure.message,
          })
        }
      })())
      return this.view
    } catch (error) {
      const failure = toFailureResult(error)
      this.publish({
        status: this.grant ? 'signed-in' : 'signed-out',
        pendingDevice: null,
        error: failure.ok ? null : failure.error,
        errorMessage: failure.ok ? null : failure.message,
      })
      return this.view
    }
  }

  /**
   * Cancel an active Device Flow sign-in challenge.
   * @returns settled account view.
   */
  @Remote
  async cancelSignIn(): Promise<GitHubAccountView> {
    await this.initialization
    this.abortAttempt()
    this.publish({
      status: this.grant ? 'signed-in' : 'signed-out',
      pendingDevice: null,
      error: null,
      errorMessage: null,
    })
    return this.view
  }

  /**
   * Sign in with a GitHub Personal Access Token after validating it against `/user`.
   * @param token - user-supplied GitHub Personal Access Token.
   * @returns updated account view.
   */
  @Remote
  async signInWithToken(token: string): Promise<GitHubAccountView> {
    await this.initialization
    this.abortAttempt()
    try {
      const grant = await this.verifyToken(token, 'pat', this.lifetime.signal)
      await this.saveGrant(grant)
      this.applySignedInGrant(grant)
      return this.view
    } catch (error) {
      const failure = toFailureResult(error, [token])
      this.publish({
        status: this.grant ? 'signed-in' : 'signed-out',
        pendingDevice: null,
        error: failure.ok ? null : failure.error,
        errorMessage: failure.ok ? null : failure.message,
      })
      return this.view
    }
  }

  /**
   * Re-verify the stored token with GitHub and refresh profile metadata and scopes.
   * @returns updated account view.
   */
  @Remote
  async refreshProfile(): Promise<GitHubAccountView> {
    await this.initialization
    if (!this.grant) return this.view
    try {
      const updated = await this.verifyToken(this.grant.accessToken, this.grant.authKind, this.lifetime.signal, this.grant.scopes)
      await this.saveGrant(updated)
      this.applySignedInGrant(updated)
      return this.view
    } catch (error) {
      const failure = toFailureResult(error, [this.grant.accessToken])
      if (!failure.ok) {
        this.handleAuthInvalidation(failure.error, failure.message)
        if (failure.error !== 'unauthorized') {
          this.publish({ error: failure.error, errorMessage: failure.message })
        }
      }
      return this.view
    }
  }

  /**
   * Sign out and delete the locally stored GitHub credential record.
   * @returns signed-out account view.
   */
  @Remote
  async signOut(): Promise<GitHubAccountView> {
    await this.initialization
    this.abortAttempt()
    this.grant = undefined
    await this.clearGrant()
    this.publish({
      status: 'signed-out',
      authKind: null,
      profile: null,
      scopes: [],
      pendingDevice: null,
      error: null,
      errorMessage: null,
    })
    return this.view
  }

  /**
   * List repositories accessible to the signed-in GitHub account.
   * @param input - optional filter and pagination options.
   * @param signal - optional request cancellation signal.
   * @returns paginated repository list.
   */
  @Remote
  async listRepositories(
    input: GitHubListReposInput,
    signal?: AbortSignal,
  ): Promise<GitHubResult<GitHubRepositoryPage>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.api.listRepositories(this.requireToken(), input, signal)
      return { ok: true, data }
    } catch (error) {
      const failure = toFailureResult<GitHubRepositoryPage>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * List branches of one GitHub repository.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param signal - optional cancellation signal.
   * @returns repository branches.
   */
  @Remote
  async listBranches(
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<GitHubResult<readonly GitHubBranch[]>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.api.listBranches(this.requireToken(), owner, repo, signal)
      return { ok: true, data }
    } catch (error) {
      const failure = toFailureResult<readonly GitHubBranch[]>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * Inspect a local Git checkout to determine its branch, GitHub remote, and unpushed commits.
   * @param repoDir - absolute directory path to inspect.
   * @param signal - optional cancellation signal.
   * @returns structured local Git checkout status.
   */
  @Remote
  async inspectLocalRepo(repoDir: string, signal?: AbortSignal): Promise<GitHubResult<GitHubLocalRepoStatus>> {
    await this.initialization
    try {
      if (!repoDir || !repoDir.trim()) {
        throw new GitHubAccountError('validation', 'Repository directory path must not be empty.')
      }
      const data = await this.git.inspect(resolve(repoDir), signal)
      return { ok: true, data }
    } catch (error) {
      return toFailureResult<GitHubLocalRepoStatus>(error, [this.grant?.accessToken])
    }
  }

  /**
   * Clone a GitHub repository into a local parent directory and optionally register it as a workspace.
   * @param input - clone parameters.
   * @param signal - optional cancellation signal.
   * @returns cloned local directory path and optional registered workspace id.
   */
  @Remote
  async cloneRepository(input: GitHubCloneInput, signal?: AbortSignal): Promise<GitHubResult<GitHubCloneResult>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const authToken = this.requireToken()
      const parentDir = resolve(input.parentDir.trim())
      const folderName = (input.directoryName?.trim() || input.repo.trim()).replace(/[\\/]+/gu, '')
      if (!folderName || folderName === '.' || folderName === '..') {
        throw new GitHubAccountError('validation', 'Invalid clone directory name.')
      }
      const destinationDir = join(parentDir, folderName)
      const localPath = await this.git.clone(input.owner, input.repo, destinationDir, authToken, input.branch, signal)
      let workspaceId: string | null = null
      if (input.registerWorkspace !== false) {
        const registry = this.ctx.get('workspaceRegistry')
        if (registry) {
          const workspace = await registry.create(localPath, input.repo)
          workspaceId = String(workspace.id)
        }
      }
      return {
        ok: true,
        data: {
          localPath,
          owner: input.owner,
          repo: input.repo,
          branch: input.branch ?? null,
          workspaceId,
        },
      }
    } catch (error) {
      return toFailureResult<GitHubCloneResult>(error, [token])
    }
  }

  /**
   * Push a local branch to an authorized GitHub remote using ephemeral OAuth credentials.
   * @param input - push options.
   * @param signal - optional cancellation signal.
   * @returns push result summary.
   */
  @Remote
  async pushBranch(input: GitHubPushInput, signal?: AbortSignal): Promise<GitHubResult<GitHubPushResult>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.git.push(input, this.requireToken(), signal)
      return { ok: true, data }
    } catch (error) {
      return toFailureResult<GitHubPushResult>(error, [token])
    }
  }

  /**
   * Create a local Git tag and push it to an authorized GitHub remote.
   * @param input - tag creation options.
   * @param signal - optional cancellation signal.
   * @returns tag creation result.
   */
  @Remote
  async createAndPushTag(
    input: GitHubCreateTagInput,
    signal?: AbortSignal,
  ): Promise<GitHubResult<GitHubCreateTagResult>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.git.createAndPushTag(input, this.requireToken(), signal)
      return { ok: true, data }
    } catch (error) {
      return toFailureResult<GitHubCreateTagResult>(error, [token])
    }
  }

  /**
   * List recent releases for a GitHub repository.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param signal - optional cancellation signal.
   * @returns recent releases list.
   */
  @Remote
  async listReleases(
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<GitHubResult<readonly GitHubRelease[]>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.api.listReleases(this.requireToken(), owner, repo, signal)
      return { ok: true, data }
    } catch (error) {
      const failure = toFailureResult<readonly GitHubRelease[]>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * Ask GitHub to auto-generate release notes for a tag and target branch/commit.
   * @param input - release-note generation options.
   * @param signal - optional cancellation signal.
   * @returns generated release name and Markdown body.
   */
  @Remote
  async generateReleaseNotes(
    input: GitHubGenerateNotesInput,
    signal?: AbortSignal,
  ): Promise<GitHubResult<GitHubGeneratedNotes>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.api.generateReleaseNotes(this.requireToken(), input, signal)
      return { ok: true, data }
    } catch (error) {
      const failure = toFailureResult<GitHubGeneratedNotes>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * Create a GitHub release and optionally upload local build assets.
   * @param input - release metadata and optional local asset file paths.
   * @param signal - optional cancellation signal.
   * @returns created release and uploaded assets.
   */
  @Remote
  async createRelease(
    input: GitHubCreateReleaseInput,
    signal?: AbortSignal,
  ): Promise<GitHubResult<GitHubCreateReleaseResult>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const authToken = this.requireToken()
      const assetFiles: Array<{ path: string; name: string; contentType: string; bytes: Uint8Array }> = []
      for (const rawPath of input.assetPaths ?? []) {
        const trimmed = rawPath.trim()
        if (!trimmed) continue
        const absPath = resolve(trimmed)
        const info = await stat(absPath)
        if (!info.isFile()) {
          throw new GitHubAccountError('validation', `Release asset path is not a file: ${absPath}`)
        }
        if (info.size > this.options.maxAssetBytes) {
          throw new GitHubAccountError(
            'too-large',
            `Release asset "${basename(absPath)}" exceeds ${this.options.maxAssetBytes} bytes.`,
          )
        }
        const bytes = await readFile(absPath)
        assetFiles.push({
          path: absPath,
          name: basename(absPath),
          contentType: contentTypeForAsset(absPath),
          bytes,
        })
      }

      const { release, uploadUrlTemplate } = await this.api.createRelease(authToken, input, signal)
      const uploadedAssets: GitHubReleaseAsset[] = []
      if (assetFiles.length > 0 && uploadUrlTemplate) {
        for (const asset of assetFiles) {
          const uploaded = await this.api.uploadReleaseAsset(
            authToken,
            uploadUrlTemplate,
            asset.name,
            asset.contentType,
            asset.bytes,
            signal,
          )
          uploadedAssets.push(uploaded)
        }
      }

      return {
        ok: true,
        data: {
          release: { ...release, assets: [...release.assets, ...uploadedAssets] },
          uploadedAssets,
        },
      }
    } catch (error) {
      const failure = toFailureResult<GitHubCreateReleaseResult>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * List GitHub Actions workflows configured in one repository.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param signal - optional cancellation signal.
   * @returns list of workflows.
   */
  @Remote
  async listWorkflows(
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<GitHubResult<readonly GitHubWorkflow[]>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.api.listWorkflows(this.requireToken(), owner, repo, signal)
      return { ok: true, data }
    } catch (error) {
      const failure = toFailureResult<readonly GitHubWorkflow[]>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * Trigger a GitHub Actions `workflow_dispatch` event.
   * @param input - workflow id/file, git ref, and optional input parameters.
   * @param signal - optional cancellation signal.
   * @returns dispatch confirmation.
   */
  @Remote
  async dispatchWorkflow(
    input: GitHubDispatchWorkflowInput,
    signal?: AbortSignal,
  ): Promise<GitHubResult<GitHubDispatchWorkflowResult>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.api.dispatchWorkflow(this.requireToken(), input, signal)
      return { ok: true, data }
    } catch (error) {
      const failure = toFailureResult<GitHubDispatchWorkflowResult>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * List recent GitHub Actions workflow runs for a repository or workflow.
   * @param input - repository and optional filters.
   * @param signal - optional cancellation signal.
   * @returns recent workflow runs.
   */
  @Remote
  async listWorkflowRuns(
    input: GitHubListWorkflowRunsInput,
    signal?: AbortSignal,
  ): Promise<GitHubResult<readonly GitHubWorkflowRun[]>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.api.listWorkflowRuns(this.requireToken(), input, signal)
      return { ok: true, data }
    } catch (error) {
      const failure = toFailureResult<readonly GitHubWorkflowRun[]>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * Inspect one workflow run along with its jobs, step statuses, and artifacts.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param runId - numeric workflow run ID.
   * @param signal - optional cancellation signal.
   * @returns run detail including jobs and artifacts.
   */
  @Remote
  async getWorkflowRunDetail(
    owner: string,
    repo: string,
    runId: number,
    signal?: AbortSignal,
  ): Promise<GitHubResult<GitHubWorkflowRunDetail>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const data = await this.api.getWorkflowRunDetail(this.requireToken(), owner, repo, runId, signal)
      return { ok: true, data }
    } catch (error) {
      const failure = toFailureResult<GitHubWorkflowRunDetail>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * Download a GitHub Actions artifact ZIP archive to disk and optionally extract its files.
   * @param input - repository, artifact id, output directory, and extract flag.
   * @param signal - optional cancellation signal.
   * @returns saved ZIP path and optional extracted file list.
   */
  @Remote
  async downloadWorkflowArtifact(
    input: GitHubDownloadArtifactInput,
    signal?: AbortSignal,
  ): Promise<GitHubResult<GitHubDownloadArtifactResult>> {
    await this.initialization
    const token = this.grant?.accessToken
    try {
      const authToken = this.requireToken()
      const meta: GitHubWorkflowArtifact = await this.api.getArtifact(authToken, input.owner, input.repo, input.artifactId, signal)
      if (meta.expired) {
        throw new GitHubAccountError('expired', `Artifact "${meta.name}" (#${meta.id}) has expired on GitHub.`)
      }
      const outputDir = resolve(input.outputDir.trim())
      await mkdir(outputDir, { recursive: true })
      const safeName = sanitizeFileSegment(meta.name)
      const zipPath = join(outputDir, `${safeName}.zip`)
      const downloadedBytes = await this.api.downloadArtifactZip(
        authToken,
        input.owner,
        input.repo,
        input.artifactId,
        zipPath,
        signal,
      )
      let extractedDir: string | null = null
      let extractedFiles: string[] = []
      if (input.extract !== false) {
        extractedDir = join(outputDir, safeName)
        await mkdir(extractedDir, { recursive: true })
        await this.extractZip(zipPath, extractedDir, signal)
        extractedFiles = await listFilesRecursively(extractedDir)
      }
      return {
        ok: true,
        data: {
          artifactId: meta.id,
          name: meta.name,
          sizeInBytes: downloadedBytes,
          zipPath,
          extractedDir,
          extractedFiles,
        },
      }
    } catch (error) {
      const failure = toFailureResult<GitHubDownloadArtifactResult>(error, [token])
      if (!failure.ok) this.handleAuthInvalidation(failure.error, failure.message)
      return failure
    }
  }

  /**
   * Stream initial and subsequent sanitized GitHub account snapshots to connected clients.
   * @param signal - Remote subscription cancellation signal.
   * @returns async iterable of display-safe account snapshots.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<GitHubAccountView> {
    await this.initialization
    let pending = true
    let wake: (() => void) | undefined
    const notify = (): void => {
      pending = true
      wake?.()
    }
    this.listeners.add(notify)
    signal.addEventListener('abort', notify, { once: true })
    try {
      while (!signal.aborted && !this.lifetime.signal.aborted) {
        if (pending) {
          pending = false
          yield this.view
          continue
        }
        await new Promise<void>((resolvePromise) => { wake = resolvePromise })
      }
    } finally {
      this.listeners.delete(notify)
      signal.removeEventListener('abort', notify)
    }
  }
}

export default GitHubAccount
