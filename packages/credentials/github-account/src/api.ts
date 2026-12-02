/** GitHub OAuth Device Flow and REST API client over native `fetch` with strict Zod validation. */
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { z } from 'zod'
import type { ResolvedGitHubConfig } from './config.ts'
import { GitHubAccountError, redactSecrets } from './errors.ts'
import type {
  GitHubBranch,
  GitHubCreateReleaseInput,
  GitHubDispatchWorkflowInput,
  GitHubDispatchWorkflowResult,
  GitHubFailureCode,
  GitHubGeneratedNotes,
  GitHubGenerateNotesInput,
  GitHubListReposInput,
  GitHubListWorkflowRunsInput,
  GitHubProfile,
  GitHubRelease,
  GitHubReleaseAsset,
  GitHubRepository,
  GitHubRepositoryPage,
  GitHubWorkflow,
  GitHubWorkflowArtifact,
  GitHubWorkflowJob,
  GitHubWorkflowRun,
  GitHubWorkflowRunDetail,
} from './types.ts'

const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/u
const GITHUB_API_VERSION = '2022-11-28'
const USER_AGENT = 'deepseek-harness-github-account'

/** Result of initiating one GitHub OAuth Device Flow challenge. */
export interface DeviceCodeResponse {
  readonly deviceCode: string
  readonly userCode: string
  readonly verificationUri: string
  readonly expiresIn: number
  readonly interval: number
}

/** One poll outcome while exchanging a GitHub device code for an access token. */
export type DeviceTokenPollResult =
  | { readonly status: 'authorized'; readonly accessToken: string; readonly scopes: readonly string[] }
  | { readonly status: 'pending'; readonly interval?: number }
  | { readonly status: 'expired' }
  | { readonly status: 'denied' }

const deviceCodeSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().url(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().positive().optional(),
})

const deviceTokenSchema = z.union([
  z.object({
    access_token: z.string().min(1),
    token_type: z.string().optional(),
    scope: z.string().optional(),
  }),
  z.object({
    error: z.string().min(1),
    error_description: z.string().optional(),
    interval: z.number().int().positive().optional(),
  }),
])

const userSchema = z.object({
  id: z.number().int().positive(),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
  avatar_url: z.string().default(''),
  html_url: z.string().default(''),
  email: z.string().nullable().optional(),
})

const repoSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  full_name: z.string().min(1),
  owner: z.object({ login: z.string().min(1) }),
  description: z.string().nullable().optional(),
  private: z.boolean().default(false),
  default_branch: z.string().default('main'),
  html_url: z.string(),
  clone_url: z.string(),
  language: z.string().nullable().optional(),
  stargazers_count: z.number().int().nonnegative().default(0),
  updated_at: z.string().default(''),
  pushed_at: z.string().nullable().optional(),
  permissions: z.object({
    push: z.boolean().optional(),
    admin: z.boolean().optional(),
  }).optional(),
})

const branchSchema = z.object({
  name: z.string().min(1),
  commit: z.object({ sha: z.string().min(1) }),
  protected: z.boolean().default(false),
})

const releaseAssetSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  download_count: z.number().int().nonnegative().default(0),
  browser_download_url: z.string(),
  content_type: z.string().default('application/octet-stream'),
})

const releaseSchema = z.object({
  id: z.number().int().positive(),
  tag_name: z.string().min(1),
  name: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  draft: z.boolean().default(false),
  prerelease: z.boolean().default(false),
  html_url: z.string(),
  target_commitish: z.string().default(''),
  created_at: z.string().default(''),
  published_at: z.string().nullable().optional(),
  upload_url: z.string().optional(),
  assets: z.array(releaseAssetSchema).default([]),
})

const generatedNotesSchema = z.object({
  name: z.string(),
  body: z.string(),
})

const workflowSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  path: z.string(),
  state: z.string(),
  html_url: z.string().default(''),
})

const workflowRunSchema = z.object({
  id: z.number().int().positive(),
  name: z.string().nullable().optional(),
  workflow_id: z.number().int().positive(),
  run_number: z.number().int().nonnegative().default(0),
  event: z.string().default(''),
  status: z.string().nullable().optional(),
  conclusion: z.string().nullable().optional(),
  head_branch: z.string().nullable().optional(),
  head_sha: z.string().default(''),
  html_url: z.string().default(''),
  created_at: z.string().default(''),
  updated_at: z.string().default(''),
})

