/** Controlled host Git operations with ephemeral `GIT_ASKPASS` credential injection and host validation. */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { ResolvedGitHubConfig } from './config.ts'
import { GitHubAccountError, redactSecrets } from './errors.ts'
import type {
  GitHubCommitSummary,
  GitHubCreateTagInput,
  GitHubCreateTagResult,
  GitHubLocalRepoStatus,
  GitHubPushInput,
  GitHubPushResult,
} from './types.ts'

const SAFE_REF_PATTERN = /^(?!-)[A-Za-z0-9._/@+-]+$/u
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/u
const SENSITIVE_ENV_PATTERN = /^(DSH_|GH_TOKEN$|GITHUB_TOKEN$|GIT_ASKPASS$|SSH_ASKPASS$)|KEY|PASSWORD|SECRET|TOKEN/iu

/** Parsed Git remote identifying a GitHub host, owner, and repository. */
export interface ParsedGitHubRemote {
  readonly host: string
  readonly owner: string
  readonly repo: string
  readonly isSsh: boolean
}

/** Captured output of one bounded local Git command execution. */
export interface GitExecResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/** Injectable Git command executor signature for deterministic testing. */
export type GitCommandRunner = (options: {
  readonly args: readonly string[]
  readonly cwd?: string | undefined
  readonly token?: string | undefined
  readonly mutation: boolean
  readonly signal?: AbortSignal | undefined
}) => Promise<GitExecResult>

/**
 * Parse an HTTPS, HTTP, SSH, or SCP-style Git remote URL into `{ host, owner, repo }`.
 * @param rawUrl - Git remote URL from `git remote -v`.
 * @returns parsed remote metadata, or `null` if not a two-segment repository URL.
 */
export function parseGitHubRemoteUrl(rawUrl: string): ParsedGitHubRemote | null {
  const trimmed = rawUrl.trim()
  const scpMatch = /^[^@\s/]+@([^:\s/]+):([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/u.exec(trimmed)
  if (scpMatch) {
    const [, host, owner, repo] = scpMatch
    if (host && owner && repo) {
      return { host: host.toLowerCase(), owner, repo, isSsh: true }
    }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch (_invalidUrl) {
    return null
  }
  const protocol = parsed.protocol.toLowerCase()
  if (protocol !== 'https:' && protocol !== 'http:' && protocol !== 'ssh:' && protocol !== 'git:') {
    return null
  }
  const segments = parsed.pathname.replace(/^\/+|\/+$/gu, '').split('/')
  if (segments.length !== 2) return null
  const owner = segments[0]
  const repo = segments[1]?.replace(/\.git$/u, '')
  if (!owner || !repo) return null
  const host = protocol === 'http:' || protocol === 'https:'
    ? parsed.host.toLowerCase()
    : parsed.hostname.toLowerCase()
  return { host, owner, repo, isSsh: protocol === 'ssh:' }
}

function sanitizeEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (SENSITIVE_ENV_PATTERN.test(key)) continue
    env[key] = value
  }
  env.GIT_TERMINAL_PROMPT = '0'
  env.GCM_INTERACTIVE = 'never'
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.LC_ALL = 'C'
  return env
}

function createEphemeralAskPass(token: string): { askPassPath: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-gh-askpass-'))
  const secretPath = join(dir, 'token')
  const scriptPath = join(dir, 'askpass.mjs')
  writeFileSync(secretPath, token, { encoding: 'utf8', mode: 0o600 })
  const helperCode = [
    'import { readFileSync } from "node:fs";',
    'const prompt = (process.argv[2] ?? "").toLowerCase();',
    'if (prompt.includes("username")) { process.stdout.write("x-access-token\\n"); }',
    `else { process.stdout.write(readFileSync(${JSON.stringify(secretPath)}, "utf8") + "\\n"); }`,
  ].join('\n')
  writeFileSync(scriptPath, helperCode, { encoding: 'utf8', mode: 0o600 })

  let askPassPath: string
  if (process.platform === 'win32') {
    askPassPath = join(dir, 'askpass.cmd')
    writeFileSync(
      askPassPath,
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`,
      { encoding: 'utf8', mode: 0o600 },
    )
  } else {
    askPassPath = join(dir, 'askpass.sh')
    writeFileSync(
      askPassPath,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)} "$@"\n`,
      { encoding: 'utf8', mode: 0o700 },
    )
  }

  return {
    askPassPath,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch (_cleanupError) {
        // Best-effort cleanup of temp askpass directory.
      }
    },
  }
}

