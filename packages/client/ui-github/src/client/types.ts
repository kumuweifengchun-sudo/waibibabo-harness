/** Internal client state and injected action faces for `@deepseek-ai/dsh-client-ui-github`. */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  GitHubAccountView,
  GitHubBranch,
  GitHubCloneInput,
  GitHubCloneResult,
  GitHubCreateReleaseInput,
  GitHubCreateReleaseResult,
  GitHubCreateTagInput,
  GitHubCreateTagResult,
  GitHubGeneratedNotes,
  GitHubGenerateNotesInput,
  GitHubListReposInput,
  GitHubLocalRepoStatus,
  GitHubPushInput,
  GitHubPushResult,
  GitHubRelease,
  GitHubRepositoryPage,
  GitHubResult,
} from '@deepseek-ai/dsh-github-account/types'

/** Live client state mirroring Host account snapshots and request activity. */
export interface ClientGitHubState {
  readonly view: GitHubAccountView | undefined
  readonly busy: boolean
  readonly streamFailed: boolean
}

/** Plain data hooks and Remote callbacks injected into GitHub settings and panel components. */
export interface GitHubInjected {
  readonly hooks: {
    readonly github: HostObservable<ClientGitHubState>
  }
  readonly startDeviceFlow: () => Promise<GitHubAccountView | undefined>
  readonly cancelSignIn: () => Promise<GitHubAccountView | undefined>
  readonly signInWithToken: (token: string) => Promise<GitHubAccountView | undefined>
  readonly signOut: () => Promise<GitHubAccountView | undefined>
  readonly refreshProfile: () => Promise<GitHubAccountView | undefined>
  readonly listRepositories: (input?: GitHubListReposInput) => Promise<GitHubResult<GitHubRepositoryPage>>
  readonly listBranches: (owner: string, repo: string) => Promise<GitHubResult<readonly GitHubBranch[]>>
  readonly inspectLocalRepo: (repoDir: string) => Promise<GitHubResult<GitHubLocalRepoStatus>>
  readonly cloneRepository: (input: GitHubCloneInput) => Promise<GitHubResult<GitHubCloneResult>>
  readonly pushBranch: (input: GitHubPushInput) => Promise<GitHubResult<GitHubPushResult>>
  readonly createAndPushTag: (input: GitHubCreateTagInput) => Promise<GitHubResult<GitHubCreateTagResult>>
  readonly listReleases: (owner: string, repo: string) => Promise<GitHubResult<readonly GitHubRelease[]>>
  readonly generateReleaseNotes: (input: GitHubGenerateNotesInput) => Promise<GitHubResult<GitHubGeneratedNotes>>
  readonly createRelease: (input: GitHubCreateReleaseInput) => Promise<GitHubResult<GitHubCreateReleaseResult>>
  readonly pickDirectory: () => Promise<string | null>
  readonly openExternal: (url: string) => void
}
