/** Validated deployment configuration for `@deepseek-ai/dsh-github-account`. */
import z from '@deepseek-ai/schemastery'

const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d+)?$/i

/** Deployment configuration accepted by `GitHubAccount`. */
export interface Config {
  /** Target GitHub host name (for example `github.com` or a GitHub Enterprise hostname). */
  host?: string
  /** Base URL for the GitHub REST API. */
  apiBaseUrl?: string
  /** Public OAuth App or GitHub App client ID with Device Flow enabled. */
  oauthClientId?: string
  /** OAuth scopes requested during Device Flow authorization. */
  oauthScopes?: string[]
  /** Local Git executable name or absolute path. */
  gitCommand?: string
  /** HTTP request timeout in milliseconds. */
  requestTimeoutMs?: number
  /** Local Git command timeout in milliseconds. */
  gitTimeoutMs?: number
  /** Maximum repositories returned per page. */
  maxReposPerPage?: number
  /** Maximum unpushed commits inspected for one local repository. */
  maxUnpushedCommits?: number
  /** Maximum captured bytes per Git stdout/stderr stream. */
  maxGitOutputBytes?: number
  /** Maximum single release asset size in bytes. */
  maxAssetBytes?: number
  /** Maximum downloadable Actions artifact archive size in bytes. */
  maxArtifactBytes?: number
  /** Timeout in milliseconds for downloading a large Actions artifact archive. */
  artifactDownloadTimeoutMs?: number
}

/** Schemastery schema validating `GitHubAccount` configuration. */
export const Config: z<Config> = z.object({
  host: z.string().default('github.com').description('GitHub host name served by this account plugin.'),
  apiBaseUrl: z.string().default('https://api.github.com').description('GitHub REST API base URL.'),
  oauthClientId: z.string().default('Ov23liUHz74sDO6YA2XV').description('Public GitHub OAuth App Client ID with Device Flow enabled.'),
  oauthScopes: z.array(z.string()).default(['repo', 'workflow', 'read:user']).description('OAuth scopes requested during Device Flow sign-in.'),
  gitCommand: z.string().default('git').description('Git executable name or absolute host path.'),
  requestTimeoutMs: z.number().default(30_000).description('Timeout in milliseconds for one GitHub API request.'),
  gitTimeoutMs: z.number().default(120_000).description('Timeout in milliseconds for one local Git command.'),
  maxReposPerPage: z.number().default(30).description('Maximum repositories fetched per page (1-100).'),
  maxUnpushedCommits: z.number().default(30).description('Maximum unpushed commits returned for a local checkout.'),
  maxGitOutputBytes: z.number().default(1_048_576).description('Maximum captured bytes per Git output stream.'),
  maxAssetBytes: z.number().default(536_870_912).description('Maximum release asset file size in bytes (512 MiB default).'),
  maxArtifactBytes: z.number().default(1_073_741_824).description('Maximum downloadable Actions artifact size in bytes (1 GiB default).'),
  artifactDownloadTimeoutMs: z.number().default(600_000).description('Timeout in milliseconds for downloading an Actions artifact (10 min default).'),
})

/** Validated and normalized runtime configuration. */
export interface ResolvedGitHubConfig {
  readonly host: string
  readonly webOrigin: string
  readonly apiBaseUrl: string
  readonly oauthClientId: string
  readonly oauthScopes: readonly string[]
  readonly gitCommand: string
  readonly requestTimeoutMs: number
  readonly gitTimeoutMs: number
  readonly maxReposPerPage: number
  readonly maxUnpushedCommits: number
  readonly maxGitOutputBytes: number
  readonly maxAssetBytes: number
  readonly maxArtifactBytes: number
  readonly artifactDownloadTimeoutMs: number
}

/**
 * Validate and normalize `GitHubAccount` configuration at load time so misconfiguration fails loud.
 * @param input - raw plugin configuration object.
 * @returns validated immutable configuration.
 */
export function resolveConfig(input: Config): ResolvedGitHubConfig {
  const parsed = Config(input) as Required<Config>
  const host = parsed.host.trim().toLowerCase()
  if (!HOST_PATTERN.test(host)) {
    throw new Error(`github-account: invalid host ${JSON.stringify(parsed.host)}`)
  }
  let apiUrl: URL
  try {
    apiUrl = new URL(parsed.apiBaseUrl.trim())
  } catch {
    throw new Error(`github-account: invalid apiBaseUrl ${JSON.stringify(parsed.apiBaseUrl)}`)
  }
  if (apiUrl.protocol !== 'https:' && apiUrl.protocol !== 'http:') {
    throw new Error(`github-account: apiBaseUrl must use http(s): ${parsed.apiBaseUrl}`)
  }
  const gitCommand = parsed.gitCommand.trim()
  if (gitCommand.length === 0) {
    throw new Error('github-account: gitCommand must not be empty')
  }
  for (const [label, value] of [
    ['requestTimeoutMs', parsed.requestTimeoutMs],
    ['gitTimeoutMs', parsed.gitTimeoutMs],
    ['maxUnpushedCommits', parsed.maxUnpushedCommits],
    ['maxGitOutputBytes', parsed.maxGitOutputBytes],
    ['maxAssetBytes', parsed.maxAssetBytes],
    ['maxArtifactBytes', parsed.maxArtifactBytes],
    ['artifactDownloadTimeoutMs', parsed.artifactDownloadTimeoutMs],
  ] as const) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error(`github-account: ${label} must be a positive safe integer`)
    }
  }
  if (!Number.isSafeInteger(parsed.maxReposPerPage) || parsed.maxReposPerPage < 1 || parsed.maxReposPerPage > 100) {
    throw new Error('github-account: maxReposPerPage must be an integer between 1 and 100')
  }
  const oauthScopes = parsed.oauthScopes.map(scope => scope.trim()).filter(Boolean)
  return {
    host,
    webOrigin: `https://${host}`,
    apiBaseUrl: apiUrl.toString().replace(/\/+$/u, ''),
    oauthClientId: parsed.oauthClientId.trim(),
    oauthScopes,
    gitCommand,
    requestTimeoutMs: parsed.requestTimeoutMs,
    gitTimeoutMs: parsed.gitTimeoutMs,
    maxReposPerPage: parsed.maxReposPerPage,
    maxUnpushedCommits: parsed.maxUnpushedCommits,
    maxGitOutputBytes: parsed.maxGitOutputBytes,
    maxAssetBytes: parsed.maxAssetBytes,
    maxArtifactBytes: parsed.maxArtifactBytes,
    artifactDownloadTimeoutMs: parsed.artifactDownloadTimeoutMs,
  }
}