/**
 * Create the default bounded host Git command runner.
 * @param config - validated GitHub deployment config.
 * @returns executable runner that enforces timeouts, output caps, and ephemeral `GIT_ASKPASS`.
 */
export function createGitRunner(config: ResolvedGitHubConfig): GitCommandRunner {
  return async ({ args, cwd, token, mutation, signal }) => {
    const env = sanitizeEnv()
    let cleanupAskPass: (() => void) | undefined
    const effectiveArgs: string[] = []
    if (token !== undefined) {
      const helper = createEphemeralAskPass(token)
      cleanupAskPass = helper.cleanup
      env.GIT_ASKPASS = helper.askPassPath
      // Allow HTTPS OAuth token auth even when a local checkout uses an SSH remote on the same host.
      effectiveArgs.push(
        '-c', 'credential.helper=',
        '-c', `url.${config.webOrigin}/.insteadOf=git@${config.host}:`,
        '-c', `url.${config.webOrigin}/.insteadOf=ssh://git@${config.host}/`,
      )
    }
    effectiveArgs.push(...args)

    try {
      return await new Promise<GitExecResult>((resolvePromise, rejectPromise) => {
        const child = spawn(config.gitCommand, effectiveArgs, {
          cwd,
          env,
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
        const stdoutChunks: Buffer[] = []
        const stderrChunks: Buffer[] = []
        let stdoutBytes = 0
        let stderrBytes = 0
        let settled = false
        let timedOut = false
        let overflowed = false

        const finish = (err?: Error, result?: GitExecResult): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          if (err) rejectPromise(err)
          else if (result) resolvePromise(result)
        }

        const terminate = (): void => {
          try {
            child.kill('SIGTERM')
          } catch (_killError) {
            // Process may already have exited.
          }
        }

        const onAbort = (): void => {
          terminate()
          finish(new GitHubAccountError(
            mutation ? 'unknown' : 'timeout',
            mutation
              ? 'Git operation was cancelled while in flight; check GitHub to verify whether changes were pushed.'
              : 'Git operation was cancelled.',
          ))
        }

        const timer = setTimeout(() => {
          timedOut = true
          terminate()
          finish(new GitHubAccountError(
            mutation ? 'unknown' : 'timeout',
            mutation
              ? 'Git push/tag timed out; check GitHub to verify whether it succeeded before retrying.'
              : 'Git command timed out.',
          ))
        }, config.gitTimeoutMs)
        timer.unref?.()

        if (signal?.aborted) {
          onAbort()
          return
        }
        signal?.addEventListener('abort', onAbort, { once: true })

        child.stdout.on('data', (chunk: Buffer) => {
          stdoutBytes += chunk.byteLength
          if (stdoutBytes > config.maxGitOutputBytes) {
            overflowed = true
            terminate()
            finish(new GitHubAccountError('too-large', 'Git stdout exceeded maximum capture limit.'))
            return
          }
          stdoutChunks.push(chunk)
        })

        child.stderr.on('data', (chunk: Buffer) => {
          stderrBytes += chunk.byteLength
          if (stderrBytes > config.maxGitOutputBytes) {
            overflowed = true
            terminate()
            finish(new GitHubAccountError('too-large', 'Git stderr exceeded maximum capture limit.'))
            return
          }
          stderrChunks.push(chunk)
        })

        child.on('error', (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') {
            finish(new GitHubAccountError('git-unavailable', `Git executable "${config.gitCommand}" was not found on host.`))
            return
          }
          finish(new GitHubAccountError(
            mutation ? 'unknown' : 'git-failed',
            redactSecrets(error.message, [token]),
            { cause: error },
          ))
        })

        child.on('close', (code) => {
          if (timedOut || overflowed) return
          const stdout = redactSecrets(Buffer.concat(stdoutChunks).toString('utf8'), [token])
          const stderr = redactSecrets(Buffer.concat(stderrChunks).toString('utf8'), [token])
          finish(undefined, { exitCode: code ?? 1, stdout, stderr })
        })
      })
    } finally {
      cleanupAskPass?.()
    }
  }
}

function validateRefName(label: string, value: string): string {
  const trimmed = value.trim()
  if (!SAFE_REF_PATTERN.test(trimmed) || trimmed.includes('..') || trimmed.endsWith('.lock')) {
    throw new GitHubAccountError('validation', `Invalid Git ${label}: ${JSON.stringify(value)}`)
  }
  return trimmed
}