const workflowJobStepSchema = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable().optional(),
  number: z.number().int().nonnegative(),
})

const workflowJobSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable().optional(),
  runner_name: z.string().nullable().optional(),
  html_url: z.string().nullable().optional(),
  started_at: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional(),
  steps: z.array(workflowJobStepSchema).default([]),
})

const workflowArtifactSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  size_in_bytes: z.number().int().nonnegative().default(0),
  expired: z.boolean().default(false),
  created_at: z.string().default(''),
  expires_at: z.string().nullable().optional(),
})

function mapWorkflowRun(item: z.infer<typeof workflowRunSchema>): GitHubWorkflowRun {
  return {
    id: item.id,
    name: item.name ?? `Run #${item.run_number}`,
    workflowId: item.workflow_id,
    runNumber: item.run_number,
    event: item.event,
    status: item.status ?? 'unknown',
    conclusion: item.conclusion ?? null,
    headBranch: item.head_branch ?? null,
    headSha: item.head_sha,
    htmlUrl: item.html_url,
    createdAt: item.created_at,
    updatedAt: item.updated_at,
  }
}

function mapWorkflowArtifact(item: z.infer<typeof workflowArtifactSchema>): GitHubWorkflowArtifact {
  return {
    id: item.id,
    name: item.name,
    sizeInBytes: item.size_in_bytes,
    expired: item.expired,
    createdAt: item.created_at,
    expiresAt: item.expires_at ?? null,
  }
}

function validateSegment(label: string, value: string): string {
  const trimmed = value.trim()
  if (!REPO_SEGMENT_PATTERN.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new GitHubAccountError('validation', `Invalid GitHub ${label}: ${JSON.stringify(value)}`)
  }
  return trimmed
}

function parseScopes(raw: string | null | undefined): string[] {
  if (!raw) return []
  return raw
    .split(/[,\s]+/u)
    .map(part => part.trim())
    .filter(Boolean)
}

function mapAsset(item: z.infer<typeof releaseAssetSchema>): GitHubReleaseAsset {
  return {
    id: item.id,
    name: item.name,
    size: item.size,
    downloadCount: item.download_count,
    downloadUrl: item.browser_download_url,
    contentType: item.content_type,
  }
}

function mapRelease(item: z.infer<typeof releaseSchema>): GitHubRelease {
  return {
    id: item.id,
    tagName: item.tag_name,
    name: item.name ?? null,
    body: item.body ?? null,
    draft: item.draft,
    prerelease: item.prerelease,
    htmlUrl: item.html_url,
    targetCommitish: item.target_commitish,
    createdAt: item.created_at,
    publishedAt: item.published_at ?? null,
    assets: item.assets.map(mapAsset),
  }
}

function mapRepository(item: z.infer<typeof repoSchema>): GitHubRepository {
  return {
    id: item.id,
    owner: item.owner.login,
    name: item.name,
    fullName: item.full_name,
    description: item.description ?? null,
    private: item.private,
    defaultBranch: item.default_branch,
    htmlUrl: item.html_url,
    cloneUrl: item.clone_url,
    language: item.language ?? null,
    stargazersCount: item.stargazers_count,
    updatedAt: item.updated_at,
    pushedAt: item.pushed_at ?? null,
    canPush: item.permissions?.push ?? false,
    isAdmin: item.permissions?.admin ?? false,
  }
}

function hasNextLink(linkHeader: string | null): boolean {
  return linkHeader !== null && /<[^>]+>;\s*rel="next"/u.test(linkHeader)
}

function extractApiErrorMessage(bodyText: string, status: number): string {
  try {
    const parsed: unknown = JSON.parse(bodyText)
    if (typeof parsed === 'object' && parsed !== null && 'message' in parsed && typeof parsed.message === 'string') {
      const details = 'errors' in parsed && Array.isArray(parsed.errors)
        ? parsed.errors
          .map((entry: unknown) => {
            if (typeof entry === 'object' && entry !== null && 'message' in entry && typeof entry.message === 'string') {
              return entry.message
            }
            return null
          })
          .filter((item): item is string => item !== null)
        : []
      return details.length > 0 ? `${parsed.message} (${details.join('; ')})` : parsed.message
    }
  } catch (_notJson) {
    // Fall back to plain body text when GitHub returns HTML or plain text.
  }
  const trimmed = bodyText.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 300) : `GitHub HTTP ${status}`
}

