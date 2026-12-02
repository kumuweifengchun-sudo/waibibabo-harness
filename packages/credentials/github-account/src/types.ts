/**
 * Client-safe type surface of `@deepseek-ai/dsh-github-account`.
 * Contains only types — no runtime imports or Host-only symbols.
 *
 * @module @deepseek-ai/dsh-github-account/types
 */

/** Method used to obtain the stored GitHub access token. */
export type GitHubAuthKind = 'device-flow' | 'pat'

/** High-level authorization lifecycle state of the GitHub account service. */
export type GitHubAccountStatus = 'signed-out' | 'authorizing' | 'signed-in'

/** Structured failure categories surfaced to UI and model tools without leaking secrets. */
export type GitHubFailureCode =
  | 'unauthenticated'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'rate-limited'
  | 'validation'
  | 'conflict'
  | 'expired'
  | 'denied'
  | 'network'
  | 'timeout'
  | 'git-unavailable'
  | 'git-failed'
  | 'host-mismatch'
  | 'sandbox-denied'
  | 'too-large'
  | 'busy'
  | 'storage'
  | 'unknown'

/** Discriminated result returned across Remote calls so callers handle typed failures explicitly. */
export type GitHubResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: GitHubFailureCode; readonly message: string }

/** Sanitized GitHub user profile exposed to UI surfaces. */
export interface GitHubProfile {
  readonly id: number
  readonly login: string
  readonly name: string | null
  readonly avatarUrl: string
  readonly htmlUrl: string
  readonly email: string | null
}

/** Public details of an active OAuth Device Flow challenge; never includes `device_code`. */
export interface GitHubPendingDevice {
  readonly userCode: string
  readonly verificationUri: string
  readonly expiresAt: number
}

/** Sanitized account snapshot streamed to the Web/Desktop client; never includes access tokens. */
export interface GitHubAccountView {
  readonly status: GitHubAccountStatus
  readonly host: string
  readonly deviceFlowConfigured: boolean
  readonly authKind: GitHubAuthKind | null
  readonly profile: GitHubProfile | null
  readonly scopes: readonly string[]
  readonly pendingDevice: GitHubPendingDevice | null
  readonly error: GitHubFailureCode | null
  readonly errorMessage: string | null
}

/** Repository summary returned by GitHub repository listings. */
export interface GitHubRepository {
  readonly id: number
  readonly owner: string
  readonly name: string
  readonly fullName: string
  readonly description: string | null
  readonly private: boolean
  readonly defaultBranch: string
  readonly htmlUrl: string
  readonly cloneUrl: string
  readonly language: string | null
  readonly stargazersCount: number
  readonly updatedAt: string
  readonly pushedAt: string | null
  readonly canPush: boolean
  readonly isAdmin: boolean
}

/** Paginated repository list result. */
export interface GitHubRepositoryPage {
  readonly repositories: readonly GitHubRepository[]
  readonly page: number
  readonly perPage: number
  readonly hasMore: boolean
}

/** Branch summary for a GitHub repository. */
export interface GitHubBranch {
  readonly name: string
  readonly sha: string
  readonly protected: boolean
}

/** Compact commit summary for unpushed commits or repository history. */
export interface GitHubCommitSummary {
  readonly sha: string
  readonly shortSha: string
  readonly subject: string
  readonly author: string
  readonly date: string
}

/** Downloadable file attached to a GitHub release. */
export interface GitHubReleaseAsset {
  readonly id: number
  readonly name: string
  readonly size: number
  readonly downloadCount: number
  readonly downloadUrl: string
  readonly contentType: string
}

/** GitHub release metadata. */
export interface GitHubRelease {
  readonly id: number
  readonly tagName: string
  readonly name: string | null
  readonly body: string | null
  readonly draft: boolean
  readonly prerelease: boolean
  readonly htmlUrl: string
  readonly targetCommitish: string
  readonly createdAt: string
  readonly publishedAt: string | null
  readonly assets: readonly GitHubReleaseAsset[]
}

/** Local Git checkout status inspected for push and release workflows. */
export interface GitHubLocalRepoStatus {
  readonly isGitRepo: boolean
  readonly rootDir: string | null
  readonly branch: string | null
  readonly detached: boolean
  readonly remoteName: string | null
  readonly remoteUrl: string | null
  readonly owner: string | null
  readonly repo: string | null
  readonly hostMatches: boolean
  readonly upstream: string | null
  readonly ahead: number
  readonly behind: number
  readonly dirtyFiles: number
  readonly stagedFiles: number
  readonly untrackedFiles: number
  readonly unpushedCommits: readonly GitHubCommitSummary[]
}

/** Request to list repositories accessible to the signed-in GitHub user. */
export interface GitHubListReposInput {
  readonly query?: string
  readonly page?: number
  readonly perPage?: number
  readonly visibility?: 'all' | 'public' | 'private'
}

/** Request to clone a GitHub repository into a local parent directory and register a workspace. */
export interface GitHubCloneInput {
  readonly owner: string
  readonly repo: string
  readonly parentDir: string
  readonly directoryName?: string
  readonly branch?: string
  readonly registerWorkspace?: boolean
}

/** Result of cloning a GitHub repository locally. */
export interface GitHubCloneResult {
  readonly localPath: string
  readonly owner: string
  readonly repo: string
  readonly branch: string | null
  readonly workspaceId: string | null
}