function validateRepoSegment(label: string, value: string): string {
  const trimmed = value.trim()
  if (!REPO_SEGMENT_PATTERN.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new GitHubAccountError('validation', `Invalid GitHub ${label}: ${JSON.stringify(value)}`)
  }
  return trimmed
}

function parseRemotes(stdout: string): Map<string, string> {
  const remotes = new Map<string, string>()
  for (const line of stdout.split(/\r?\n/u)) {
    const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/u.exec(line.trim())
    if (!match) continue
    const [, name, url, kind] = match
    if (!name || !url) continue
    if (kind === 'push' || !remotes.has(name)) {
      remotes.set(name, url)
    }
  }
  return remotes
}

function parseCommitLog(stdout: string): GitHubCommitSummary[] {
  const commits: GitHubCommitSummary[] = []
  for (const line of stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue
    const [sha, shortSha, subject, author, date] = line.split('\u001f')
    if (!sha || !shortSha) continue
    commits.push({
      sha,
      shortSha,
      subject: subject ?? '',
      author: author ?? '',
      date: date ?? '',
    })
  }
  return commits
}

/** High-level controlled Git operations scoped to one GitHub host. */
export class GitHubGitOperations {
  /**
   * @param config - validated deployment configuration.
   * @param runGit - bounded Git command runner.
   */
  constructor(
    private readonly config: ResolvedGitHubConfig,
    private readonly runGit: GitCommandRunner = createGitRunner(config),
  ) {}

  /**
   * Inspect a local directory for Git branch, GitHub remote binding, dirty state, and unpushed commits.
   * @param repoDir - absolute path to inspect.
   * @param signal - optional abort signal.
   * @returns structured local checkout status.
   */
  async inspect(repoDir: string, signal?: AbortSignal): Promise<GitHubLocalRepoStatus> {
    const top = await this.runGit({ args: ['rev-parse', '--show-toplevel'], cwd: repoDir, mutation: false, signal })
    if (top.exitCode !== 0 || !top.stdout.trim()) {
      return {
        isGitRepo: false,
        rootDir: null,
        branch: null,
        detached: false,
        remoteName: null,
        remoteUrl: null,
        owner: null,
        repo: null,
        hostMatches: false,
        upstream: null,
        ahead: 0,
        behind: 0,
        dirtyFiles: 0,
        stagedFiles: 0,
        untrackedFiles: 0,
        unpushedCommits: [],
      }
    }
    const rootDir = resolve(top.stdout.trim())
    const [symRef, upstreamRes, remotesRes, statusRes] = await Promise.all([
      this.runGit({ args: ['symbolic-ref', '--quiet', '--short', 'HEAD'], cwd: rootDir, mutation: false, signal }),
      this.runGit({ args: ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], cwd: rootDir, mutation: false, signal }),
      this.runGit({ args: ['remote', '-v'], cwd: rootDir, mutation: false, signal }),
      this.runGit({ args: ['status', '--porcelain=v1'], cwd: rootDir, mutation: false, signal }),
    ])

    let branch: string | null = symRef.exitCode === 0 ? symRef.stdout.trim() || null : null
    let detached = false
    if (branch === null) {
      const headShort = await this.runGit({ args: ['rev-parse', '--short', 'HEAD'], cwd: rootDir, mutation: false, signal })
      if (headShort.exitCode === 0 && headShort.stdout.trim()) {
        branch = headShort.stdout.trim()
        detached = true
      }
    }

    const upstream = upstreamRes.exitCode === 0 ? upstreamRes.stdout.trim() || null : null
    const remotes = parseRemotes(remotesRes.stdout)
    const upstreamRemote = upstream ? upstream.split('/')[0] : undefined
    const candidateNames = [
      ...(upstreamRemote ? [upstreamRemote] : []),
      'origin',
      ...remotes.keys(),
    ]
    let remoteName: string | null = null
    let remoteUrl: string | null = null
    let parsedRemote: ParsedGitHubRemote | null = null

    for (const name of new Set(candidateNames)) {
      const url = remotes.get(name)
      if (!url) continue
      const parsed = parseGitHubRemoteUrl(url)
      if (parsed && parsed.host === this.config.host) {
        remoteName = name
        remoteUrl = url
        parsedRemote = parsed
        break
      }
      if (remoteName === null) {
        remoteName = name
        remoteUrl = url
        parsedRemote = parsed
      }
    }