function classifyHttpStatus(status: number, headers: Headers, mutation: boolean): GitHubFailureCode {
  if (status === 401) return 'unauthorized'
  if (status === 403) {
    if (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')) return 'rate-limited'
    return 'forbidden'
  }
  if (status === 404) return 'not-found'
  if (status === 409) return 'conflict'
  if (status === 422) return 'validation'
  if (status === 429) return 'rate-limited'
  if (status >= 500) return mutation ? 'unknown' : 'network'
  return mutation ? 'unknown' : 'network'
}

/** HTTP client encapsulating GitHub Device Flow and REST API calls. */
export class GitHubApiClient {
  private readonly fetchImpl: typeof fetch

  /**
   * @param config - validated deployment configuration.
   * @param fetchImpl - injectable `fetch` implementation for deterministic testing.
   */
  constructor(
    private readonly config: ResolvedGitHubConfig,
    fetchImpl: typeof fetch = globalThis.fetch,
  ) {
    this.fetchImpl = fetchImpl
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    signal: AbortSignal | undefined,
    mutation: boolean,
    secret?: string,
    timeoutMs: number = this.config.requestTimeoutMs,
  ): Promise<Response> {
    const timeoutController = new AbortController()
    const timer = setTimeout(() => { timeoutController.abort() }, timeoutMs)
    timer.unref?.()
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutController.signal])
      : timeoutController.signal
    try {
      return await this.fetchImpl(url, { ...init, signal: combinedSignal })
    } catch (error) {
      if (timeoutController.signal.aborted && !signal?.aborted) {
        throw new GitHubAccountError(
          mutation ? 'unknown' : 'timeout',
          mutation
            ? 'GitHub write request timed out; verify the current state on GitHub before retrying.'
            : 'GitHub request timed out.',
          { cause: error },
        )
      }
      if (signal?.aborted) {
        throw new GitHubAccountError(
          mutation ? 'unknown' : 'timeout',
          mutation
            ? 'GitHub write request was cancelled while in flight; verify the current state on GitHub.'
            : 'GitHub request was cancelled.',
          { cause: error },
        )
      }
      const message = error instanceof Error ? redactSecrets(error.message, [secret]) : 'Network error'
      throw new GitHubAccountError(
        mutation ? 'unknown' : 'network',
        mutation
          ? `GitHub write request did not complete cleanly (${message}); verify on GitHub before retrying.`
          : `Failed to reach GitHub: ${message}`,
        { cause: error },
      )
    } finally {
      clearTimeout(timer)
    }
  }

  private async apiJson<S extends z.ZodType>(
    path: string,
    token: string,
    schema: S,
    options: {
      method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
      body?: Record<string, unknown>
      mutation?: boolean
      signal?: AbortSignal | undefined
    } = {},
  ): Promise<{ data: z.infer<S>; headers: Headers }> {
    const mutation = options.mutation ?? (options.method !== undefined && options.method !== 'GET')
    const url = `${this.config.apiBaseUrl}${path}`
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'User-Agent': USER_AGENT,
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
    }
    const init: RequestInit = {
      method: options.method ?? 'GET',
      headers,
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(options.body)
    }
    const response = await this.fetchWithTimeout(url, init, options.signal, mutation, token)
    const raw = await response.text()
    if (!response.ok) {
      const code = classifyHttpStatus(response.status, response.headers, mutation)
      const message = redactSecrets(extractApiErrorMessage(raw, response.status), [token])
      throw new GitHubAccountError(code, message)
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (error) {
      throw new GitHubAccountError(
        mutation ? 'unknown' : 'network',
        'GitHub returned malformed JSON response.',
        { cause: error },
      )
    }
    const checked = schema.safeParse(parsedJson)
    if (!checked.success) {
      throw new GitHubAccountError(
        mutation ? 'unknown' : 'network',
        `Unexpected GitHub response schema: ${checked.error.issues[0]?.message ?? 'invalid payload'}`,
      )
    }
    return { data: checked.data, headers: response.headers }
  }

  /**
   * Request a new OAuth Device Flow challenge from GitHub.
   * @param signal - optional abort signal.
   * @returns device code, user code, verification URL, expiry, and poll interval.
   */
  async requestDeviceCode(signal?: AbortSignal): Promise<DeviceCodeResponse> {
    if (!this.config.oauthClientId) {
      throw new GitHubAccountError('validation', 'GitHub OAuth Client ID is not configured.')
    }
    const form = new URLSearchParams({
      client_id: this.config.oauthClientId,
      ...(this.config.oauthScopes.length > 0 ? { scope: this.config.oauthScopes.join(' ') } : {}),
    })
    const response = await this.fetchWithTimeout(
      `${this.config.webOrigin}/login/device/code`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT,
        },
        body: form.toString(),
      },
      signal,
      false,
    )
    const raw = await response.text()
    if (!response.ok) {
      throw new GitHubAccountError(
        classifyHttpStatus(response.status, response.headers, false),
        extractApiErrorMessage(raw, response.status),
      )
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (error) {
      throw new GitHubAccountError('network', 'GitHub device-code endpoint returned invalid JSON.', { cause: error })
    }
    const checked = deviceCodeSchema.safeParse(parsedJson)
    if (!checked.success) {
      throw new GitHubAccountError('network', extractApiErrorMessage(raw, response.status))
    }
    return {
      deviceCode: checked.data.device_code,
      userCode: checked.data.user_code,
      verificationUri: checked.data.verification_uri,
      expiresIn: checked.data.expires_in,
      interval: checked.data.interval ?? 5,
    }
  }

  /**
   * Poll GitHub once for completion of an active Device Flow challenge.
   * @param deviceCode - opaque device code returned by {@link requestDeviceCode}.
   * @param signal - optional abort signal.
   * @returns authorization status, token, or retry interval adjustment.
   */
  async pollDeviceToken(deviceCode: string, signal?: AbortSignal): Promise<DeviceTokenPollResult> {
    const form = new URLSearchParams({
      client_id: this.config.oauthClientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    })
    const response = await this.fetchWithTimeout(
      `${this.config.webOrigin}/login/oauth/access_token`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': USER_AGENT,
        },
        body: form.toString(),
      },
      signal,
      false,
      deviceCode,
    )
    const raw = await response.text()
    if (!response.ok) {
      throw new GitHubAccountError(
        classifyHttpStatus(response.status, response.headers, false),
        redactSecrets(extractApiErrorMessage(raw, response.status), [deviceCode]),
      )
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (error) {
      throw new GitHubAccountError('network', 'GitHub token endpoint returned invalid JSON.', { cause: error })
    }
    const checked = deviceTokenSchema.safeParse(parsedJson)
    if (!checked.success) {
      throw new GitHubAccountError('network', 'Unexpected response from GitHub OAuth token endpoint.')
    }
    if ('access_token' in checked.data) {
      return {
        status: 'authorized',
        accessToken: checked.data.access_token,
        scopes: parseScopes(checked.data.scope),
      }
    }
    switch (checked.data.error) {
      case 'authorization_pending':
        return { status: 'pending' }
      case 'slow_down':
        return { status: 'pending', ...(checked.data.interval !== undefined ? { interval: checked.data.interval } : {}) }
      case 'expired_token':
        return { status: 'expired' }
      case 'access_denied':
        return { status: 'denied' }
      default:
        throw new GitHubAccountError('unauthorized', checked.data.error_description ?? checked.data.error)
    }
  }

  /**
   * Read the authenticated user's profile and granted OAuth scopes.
   * @param token - GitHub access token.
   * @param signal - optional abort signal.
   * @returns user profile and parsed `X-OAuth-Scopes`.
   */
  async getAuthenticatedUser(
    token: string,
    signal?: AbortSignal,
  ): Promise<{ profile: GitHubProfile; scopes: readonly string[] }> {
    const { data, headers } = await this.apiJson('/user', token, userSchema, { signal })
    return {
      profile: {
        id: data.id,
        login: data.login,
        name: data.name ?? null,
        avatarUrl: data.avatar_url,
        htmlUrl: data.html_url || `${this.config.webOrigin}/${data.login}`,
        email: data.email ?? null,
      },
      scopes: parseScopes(headers.get('x-oauth-scopes')),
    }
  }

  /**
   * List repositories accessible to the signed-in user with optional search and visibility filters.
   * @param token - GitHub access token.
   * @param input - pagination and filtering parameters.
   * @param signal - optional abort signal.
   * @returns bounded repository page.
   */
  async listRepositories(
    token: string,
    input: GitHubListReposInput = {},
    signal?: AbortSignal,
  ): Promise<GitHubRepositoryPage> {
    const page = Math.max(1, Math.floor(input.page ?? 1))
    const requestedPerPage = input.perPage ?? this.config.maxReposPerPage
    const perPage = Math.max(1, Math.min(this.config.maxReposPerPage, Math.floor(requestedPerPage)))
    const visibility = input.visibility ?? 'all'
    const query = input.query?.trim().toLowerCase() ?? ''

    if (query.length > 0) {
      const fetchPerPage = Math.min(100, Math.max(perPage, 50))
      const params = new URLSearchParams({
        affiliation: 'owner,collaborator,organization_member',
        visibility,
        sort: 'updated',
        direction: 'desc',
        per_page: String(fetchPerPage),
        page: '1',
      })
      const { data } = await this.apiJson(`/user/repos?${params.toString()}`, token, z.array(repoSchema), { signal })
      const filtered = data
        .map(mapRepository)
        .filter(repo => repo.fullName.toLowerCase().includes(query)
          || (repo.description?.toLowerCase().includes(query) ?? false))
      const start = (page - 1) * perPage
      const slice = filtered.slice(start, start + perPage)
      return {
        repositories: slice,
        page,
        perPage,
        hasMore: start + perPage < filtered.length,
      }
    }

    const params = new URLSearchParams({
      affiliation: 'owner,collaborator,organization_member',
      visibility,
      sort: 'updated',
      direction: 'desc',
      per_page: String(perPage),
      page: String(page),
    })
    const { data, headers } = await this.apiJson(`/user/repos?${params.toString()}`, token, z.array(repoSchema), { signal })
    return {
      repositories: data.map(mapRepository),
      page,
      perPage,
      hasMore: hasNextLink(headers.get('link')),
    }
  }

  /**
   * List branches for one GitHub repository.
   * @param token - GitHub access token.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param signal - optional abort signal.
   * @returns up to 100 branches.
   */
  async listBranches(
    token: string,
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<readonly GitHubBranch[]> {
    const safeOwner = validateSegment('owner', owner)
    const safeRepo = validateSegment('repo', repo)
    const { data } = await this.apiJson(
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/branches?per_page=100`,
      token,
      z.array(branchSchema),
      { signal },
    )
    return data.map(item => ({ name: item.name, sha: item.commit.sha, protected: item.protected }))
  }

  /**
   * List recent releases for one GitHub repository.
   * @param token - GitHub access token.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param signal - optional abort signal.
   * @returns up to 30 recent releases.
   */
  async listReleases(
    token: string,
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<readonly GitHubRelease[]> {
    const safeOwner = validateSegment('owner', owner)
    const safeRepo = validateSegment('repo', repo)
    const { data } = await this.apiJson(
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/releases?per_page=30`,
      token,
      z.array(releaseSchema),
      { signal },
    )
    return data.map(mapRelease)
  }

  /**
   * Ask GitHub to auto-generate release notes for a tag and target branch/commit.
   * @param token - GitHub access token.
   * @param input - repository and tag parameters.
   * @param signal - optional abort signal.
   * @returns generated release title and Markdown notes.
   */
  async generateReleaseNotes(
    token: string,
    input: GitHubGenerateNotesInput,
    signal?: AbortSignal,
  ): Promise<GitHubGeneratedNotes> {
    const safeOwner = validateSegment('owner', input.owner)
    const safeRepo = validateSegment('repo', input.repo)
    const tagName = input.tagName.trim()
    if (tagName.length === 0) {
      throw new GitHubAccountError('validation', 'Tag name must not be empty.')
    }
    const { data } = await this.apiJson(
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/releases/generate-notes`,
      token,
      generatedNotesSchema,
      {
        method: 'POST',
        mutation: false,
        signal,
        body: {
          tag_name: tagName,
          ...(input.targetCommitish?.trim() ? { target_commitish: input.targetCommitish.trim() } : {}),
          ...(input.previousTagName?.trim() ? { previous_tag_name: input.previousTagName.trim() } : {}),
        },
      },
    )
    return data
  }

  /**
   * Create a new GitHub release; never retried automatically on indeterminate errors.
   * @param token - GitHub access token.
   * @param input - release creation parameters.
   * @param signal - optional abort signal.
   * @returns created release and its raw upload URL template.
   */
  async createRelease(
    token: string,
    input: GitHubCreateReleaseInput,
    signal?: AbortSignal,
  ): Promise<{ release: GitHubRelease; uploadUrlTemplate: string | null }> {
    const safeOwner = validateSegment('owner', input.owner)
    const safeRepo = validateSegment('repo', input.repo)
    const tagName = input.tagName.trim()
    if (tagName.length === 0) {
      throw new GitHubAccountError('validation', 'Tag name must not be empty.')
    }
    const { data } = await this.apiJson(
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/releases`,
      token,
      releaseSchema,
      {
        method: 'POST',
        mutation: true,
        signal,
        body: {
          tag_name: tagName,
          ...(input.targetCommitish?.trim() ? { target_commitish: input.targetCommitish.trim() } : {}),
          ...(input.name?.trim() ? { name: input.name.trim() } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          draft: input.draft ?? false,
          prerelease: input.prerelease ?? false,
          generate_release_notes: input.generateReleaseNotes ?? false,
        },
      },
    )
    return {
      release: mapRelease(data),
      uploadUrlTemplate: data.upload_url ?? null,
    }
  }

  /**
   * Upload one binary asset to an existing GitHub release; never retried automatically.
   * @param token - GitHub access token.
   * @param uploadUrlTemplate - `upload_url` template returned by GitHub release creation.
   * @param assetName - display filename on the release.
   * @param contentType - MIME content type.
   * @param bytes - file contents within `maxAssetBytes`.
   * @param signal - optional abort signal.
   * @returns uploaded release asset metadata.
   */
  async uploadReleaseAsset(
    token: string,
    uploadUrlTemplate: string,
    assetName: string,
    contentType: string,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<GitHubReleaseAsset> {
    if (bytes.byteLength > this.config.maxAssetBytes) {
      throw new GitHubAccountError(
        'too-large',
        `Release asset "${assetName}" exceeds the ${this.config.maxAssetBytes} byte limit.`,
      )
    }
    const baseUrl = uploadUrlTemplate.replace(/\{[^}]*\}$/u, '')
    const uploadUrl = new URL(baseUrl)
    uploadUrl.searchParams.set('name', assetName)
    const response = await this.fetchWithTimeout(
      uploadUrl.toString(),
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'Content-Type': contentType,
          'User-Agent': USER_AGENT,
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
        },
        body: Buffer.from(bytes),
      },
      signal,
      true,
      token,
    )
    const raw = await response.text()
    if (!response.ok) {
      throw new GitHubAccountError(
        classifyHttpStatus(response.status, response.headers, true),
        redactSecrets(extractApiErrorMessage(raw, response.status), [token]),
      )
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(raw)
    } catch (error) {
      throw new GitHubAccountError('unknown', 'GitHub asset upload returned malformed JSON.', { cause: error })
    }
    const checked = releaseAssetSchema.safeParse(parsedJson)
    if (!checked.success) {
      throw new GitHubAccountError('unknown', 'Unexpected GitHub release asset response.')
    }
    return mapAsset(checked.data)
  }

  /**
   * List GitHub Actions workflows configured in a repository.
   * @param token - GitHub access token.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param signal - optional abort signal.
   * @returns repository workflows.
   */
  async listWorkflows(
    token: string,
    owner: string,
    repo: string,
    signal?: AbortSignal,
  ): Promise<readonly GitHubWorkflow[]> {
    const safeOwner = validateSegment('owner', owner)
    const safeRepo = validateSegment('repo', repo)
    const { data } = await this.apiJson(
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/actions/workflows?per_page=100`,
      token,
      z.object({ workflows: z.array(workflowSchema).default([]) }),
      { signal },
    )
    return data.workflows.map(item => ({
      id: item.id,
      name: item.name,
      path: item.path,
      state: item.state,
      htmlUrl: item.html_url,
    }))
  }

  /**
   * Trigger a GitHub Actions `workflow_dispatch` event; never retried automatically.
   * @param token - GitHub access token (requires `workflow` scope for `.github/workflows`).
   * @param input - workflow identifier, git ref, and optional dispatch inputs.
   * @param signal - optional abort signal.
   * @returns dispatch confirmation timestamp.
   */
  async dispatchWorkflow(
    token: string,
    input: GitHubDispatchWorkflowInput,
    signal?: AbortSignal,
  ): Promise<GitHubDispatchWorkflowResult> {
    const safeOwner = validateSegment('owner', input.owner)
    const safeRepo = validateSegment('repo', input.repo)
    const workflowId = input.workflowId.trim()
    const ref = input.ref.trim()
    if (workflowId.length === 0) {
      throw new GitHubAccountError('validation', 'Workflow id or filename must not be empty.')
    }
    if (ref.length === 0) {
      throw new GitHubAccountError('validation', 'Git ref (branch or tag) must not be empty.')
    }
    const url = `${this.config.apiBaseUrl}/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`
    const response = await this.fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': USER_AGENT,
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
        },
        body: JSON.stringify({
          ref,
          ...(input.inputs && Object.keys(input.inputs).length > 0 ? { inputs: input.inputs } : {}),
        }),
      },
      signal,
      true,
      token,
    )
    if (!response.ok) {
      const raw = await response.text()
      const code = classifyHttpStatus(response.status, response.headers, true)
      const message = redactSecrets(extractApiErrorMessage(raw, response.status), [token])
      throw new GitHubAccountError(code, message)
    }
    return {
      owner: safeOwner,
      repo: safeRepo,
      workflowId,
      ref,
      dispatchedAt: new Date().toISOString(),
    }
  }

  /**
   * List recent GitHub Actions workflow runs for a repository or specific workflow.
   * @param token - GitHub access token.
   * @param input - repository and optional workflow/branch/status filters.
   * @param signal - optional abort signal.
   * @returns recent workflow runs ordered newest first.
   */
  async listWorkflowRuns(
    token: string,
    input: GitHubListWorkflowRunsInput,
    signal?: AbortSignal,
  ): Promise<readonly GitHubWorkflowRun[]> {
    const safeOwner = validateSegment('owner', input.owner)
    const safeRepo = validateSegment('repo', input.repo)
    const perPage = Math.max(1, Math.min(50, Math.floor(input.perPage ?? 15)))
    const params = new URLSearchParams({ per_page: String(perPage) })
    if (input.branch?.trim()) params.set('branch', input.branch.trim())
    if (input.event?.trim()) params.set('event', input.event.trim())
    if (input.status?.trim()) params.set('status', input.status.trim())
    const basePath = input.workflowId?.trim()
      ? `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/actions/workflows/${encodeURIComponent(input.workflowId.trim())}/runs`
      : `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/actions/runs`
    const { data } = await this.apiJson(
      `${basePath}?${params.toString()}`,
      token,
      z.object({ workflow_runs: z.array(workflowRunSchema).default([]) }),
      { signal },
    )
    return data.workflow_runs.map(mapWorkflowRun)
  }

  /**
   * Inspect one workflow run together with its jobs, steps, and produced artifacts.
   * @param token - GitHub access token.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param runId - numeric GitHub Actions run ID.
   * @param signal - optional abort signal.
   * @returns run status, job list, and artifact list.
   */
  async getWorkflowRunDetail(
    token: string,
    owner: string,
    repo: string,
    runId: number,
    signal?: AbortSignal,
  ): Promise<GitHubWorkflowRunDetail> {
    const safeOwner = validateSegment('owner', owner)
    const safeRepo = validateSegment('repo', repo)
    if (!Number.isSafeInteger(runId) || runId <= 0) {
      throw new GitHubAccountError('validation', 'Workflow run id must be a positive integer.')
    }
    const prefix = `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/actions/runs/${runId}`
    const [runRes, jobsRes, artifactsRes] = await Promise.all([
      this.apiJson(prefix, token, workflowRunSchema, { signal }),
      this.apiJson(`${prefix}/jobs?per_page=100`, token, z.object({ jobs: z.array(workflowJobSchema).default([]) }), { signal }),
      this.apiJson(`${prefix}/artifacts?per_page=100`, token, z.object({ artifacts: z.array(workflowArtifactSchema).default([]) }), { signal }),
    ])
    const jobs: GitHubWorkflowJob[] = jobsRes.data.jobs.map(job => ({
      id: job.id,
      name: job.name,
      status: job.status,
      conclusion: job.conclusion ?? null,
      runnerName: job.runner_name ?? null,
      htmlUrl: job.html_url ?? null,
      startedAt: job.started_at ?? null,
      completedAt: job.completed_at ?? null,
      steps: job.steps.map(step => ({
        name: step.name,
        status: step.status,
        conclusion: step.conclusion ?? null,
        number: step.number,
      })),
    }))
    return {
      run: mapWorkflowRun(runRes.data),
      jobs,
      artifacts: artifactsRes.data.artifacts.map(mapWorkflowArtifact),
    }
  }

  /**
   * Read metadata for a single GitHub Actions artifact.
   * @param token - GitHub access token.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param artifactId - numeric artifact ID.
   * @param signal - optional abort signal.
   * @returns artifact metadata.
   */
  async getArtifact(
    token: string,
    owner: string,
    repo: string,
    artifactId: number,
    signal?: AbortSignal,
  ): Promise<GitHubWorkflowArtifact> {
    const safeOwner = validateSegment('owner', owner)
    const safeRepo = validateSegment('repo', repo)
    if (!Number.isSafeInteger(artifactId) || artifactId <= 0) {
      throw new GitHubAccountError('validation', 'Artifact id must be a positive integer.')
    }
    const { data } = await this.apiJson(
      `/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/actions/artifacts/${artifactId}`,
      token,
      workflowArtifactSchema,
      { signal },
    )
    return mapWorkflowArtifact(data)
  }

  /**
   * Stream a GitHub Actions artifact ZIP archive directly to disk without forwarding the GitHub token to third-party storage hosts.
   * @param token - GitHub access token.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param artifactId - numeric artifact ID.
   * @param destinationPath - local file path where the ZIP archive will be written.
   * @param signal - optional abort signal.
   * @returns downloaded byte count.
   */
  async downloadArtifactZip(
    token: string,
    owner: string,
    repo: string,
    artifactId: number,
    destinationPath: string,
    signal?: AbortSignal,
  ): Promise<number> {
    const safeOwner = validateSegment('owner', owner)
    const safeRepo = validateSegment('repo', repo)
    const apiUrl = `${this.config.apiBaseUrl}/repos/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}/actions/artifacts/${artifactId}/zip`
    const first = await this.fetchWithTimeout(
      apiUrl,
      {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': USER_AGENT,
          'X-GitHub-Api-Version': GITHUB_API_VERSION,
        },
      },
      signal,
      false,
      token,
      this.config.artifactDownloadTimeoutMs,
    )

    let downloadResponse: Response = first
    if (first.status >= 300 && first.status < 400) {
      const location = first.headers.get('location')
      if (!location) {
        throw new GitHubAccountError('network', 'GitHub artifact download redirect lacked a Location header.')
      }
      // Do NOT send the GitHub Authorization header to the pre-signed Azure/blob storage redirect URL.
      downloadResponse = await this.fetchWithTimeout(
        location,
        {
          method: 'GET',
          redirect: 'follow',
          headers: { 'User-Agent': USER_AGENT },
        },
        signal,
        false,
        token,
        this.config.artifactDownloadTimeoutMs,
      )
    }

    if (!downloadResponse.ok) {
      const raw = await downloadResponse.text()
      throw new GitHubAccountError(
        classifyHttpStatus(downloadResponse.status, downloadResponse.headers, false),
        redactSecrets(extractApiErrorMessage(raw, downloadResponse.status), [token]),
      )
    }

    const declaredLength = Number.parseInt(downloadResponse.headers.get('content-length') ?? '', 10)
    if (Number.isFinite(declaredLength) && declaredLength > this.config.maxArtifactBytes) {
      throw new GitHubAccountError(
        'too-large',
        `Artifact archive (${declaredLength} bytes) exceeds maxArtifactBytes (${this.config.maxArtifactBytes}).`,
      )
    }

    if (!downloadResponse.body) {
      throw new GitHubAccountError('network', 'GitHub artifact download returned an empty body.')
    }

    let writtenBytes = 0
    const fileStream = createWriteStream(destinationPath)
    const nodeWritable = Writable.toWeb(fileStream)
    const reader = downloadResponse.body.getReader()
    const writer = nodeWritable.getWriter()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        writtenBytes += value.byteLength
        if (writtenBytes > this.config.maxArtifactBytes) {
          throw new GitHubAccountError(
            'too-large',
            `Artifact archive exceeded maxArtifactBytes (${this.config.maxArtifactBytes}).`,
          )
        }
        await writer.write(value)
      }
      await writer.close()
      return writtenBytes
    } catch (error) {
      try { await writer.abort(error) } catch (_abortErr) { /* best-effort stream abort */ }
      try { await rm(destinationPath, { force: true }) } catch (_rmErr) { /* best-effort partial file cleanup */ }
      if (error instanceof GitHubAccountError) throw error
      throw new GitHubAccountError(
        'network',
        redactSecrets(error instanceof Error ? error.message : 'Failed while saving artifact archive.', [token]),
        { cause: error },
      )
    } finally {
      reader.releaseLock()
    }
  }
}