/** Request to push a local Git branch to an authorized GitHub remote. */
export interface GitHubPushInput {
  readonly repoDir: string
  readonly remote?: string
  readonly branch?: string
  readonly setUpstream?: boolean
  readonly forceWithLease?: boolean
  readonly pushTags?: boolean
}

/** Result of pushing local commits to GitHub. */
export interface GitHubPushResult {
  readonly repoDir: string
  readonly remote: string
  readonly branch: string
  readonly owner: string
  readonly repo: string
  readonly summary: string
}

/** Request to auto-generate release notes from GitHub commits and PRs. */
export interface GitHubGenerateNotesInput {
  readonly owner: string
  readonly repo: string
  readonly tagName: string
  readonly targetCommitish?: string
  readonly previousTagName?: string
}

/** Auto-generated release title and Markdown notes returned by GitHub. */
export interface GitHubGeneratedNotes {
  readonly name: string
  readonly body: string
}

/** Request to create a GitHub release and optionally upload local build assets. */
export interface GitHubCreateReleaseInput {
  readonly owner: string
  readonly repo: string
  readonly tagName: string
  readonly targetCommitish?: string
  readonly name?: string
  readonly body?: string
  readonly draft?: boolean
  readonly prerelease?: boolean
  readonly generateReleaseNotes?: boolean
  readonly assetPaths?: readonly string[]
}

/** Result of publishing a GitHub release, including any uploaded assets. */
export interface GitHubCreateReleaseResult {
  readonly release: GitHubRelease
  readonly uploadedAssets: readonly GitHubReleaseAsset[]
}

/** Request to create a local annotated or lightweight tag and push it to GitHub. */
export interface GitHubCreateTagInput {
  readonly repoDir: string
  readonly tagName: string
  readonly message?: string
  readonly remote?: string
}

/** Result of creating and pushing a Git tag. */
export interface GitHubCreateTagResult {
  readonly repoDir: string
  readonly remote: string
  readonly tagName: string
  readonly owner: string
  readonly repo: string
}

/** GitHub Actions workflow definition summary. */
export interface GitHubWorkflow {
  readonly id: number
  readonly name: string
  readonly path: string
  readonly state: string
  readonly htmlUrl: string
}

/** Request to trigger a GitHub Actions `workflow_dispatch` event. */
export interface GitHubDispatchWorkflowInput {
  readonly owner: string
  readonly repo: string
  readonly workflowId: string
  readonly ref: string
  readonly inputs?: Readonly<Record<string, string>>
}

/** Confirmation returned after GitHub accepts a `workflow_dispatch` request (HTTP 204). */
export interface GitHubDispatchWorkflowResult {
  readonly owner: string
  readonly repo: string
  readonly workflowId: string
  readonly ref: string
  readonly dispatchedAt: string
}

/** Request to list recent GitHub Actions workflow runs. */
export interface GitHubListWorkflowRunsInput {
  readonly owner: string
  readonly repo: string
  readonly workflowId?: string
  readonly branch?: string
  readonly event?: string
  readonly status?: string
  readonly perPage?: number
}

/** GitHub Actions workflow run summary. */
export interface GitHubWorkflowRun {
  readonly id: number
  readonly name: string
  readonly workflowId: number
  readonly runNumber: number
  readonly event: string
  readonly status: string
  readonly conclusion: string | null
  readonly headBranch: string | null
  readonly headSha: string
  readonly htmlUrl: string
  readonly createdAt: string
  readonly updatedAt: string
}

/** Step status inside one GitHub Actions job. */
export interface GitHubWorkflowJobStep {
  readonly name: string
  readonly status: string
  readonly conclusion: string | null
  readonly number: number
}

/** GitHub Actions job status summary. */
export interface GitHubWorkflowJob {
  readonly id: number
  readonly name: string
  readonly status: string
  readonly conclusion: string | null
  readonly runnerName: string | null
  readonly htmlUrl: string | null
  readonly startedAt: string | null
  readonly completedAt: string | null
  readonly steps: readonly GitHubWorkflowJobStep[]
}

/** Downloadable artifact produced by a GitHub Actions workflow run. */
export interface GitHubWorkflowArtifact {
  readonly id: number
  readonly name: string
  readonly sizeInBytes: number
  readonly expired: boolean
  readonly createdAt: string
  readonly expiresAt: string | null
}

/** Detailed inspection of one workflow run including its jobs and produced artifacts. */
export interface GitHubWorkflowRunDetail {
  readonly run: GitHubWorkflowRun
  readonly jobs: readonly GitHubWorkflowJob[]
  readonly artifacts: readonly GitHubWorkflowArtifact[]
}

/** Request to download (and optionally extract) a GitHub Actions workflow artifact. */
export interface GitHubDownloadArtifactInput {
  readonly owner: string
  readonly repo: string
  readonly artifactId: number
  readonly outputDir: string
  readonly extract?: boolean
}

/** Result of downloading and optionally extracting a GitHub Actions artifact archive. */
export interface GitHubDownloadArtifactResult {
  readonly artifactId: number
  readonly name: string
  readonly sizeInBytes: number
  readonly zipPath: string
  readonly extractedDir: string | null
  readonly extractedFiles: readonly string[]
}