    let stagedFiles = 0
    let dirtyFiles = 0
    let untrackedFiles = 0
    for (const line of statusRes.stdout.split(/\r?\n/u)) {
      if (line.length < 2) continue
      const x = line[0]
      const y = line[1]
      if (x === '?' && y === '?') {
        untrackedFiles++
        continue
      }
      if (x !== ' ' && x !== '?') stagedFiles++
      if (y !== ' ' && y !== '?') dirtyFiles++
    }

    let ahead = 0
    let behind = 0
    let unpushedCommits: GitHubCommitSummary[] = []
    if (upstream) {
      const counts = await this.runGit({
        args: ['rev-list', '--left-right', '--count', `${upstream}...HEAD`],
        cwd: rootDir,
        mutation: false,
        signal,
      })
      if (counts.exitCode === 0) {
        const parts = counts.stdout.trim().split(/\s+/u)
        behind = Number.parseInt(parts[0] ?? '0', 10) || 0
        ahead = Number.parseInt(parts[1] ?? '0', 10) || 0
      }
      if (ahead > 0) {
        const logRes = await this.runGit({
          args: ['log', `${upstream}..HEAD`, '-n', String(this.config.maxUnpushedCommits), '--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI'],
          cwd: rootDir,
          mutation: false,
          signal,
        })
        if (logRes.exitCode === 0) {
          unpushedCommits = parseCommitLog(logRes.stdout)
        }
      }
    } else if (branch !== null) {
      const logRes = await this.runGit({
        args: ['log', 'HEAD', '-n', String(this.config.maxUnpushedCommits), '--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI'],
        cwd: rootDir,
        mutation: false,
        signal,
      })
      if (logRes.exitCode === 0) {
        unpushedCommits = parseCommitLog(logRes.stdout)
        ahead = unpushedCommits.length
      }
    }

    return {
      isGitRepo: true,
      rootDir,
      branch,
      detached,
      remoteName,
      remoteUrl,
      owner: parsedRemote?.owner ?? null,
      repo: parsedRemote?.repo ?? null,
      hostMatches: parsedRemote?.host === this.config.host,
      upstream,
      ahead,
      behind,
      dirtyFiles,
      stagedFiles,
      untrackedFiles,
      unpushedCommits,
    }
  }

  /**
   * Clone a GitHub repository into a target directory using ephemeral OAuth credentials.
   * @param owner - repository owner login.
   * @param repo - repository name.
   * @param destinationDir - full absolute directory path to clone into.
   * @param token - GitHub access token.
   * @param branch - optional branch to check out.
   * @param signal - optional abort signal.
   * @returns resolved local path of the clone.
   */
  async clone(
    owner: string,
    repo: string,
    destinationDir: string,
    token: string,
    branch?: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const safeOwner = validateRepoSegment('owner', owner)
    const safeRepo = validateRepoSegment('repo', repo)
    const cloneUrl = `${this.config.webOrigin}/${encodeURIComponent(safeOwner)}/${encodeURIComponent(safeRepo)}.git`
    const args = ['clone']
    if (branch?.trim()) {
      args.push('--branch', validateRefName('branch', branch))
    }
    args.push('--', cloneUrl, destinationDir)
    const result = await this.runGit({ args, token, mutation: true, signal })
    if (result.exitCode !== 0) {
      const reason = (result.stderr || result.stdout).trim() || `git clone exited with code ${result.exitCode}`
      throw new GitHubAccountError('git-failed', reason)
    }
    return resolve(destinationDir)
  }

  /**
   * Push a local branch to an authorized GitHub remote after validating the remote host.
   * @param input - push options.
   * @param token - GitHub access token.
   * @param signal - optional abort signal.
   * @returns summary of the completed push.
   */
  async push(input: GitHubPushInput, token: string, signal?: AbortSignal): Promise<GitHubPushResult> {
    const status = await this.inspect(input.repoDir, signal)
    if (!status.isGitRepo || !status.rootDir) {
      throw new GitHubAccountError('validation', `Directory is not a Git repository: ${input.repoDir}`)
    }
    const remoteName = validateRefName('remote', input.remote ?? status.remoteName ?? 'origin')
    const remoteUrlRes = await this.runGit({
      args: ['remote', 'get-url', '--push', '--', remoteName],
      cwd: status.rootDir,
      mutation: false,
      signal,
    })
    if (remoteUrlRes.exitCode !== 0 || !remoteUrlRes.stdout.trim()) {
      throw new GitHubAccountError('validation', `Git remote "${remoteName}" does not exist.`)
    }
    const parsedRemote = parseGitHubRemoteUrl(remoteUrlRes.stdout.trim())
    if (!parsedRemote || parsedRemote.host !== this.config.host) {
      throw new GitHubAccountError(
        'host-mismatch',
        `Remote "${remoteName}" does not target authorized GitHub host "${this.config.host}".`,
      )
    }
    const branch = validateRefName('branch', input.branch ?? status.branch ?? '')
    if (status.detached && !input.branch) {
      throw new GitHubAccountError('validation', 'Repository is in detached HEAD state; specify a branch to push.')
    }

    const args = ['push', '--no-verify']
    if (input.setUpstream ?? status.upstream === null) args.push('--set-upstream')
    if (input.forceWithLease) args.push('--force-with-lease')
    if (input.pushTags) args.push('--follow-tags')
    args.push('--', remoteName, branch)

    const result = await this.runGit({ args, cwd: status.rootDir, token, mutation: true, signal })
    if (result.exitCode !== 0) {
      const reason = (result.stderr || result.stdout).trim() || `git push exited with code ${result.exitCode}`
      const code = /non-fast-forward|fetch first|rejected/iu.test(reason) ? 'conflict' : 'git-failed'
      throw new GitHubAccountError(code, reason)
    }
    return {
      repoDir: status.rootDir,
      remote: remoteName,
      branch,
      owner: parsedRemote.owner,
      repo: parsedRemote.repo,
      summary: (result.stderr || result.stdout).trim() || `Pushed ${branch} to ${remoteName}`,
    }
  }

  /**
   * Create a Git tag locally and push it to an authorized GitHub remote.
   * @param input - tag options.
   * @param token - GitHub access token.
   * @param signal - optional abort signal.
   * @returns created and pushed tag metadata.
   */
  async createAndPushTag(
    input: GitHubCreateTagInput,
    token: string,
    signal?: AbortSignal,
  ): Promise<GitHubCreateTagResult> {
    const status = await this.inspect(input.repoDir, signal)
    if (!status.isGitRepo || !status.rootDir) {
      throw new GitHubAccountError('validation', `Directory is not a Git repository: ${input.repoDir}`)
    }
    const tagName = validateRefName('tag', input.tagName)
    const remoteName = validateRefName('remote', input.remote ?? status.remoteName ?? 'origin')
    const remoteUrlRes = await this.runGit({
      args: ['remote', 'get-url', '--push', '--', remoteName],
      cwd: status.rootDir,
      mutation: false,
      signal,
    })
    if (remoteUrlRes.exitCode !== 0 || !remoteUrlRes.stdout.trim()) {
      throw new GitHubAccountError('validation', `Git remote "${remoteName}" does not exist.`)
    }
    const parsedRemote = parseGitHubRemoteUrl(remoteUrlRes.stdout.trim())
    if (!parsedRemote || parsedRemote.host !== this.config.host) {
      throw new GitHubAccountError(
        'host-mismatch',
        `Remote "${remoteName}" does not target authorized GitHub host "${this.config.host}".`,
      )
    }
    const tagArgs = input.message?.trim()
      ? ['tag', '-a', tagName, '-m', input.message.trim()]
      : ['tag', tagName]
    const tagRes = await this.runGit({ args: tagArgs, cwd: status.rootDir, mutation: true, signal })
    if (tagRes.exitCode !== 0) {
      const reason = (tagRes.stderr || tagRes.stdout).trim() || `git tag exited with code ${tagRes.exitCode}`
      const code = /already exists/iu.test(reason) ? 'conflict' : 'git-failed'
      throw new GitHubAccountError(code, reason)
    }
    const pushRes = await this.runGit({
      args: ['push', '--no-verify', '--', remoteName, `refs/tags/${tagName}`],
      cwd: status.rootDir,
      token,
      mutation: true,
      signal,
    })
    if (pushRes.exitCode !== 0) {
      const reason = (pushRes.stderr || pushRes.stdout).trim() || `git push tag exited with code ${pushRes.exitCode}`
      throw new GitHubAccountError('git-failed', reason)
    }
    return {
      repoDir: status.rootDir,
      remote: remoteName,
      tagName,
      owner: parsedRemote.owner,
      repo: parsedRemote.repo,
    }
  }
}
