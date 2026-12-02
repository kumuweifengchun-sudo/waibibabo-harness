/** Chat-facing GitHub repository, push, and release tools backed by the signed-in GitHub account. */
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { FsError } from '@deepseek-ai/dsh-fs'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool, ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {
  GitHubCloneInput,
  GitHubCloneResult,
  GitHubCreateReleaseInput,
  GitHubCreateReleaseResult,
  GitHubDispatchWorkflowInput,
  GitHubDispatchWorkflowResult,
  GitHubDownloadArtifactInput,
  GitHubDownloadArtifactResult,
  GitHubListReposInput,
  GitHubListWorkflowRunsInput,
  GitHubLocalRepoStatus,
  GitHubPushInput,
  GitHubPushResult,
  GitHubRepositoryPage,
  GitHubResult,
  GitHubWorkflow,
  GitHubWorkflowRun,
  GitHubWorkflowRunDetail,
} from './types.ts'

/** Private Host capability bridge owned by `GitHubAccount` for model-facing tools. */
export interface GitHubToolsAccess {
  /** Whether a GitHub account is currently signed in. */
  isSignedIn: () => boolean
  /** Current signed-in login handle, or null. */
  login: () => string | null
  /** Target GitHub host name (for example `github.com`). */
  host: () => string
  /** List accessible GitHub repositories. */
  listRepositories: (input: GitHubListReposInput, signal?: AbortSignal) => Promise<GitHubResult<GitHubRepositoryPage>>
  /** Inspect a local Git checkout against the authorized GitHub host. */
  inspectRepo: (repoDir: string, signal?: AbortSignal) => Promise<GitHubResult<GitHubLocalRepoStatus>>
  /** Clone a GitHub repository locally and optionally register a workspace. */
  cloneRepository: (input: GitHubCloneInput, signal?: AbortSignal) => Promise<GitHubResult<GitHubCloneResult>>
  /** Push a local branch to an authorized GitHub remote. */
  pushBranch: (input: GitHubPushInput, signal?: AbortSignal) => Promise<GitHubResult<GitHubPushResult>>
  /** Create a GitHub release and optionally upload local assets. */
  createRelease: (input: GitHubCreateReleaseInput, signal?: AbortSignal) => Promise<GitHubResult<GitHubCreateReleaseResult>>
  /** List GitHub Actions workflows for a repository. */
  listWorkflows: (owner: string, repo: string, signal?: AbortSignal) => Promise<GitHubResult<readonly GitHubWorkflow[]>>
  /** Trigger a GitHub Actions `workflow_dispatch` run. */
  dispatchWorkflow: (input: GitHubDispatchWorkflowInput, signal?: AbortSignal) => Promise<GitHubResult<GitHubDispatchWorkflowResult>>
  /** List recent GitHub Actions workflow runs. */
  listWorkflowRuns: (input: GitHubListWorkflowRunsInput, signal?: AbortSignal) => Promise<GitHubResult<readonly GitHubWorkflowRun[]>>
  /** Inspect one workflow run with its jobs and artifacts. */
  getWorkflowRunDetail: (owner: string, repo: string, runId: number, signal?: AbortSignal) => Promise<GitHubResult<GitHubWorkflowRunDetail>>
  /** Download and optionally extract a GitHub Actions artifact archive. */
  downloadArtifact: (input: GitHubDownloadArtifactInput, signal?: AbortSignal) => Promise<GitHubResult<GitHubDownloadArtifactResult>>
}

/** Handle returned by {@link registerGitHubTools} to synchronize tool/prompt exposure with sign-in state. */
export interface GitHubToolsHandle {
  /** Reconcile registered tools and system prompt guidance with current GitHub sign-in state. */
  reconcile: () => void
}

function unwrap<T>(result: GitHubResult<T>, action: string): T {
  if (result.ok) return result.data
  if (result.error === 'unknown') {
    throw new Error(`${action} outcome is unknown (${result.message}). Do NOT automatically retry; ask the user to verify on GitHub first.`)
  }
  throw new Error(`${action} failed [${result.error}]: ${result.message}`)
}

function resolveSandboxPolicy(ctx: Context, exec: ToolExecution): SandboxExecutionPolicy | undefined {
  if (ctx.fs.sandboxMode === undefined) return undefined
  const policyService = ctx.get('sandboxPolicy')
  if (policyService === undefined) return undefined
  return policyService.resolve({ ...(exec.agent ? { session: exec.agent.session } : {}) })
}

async function ensureWritablePath(
  ctx: Context,
  rawPath: string,
  sandboxPolicy: SandboxExecutionPolicy | undefined,
  signal: AbortSignal,
): Promise<string> {
  const target = await ctx.fs.resolve(rawPath, { signal })
  if (sandboxPolicy !== undefined && sandboxPolicy.mode !== 'danger-full-access') {
    if (sandboxPolicy.mode === 'read-only') {
      throw new FsError(`cannot write "${target.displayPath}": denied under read-only mode`, 'FS_SANDBOX_DENIED')
    }
    const roots = [sandboxPolicy.workspaceRoot, ...(sandboxPolicy.additionalWritableRoots ?? [])]
    let allowed = false
    for (const root of roots) {
      const rootTarget = await ctx.fs.resolve(root, { signal })
      if (ctx.fs.contains(rootTarget, target)) {
        allowed = true
        break
      }
    }
    if (!allowed) {
      throw new FsError(`cannot write "${target.displayPath}": outside writable workspace roots`, 'FS_SANDBOX_DENIED')
    }
  }
  return ctx.fs.processPath(target)
}

async function resolveWorkingDir(ctx: Context, exec: ToolExecution, explicitDir?: string): Promise<string> {
  const baseCwd = exec.agent
    ? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    : ctx.fs.processPath(await ctx.fs.resolve('.', { signal: exec.signal }))
  if (!explicitDir || explicitDir.trim().length === 0) return baseCwd
  const trimmed = explicitDir.trim()
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(baseCwd, trimmed)
}

function buildGitHubSystemPrompt(login: string, host: string): string {
  return [
    `GitHub account "@${login}" (${host}) is connected. You can use \`github_list_repos\`, \`github_repo_status\`, \`github_clone_repo\`, \`github_push\`, \`github_create_release\`, \`github_list_workflows\`, \`github_dispatch_workflow\`, \`github_list_workflow_runs\`, \`github_get_workflow_run\`, and \`github_download_artifact\` to inspect repositories, push commits, trigger GitHub Actions builds, monitor jobs, download build artifacts, and publish releases.`,
    'External write tools (`github_push`, `github_create_release`, and `github_dispatch_workflow`) affect remote GitHub state: confirm user intent before invoking them, and if a write returns an unknown/timed-out outcome, never automatically retry — ask the user to verify on GitHub first.',
  ].join('\n')
}

/**
 * Register GitHub repository, push, and release tools dynamically based on GitHub sign-in state.
 * @param ctx - child scope with `tools`, `fs`, and `workingDirectory`.
 * @param access - private Host bridge owned by `GitHubAccount`.
 * @returns lifecycle controller exposing `reconcile()`.
 */
export function registerGitHubTools(ctx: Context, access: GitHubToolsAccess): GitHubToolsHandle {
  let promptScopeRef: Context | undefined
  let disposePrompt: (() => void) | undefined
  let lastPromptText: string | null = null
  const disposers: Array<() => void> = []
  let toolsRegistered = false

  const syncPrompt = (): void => {
    const login = access.isSignedIn() ? access.login() : null
    const nextText = login ? buildGitHubSystemPrompt(login, access.host()) : null
    if (nextText === lastPromptText && (nextText === null || disposePrompt !== undefined)) return
    disposePrompt?.()
    disposePrompt = undefined
    lastPromptText = nextText
    if (nextText !== null && promptScopeRef !== undefined) {
      disposePrompt = promptScopeRef.systemPrompt.context({
        name: 'github-account:tools',
        order: promptScopeRef.systemPrompt.getContextOrder('WORKING_DIRECTORY') + 6,
        text: nextText,
        interpolate: false,
      })
    }
  }

  ctx.inject(['systemPrompt'], (promptScope) => {
    promptScopeRef = promptScope
    syncPrompt()
    promptScope.effect(() => () => {
      disposePrompt?.()
      disposePrompt = undefined
      lastPromptText = null
      if (promptScopeRef === promptScope) promptScopeRef = undefined
    }, 'github-account:tools prompt')
  })

  const listReposTool = defineTool({
    name: 'github_list_repos',
    description: 'List or search GitHub repositories accessible to the signed-in GitHub account.',
    parameters: {
      query: { type: 'string', description: 'Optional substring to filter by repository name or description.' },
      visibility: { type: 'string', enum: ['all', 'public', 'private'], description: 'Visibility filter (default: all).' },
      page: { type: 'integer', description: '1-based page number (default: 1).' },
      per_page: { type: 'integer', description: 'Number of repositories per page, 1-100 (default: 30).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          page: { type: 'integer', required: true },
          hasMore: { type: 'boolean', required: true },
          repositories: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                fullName: { type: 'string', required: true },
                private: { type: 'boolean', required: true },
                defaultBranch: { type: 'string', required: true },
                htmlUrl: { type: 'string', required: true },
                description: { type: 'string' },
                canPush: { type: 'boolean', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (value.repositories.length === 0) {
          return [{ type: 'text', text: 'No matching GitHub repositories found.' }]
        }
        const lines = [
          `Found ${value.repositories.length} GitHub repositories (page ${value.page}${value.hasMore ? ', more available' : ''}):`,
          ...value.repositories.map((repo, index) =>
            `${index + 1}. ${repo.fullName} [${repo.private ? 'private' : 'public'}, default: ${repo.defaultBranch}] — ${repo.htmlUrl}${repo.description ? ` (${repo.description})` : ''}`),
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const data = unwrap(await access.listRepositories({
        ...(args.query !== undefined ? { query: args.query } : {}),
        ...(args.visibility !== undefined ? { visibility: args.visibility } : {}),
        ...(args.page !== undefined ? { page: args.page } : {}),
        ...(args.per_page !== undefined ? { perPage: args.per_page } : {}),
      }, exec.signal), 'Listing GitHub repositories')
      return {
        page: data.page,
        hasMore: data.hasMore,
        repositories: data.repositories.map(repo => ({
          fullName: repo.fullName,
          private: repo.private,
          defaultBranch: repo.defaultBranch,
          htmlUrl: repo.htmlUrl,
          ...(repo.description ? { description: repo.description } : {}),
          canPush: repo.canPush,
        })),
      }
    },
  })

  const repoStatusTool = defineTool({
    name: 'github_repo_status',
    description: 'Inspect a local Git repository checkout: current branch, linked GitHub remote, dirty counts, and unpushed commits.',
    parameters: {
      repo_dir: { type: 'string', description: 'Optional repository path (defaults to current working directory).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          isGitRepo: { type: 'boolean', required: true },
          rootDir: { type: 'string' },
          branch: { type: 'string' },
          remoteName: { type: 'string' },
          fullName: { type: 'string' },
          hostMatches: { type: 'boolean', required: true },
          ahead: { type: 'integer', required: true },
          behind: { type: 'integer', required: true },
          dirtyFiles: { type: 'integer', required: true },
          stagedFiles: { type: 'integer', required: true },
          untrackedFiles: { type: 'integer', required: true },
          unpushedCommits: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                shortSha: { type: 'string', required: true },
                subject: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!value.isGitRepo) return [{ type: 'text', text: 'Current directory is not inside a Git repository.' }]
        const header = `${value.fullName ?? value.rootDir ?? 'repo'} @ ${value.branch ?? '(detached)'} (ahead ${value.ahead}, behind ${value.behind}, staged ${value.stagedFiles}, dirty ${value.dirtyFiles}, untracked ${value.untrackedFiles})`
        const commits = value.unpushedCommits.map(commit => `- ${commit.shortSha} ${commit.subject}`)
        return [{ type: 'text', text: commits.length > 0 ? `${header}\nUnpushed commits:\n${commits.join('\n')}` : header }]
      },
    },
    async execute(args, exec) {
      const repoDir = await resolveWorkingDir(ctx, exec, args.repo_dir)
      const status = unwrap(await access.inspectRepo(repoDir, exec.signal), 'Inspecting local Git repository')
      return {
        isGitRepo: status.isGitRepo,
        ...(status.rootDir ? { rootDir: status.rootDir } : {}),
        ...(status.branch ? { branch: status.branch } : {}),
        ...(status.remoteName ? { remoteName: status.remoteName } : {}),
        ...(status.owner && status.repo ? { fullName: `${status.owner}/${status.repo}` } : {}),
        hostMatches: status.hostMatches,
        ahead: status.ahead,
        behind: status.behind,
        dirtyFiles: status.dirtyFiles,
        stagedFiles: status.stagedFiles,
        untrackedFiles: status.untrackedFiles,
        unpushedCommits: status.unpushedCommits.map(commit => ({ shortSha: commit.shortSha, subject: commit.subject })),
      }
    },
  })

  const cloneRepoTool = defineTool({
    name: 'github_clone_repo',
    description: 'Clone a GitHub repository using the signed-in GitHub account into a local directory and optionally add it as a workspace.',
    parameters: {
      owner: { type: 'string', required: true, description: 'GitHub repository owner (user or organization).' },
      repo: { type: 'string', required: true, description: 'GitHub repository name.' },
      parent_dir: { type: 'string', description: 'Parent directory to clone into (defaults to current working directory).' },
      directory_name: { type: 'string', description: 'Optional local folder name (defaults to repository name).' },
      branch: { type: 'string', description: 'Optional branch name to check out.' },
      register_workspace: { type: 'boolean', description: 'Whether to register the cloned directory as a workspace (default: true).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          localPath: { type: 'string', required: true },
          fullName: { type: 'string', required: true },
          branch: { type: 'string' },
          workspaceId: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Cloned ${value.fullName} to ${value.localPath}${value.workspaceId ? ` (registered workspace ${value.workspaceId})` : ''}.`,
      }],
      presentationMeta: (_args, value) => ({
        kind: 'github-clone',
        fullName: value.fullName,
        localPath: value.localPath,
        ...(value.branch ? { branch: value.branch } : {}),
      }),
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const parentRaw = await resolveWorkingDir(ctx, exec, args.parent_dir)
      const sandboxPolicy = resolveSandboxPolicy(ctx, exec)
      const parentDir = await ensureWritablePath(ctx, parentRaw, sandboxPolicy, exec.signal)
      const result = unwrap(await access.cloneRepository({
        owner: args.owner,
        repo: args.repo,
        parentDir,
        ...(args.directory_name ? { directoryName: args.directory_name } : {}),
        ...(args.branch ? { branch: args.branch } : {}),
        registerWorkspace: args.register_workspace ?? true,
      }, exec.signal), 'Cloning GitHub repository')
      return {
        localPath: result.localPath,
        fullName: `${result.owner}/${result.repo}`,
        ...(result.branch ? { branch: result.branch } : {}),
        ...(result.workspaceId ? { workspaceId: result.workspaceId } : {}),
      }
    },
  })

  const pushTool = defineTool({
    name: 'github_push',
    description: 'Push a local Git branch to the authorized GitHub remote using the signed-in GitHub account.',
    parameters: {
      repo_dir: { type: 'string', description: 'Repository path to push (defaults to current working directory).' },
      remote: { type: 'string', description: 'Remote name (defaults to upstream remote or origin).' },
      branch: { type: 'string', description: 'Branch name to push (defaults to current checked-out branch).' },
      set_upstream: { type: 'boolean', description: 'Pass --set-upstream when pushing a new branch.' },
      force_with_lease: { type: 'boolean', description: 'Pass --force-with-lease for safe rewritten history pushes (default: false).' },
      push_tags: { type: 'boolean', description: 'Also push annotated tags reachable from pushed commits via --follow-tags.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fullName: { type: 'string', required: true },
          remote: { type: 'string', required: true },
          branch: { type: 'string', required: true },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Pushed ${value.branch} to ${value.fullName} (${value.remote}).\n${value.summary}`,
      }],
      presentationMeta: (_args, value) => ({
        kind: 'github-push',
        fullName: value.fullName,
        remote: value.remote,
        branch: value.branch,
        summary: value.summary,
      }),
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const repoRaw = await resolveWorkingDir(ctx, exec, args.repo_dir)
      const sandboxPolicy = resolveSandboxPolicy(ctx, exec)
      if (sandboxPolicy?.mode === 'read-only') {
        throw new FsError('cannot push to GitHub under read-only sandbox mode', 'FS_SANDBOX_DENIED')
      }
      const result = unwrap(await access.pushBranch({
        repoDir: repoRaw,
        ...(args.remote ? { remote: args.remote } : {}),
        ...(args.branch ? { branch: args.branch } : {}),
        ...(args.set_upstream !== undefined ? { setUpstream: args.set_upstream } : {}),
        ...(args.force_with_lease !== undefined ? { forceWithLease: args.force_with_lease } : {}),
        ...(args.push_tags !== undefined ? { pushTags: args.push_tags } : {}),
      }, exec.signal), 'Pushing to GitHub')
      return {
        fullName: `${result.owner}/${result.repo}`,
        remote: result.remote,
        branch: result.branch,
        summary: result.summary,
      }
    },
  })

  const createReleaseTool = defineTool({
    name: 'github_create_release',
    description: 'Publish a GitHub release (creating its tag on GitHub if needed) and optionally upload local build assets.',
    parameters: {
      owner: { type: 'string', required: true, description: 'GitHub repository owner.' },
      repo: { type: 'string', required: true, description: 'GitHub repository name.' },
      tag_name: { type: 'string', required: true, description: 'Tag name for the release (for example v1.2.0).' },
      target_commitish: { type: 'string', description: 'Branch name or commit SHA where the tag is created if it does not exist.' },
      name: { type: 'string', description: 'Release title (defaults to tag_name).' },
      body: { type: 'string', description: 'Markdown release notes.' },
      draft: { type: 'boolean', description: 'Create as an unpublished draft release (default: false).' },
      prerelease: { type: 'boolean', description: 'Mark as a prerelease (default: false).' },
      generate_release_notes: { type: 'boolean', description: 'Ask GitHub to auto-generate release notes (default: false).' },
      asset_paths: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional local file paths to upload as release assets.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fullName: { type: 'string', required: true },
          tagName: { type: 'string', required: true },
          name: { type: 'string', required: true },
          htmlUrl: { type: 'string', required: true },
          draft: { type: 'boolean', required: true },
          prerelease: { type: 'boolean', required: true },
          uploadedAssets: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                size: { type: 'integer', required: true },
                downloadUrl: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const assetLines = value.uploadedAssets.map(asset => `- ${asset.name} (${asset.size} bytes): ${asset.downloadUrl}`)
        const summary = `Published GitHub release ${value.tagName} on ${value.fullName}${value.draft ? ' [draft]' : ''}${value.prerelease ? ' [prerelease]' : ''}: ${value.htmlUrl}`
        return [{ type: 'text', text: assetLines.length > 0 ? `${summary}\nUploaded assets:\n${assetLines.join('\n')}` : summary }]
      },
      presentationMeta: (_args, value) => ({
        kind: 'github-release',
        fullName: value.fullName,
        tagName: value.tagName,
        name: value.name,
        htmlUrl: value.htmlUrl,
        draft: value.draft,
        prerelease: value.prerelease,
        uploadedAssets: value.uploadedAssets,
      }),
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const tagName = args.tag_name.trim()
      if (tagName.length === 0) throw new ToolArgsError(['tag_name must not be empty.'])
      const sandboxPolicy = resolveSandboxPolicy(ctx, exec)
      if (sandboxPolicy?.mode === 'read-only') {
        throw new FsError('cannot publish a GitHub release under read-only sandbox mode', 'FS_SANDBOX_DENIED')
      }
      const cwd = await resolveWorkingDir(ctx, exec)
      const resolvedAssets: string[] = []
      for (const rawAsset of args.asset_paths ?? []) {
        const trimmed = rawAsset.trim()
        if (!trimmed) continue
        const target = await ctx.fs.resolve(trimmed, { cwd, signal: exec.signal })
        resolvedAssets.push(ctx.fs.processPath(target))
      }
      const created = unwrap(await access.createRelease({
        owner: args.owner,
        repo: args.repo,
        tagName,
        ...(args.target_commitish ? { targetCommitish: args.target_commitish } : {}),
        ...(args.name ? { name: args.name } : {}),
        ...(args.body !== undefined ? { body: args.body } : {}),
        ...(args.draft !== undefined ? { draft: args.draft } : {}),
        ...(args.prerelease !== undefined ? { prerelease: args.prerelease } : {}),
        ...(args.generate_release_notes !== undefined ? { generateReleaseNotes: args.generate_release_notes } : {}),
        ...(resolvedAssets.length > 0 ? { assetPaths: resolvedAssets } : {}),
      }, exec.signal), 'Publishing GitHub release')
      return {
        fullName: `${args.owner}/${args.repo}`,
        tagName: created.release.tagName,
        name: created.release.name ?? created.release.tagName,
        htmlUrl: created.release.htmlUrl,
        draft: created.release.draft,
        prerelease: created.release.prerelease,
        uploadedAssets: created.uploadedAssets.map(asset => ({
          name: asset.name,
          size: asset.size,
          downloadUrl: asset.downloadUrl,
        })),
      }
    },
  })

  const listWorkflowsTool = defineTool({
    name: 'github_list_workflows',
    description: 'List GitHub Actions workflows configured in a repository.',
    parameters: {
      owner: { type: 'string', required: true, description: 'GitHub repository owner.' },
      repo: { type: 'string', required: true, description: 'GitHub repository name.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          workflows: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'integer', required: true },
                name: { type: 'string', required: true },
                path: { type: 'string', required: true },
                state: { type: 'string', required: true },
                htmlUrl: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (value.workflows.length === 0) return [{ type: 'text', text: 'No GitHub Actions workflows found.' }]
        const lines = value.workflows.map(wf => `- [${wf.id}] ${wf.name} (${wf.path}, ${wf.state})`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const workflows = unwrap(await access.listWorkflows(args.owner, args.repo, exec.signal), 'Listing GitHub workflows')
      return { workflows: [...workflows] }
    },
  })

  const dispatchWorkflowTool = defineTool({
    name: 'github_dispatch_workflow',
    description: 'Trigger a GitHub Actions workflow_dispatch build (for example macos-package-hosted.yml) on a branch or tag.',
    parameters: {
      owner: { type: 'string', required: true, description: 'GitHub repository owner.' },
      repo: { type: 'string', required: true, description: 'GitHub repository name.' },
      workflow_id: { type: 'string', required: true, description: 'Workflow filename (e.g. macos-package-hosted.yml) or numeric workflow ID.' },
      ref: { type: 'string', required: true, description: 'Branch or tag ref to run the workflow on (e.g. master).' },
      inputs: {
        type: 'object',
        additionalProperties: true,
        description: 'Optional key/value string map of workflow_dispatch inputs (for example {"architecture":"all","version_mode":"follow-dsh"}).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          fullName: { type: 'string', required: true },
          workflowId: { type: 'string', required: true },
          ref: { type: 'string', required: true },
          dispatchedAt: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Triggered GitHub Actions workflow "${value.workflowId}" on ${value.fullName}@${value.ref} at ${value.dispatchedAt}.`,
      }],
      presentationMeta: (_args, value) => ({
        kind: 'github-workflow-dispatch',
        fullName: value.fullName,
        workflowId: value.workflowId,
        ref: value.ref,
        dispatchedAt: value.dispatchedAt,
      }),
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const sandboxPolicy = resolveSandboxPolicy(ctx, exec)
      if (sandboxPolicy?.mode === 'read-only') {
        throw new FsError('cannot dispatch a GitHub Actions workflow under read-only sandbox mode', 'FS_SANDBOX_DENIED')
      }
      const stringInputs: Record<string, string> = {}
      if (args.inputs && typeof args.inputs === 'object') {
        for (const [key, val] of Object.entries(args.inputs)) {
          if (val !== undefined && val !== null) stringInputs[key] = String(val)
        }
      }
      const result = unwrap(await access.dispatchWorkflow({
        owner: args.owner,
        repo: args.repo,
        workflowId: args.workflow_id,
        ref: args.ref,
        ...(Object.keys(stringInputs).length > 0 ? { inputs: stringInputs } : {}),
      }, exec.signal), 'Dispatching GitHub Actions workflow')
      return {
        fullName: `${result.owner}/${result.repo}`,
        workflowId: result.workflowId,
        ref: result.ref,
        dispatchedAt: result.dispatchedAt,
      }
    },
  })

  const listWorkflowRunsTool = defineTool({
    name: 'github_list_workflow_runs',
    description: 'List recent GitHub Actions workflow runs for a repository or specific workflow to find run IDs and check status.',
    parameters: {
      owner: { type: 'string', required: true, description: 'GitHub repository owner.' },
      repo: { type: 'string', required: true, description: 'GitHub repository name.' },
      workflow_id: { type: 'string', description: 'Optional workflow filename (e.g. macos-package-hosted.yml) or numeric ID.' },
      branch: { type: 'string', description: 'Optional branch name filter.' },
      status: { type: 'string', description: 'Optional status filter (queued, in_progress, completed, etc.).' },
      per_page: { type: 'integer', description: 'Number of runs to return, 1-50 (default: 15).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          runs: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'integer', required: true },
                runNumber: { type: 'integer', required: true },
                name: { type: 'string', required: true },
                status: { type: 'string', required: true },
                conclusion: { type: 'string' },
                headBranch: { type: 'string' },
                headSha: { type: 'string', required: true },
                htmlUrl: { type: 'string', required: true },
                createdAt: { type: 'string', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (value.runs.length === 0) return [{ type: 'text', text: 'No matching workflow runs found.' }]
        const lines = value.runs.map(run =>
          `- Run #${run.runNumber} (id: ${run.id}) ${run.name} [${run.status}${run.conclusion ? `/${run.conclusion}` : ''}] on ${run.headBranch ?? '-'} — ${run.htmlUrl}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const runs = unwrap(await access.listWorkflowRuns({
        owner: args.owner,
        repo: args.repo,
        ...(args.workflow_id ? { workflowId: args.workflow_id } : {}),
        ...(args.branch ? { branch: args.branch } : {}),
        ...(args.status ? { status: args.status } : {}),
        ...(args.per_page !== undefined ? { perPage: args.per_page } : {}),
      }, exec.signal), 'Listing GitHub workflow runs')
      return {
        runs: runs.map(run => ({
          id: run.id,
          runNumber: run.runNumber,
          name: run.name,
          status: run.status,
          ...(run.conclusion ? { conclusion: run.conclusion } : {}),
          ...(run.headBranch ? { headBranch: run.headBranch } : {}),
          headSha: run.headSha,
          htmlUrl: run.htmlUrl,
          createdAt: run.createdAt,
        })),
      }
    },
  })

  const getWorkflowRunTool = defineTool({
    name: 'github_get_workflow_run',
    description: 'Inspect one GitHub Actions workflow run: overall status, per-job step progress, and downloadable artifacts.',
    parameters: {
      owner: { type: 'string', required: true, description: 'GitHub repository owner.' },
      repo: { type: 'string', required: true, description: 'GitHub repository name.' },
      run_id: { type: 'integer', required: true, description: 'Numeric GitHub Actions run ID.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          run: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              id: { type: 'integer', required: true },
              runNumber: { type: 'integer', required: true },
              name: { type: 'string', required: true },
              status: { type: 'string', required: true },
              conclusion: { type: 'string' },
              htmlUrl: { type: 'string', required: true },
            },
          },
          jobs: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'integer', required: true },
                name: { type: 'string', required: true },
                status: { type: 'string', required: true },
                conclusion: { type: 'string' },
                currentStep: { type: 'string' },
              },
            },
          },
          artifacts: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'integer', required: true },
                name: { type: 'string', required: true },
                sizeInBytes: { type: 'integer', required: true },
                expired: { type: 'boolean', required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const lines: string[] = [
          `Run #${value.run.runNumber} (id: ${value.run.id}) ${value.run.name}: ${value.run.status}${value.run.conclusion ? ` (${value.run.conclusion})` : ''} — ${value.run.htmlUrl}`,
        ]
        if (value.jobs.length > 0) {
          lines.push('Jobs:')
          for (const job of value.jobs) {
            lines.push(`- ${job.name}: ${job.status}${job.conclusion ? `/${job.conclusion}` : ''}${job.currentStep ? ` — step: ${job.currentStep}` : ''}`)
          }
        }
        if (value.artifacts.length > 0) {
          lines.push('Artifacts:')
          for (const artifact of value.artifacts) {
            lines.push(`- [${artifact.id}] ${artifact.name} (${artifact.sizeInBytes} bytes${artifact.expired ? ', expired' : ''})`)
          }
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const detail = unwrap(
        await access.getWorkflowRunDetail(args.owner, args.repo, args.run_id, exec.signal),
        'Inspecting GitHub workflow run',
      )
      return {
        run: {
          id: detail.run.id,
          runNumber: detail.run.runNumber,
          name: detail.run.name,
          status: detail.run.status,
          ...(detail.run.conclusion ? { conclusion: detail.run.conclusion } : {}),
          htmlUrl: detail.run.htmlUrl,
        },
        jobs: detail.jobs.map((job) => {
          const activeStep = job.steps.find(step => step.status === 'in_progress')
            ?? job.steps.find(step => step.conclusion === 'failure')
          return {
            id: job.id,
            name: job.name,
            status: job.status,
            ...(job.conclusion ? { conclusion: job.conclusion } : {}),
            ...(activeStep ? { currentStep: activeStep.name } : {}),
          }
        }),
        artifacts: detail.artifacts.map(artifact => ({
          id: artifact.id,
          name: artifact.name,
          sizeInBytes: artifact.sizeInBytes,
          expired: artifact.expired,
        })),
      }
    },
  })

  const downloadArtifactTool = defineTool({
    name: 'github_download_artifact',
    description: 'Download a GitHub Actions workflow artifact ZIP archive to a local directory and optionally extract its contents (such as macOS .dmg installers).',
    parameters: {
      owner: { type: 'string', required: true, description: 'GitHub repository owner.' },
      repo: { type: 'string', required: true, description: 'GitHub repository name.' },
      artifact_id: { type: 'integer', required: true, description: 'Numeric artifact ID from github_get_workflow_run.' },
      output_dir: { type: 'string', required: true, description: 'Local destination directory (workspace-relative or absolute).' },
      extract: { type: 'boolean', description: 'Extract the downloaded ZIP into a subfolder (default: true).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          artifactId: { type: 'integer', required: true },
          name: { type: 'string', required: true },
          sizeInBytes: { type: 'integer', required: true },
          zipPath: { type: 'string', required: true },
          extractedDir: { type: 'string' },
          extractedFiles: {
            type: 'array',
            required: true,
            items: { type: 'string' },
          },
        },
      },
      render: (_args, value) => {
        const lines = [
          `Downloaded artifact "${value.name}" (#${value.artifactId}, ${value.sizeInBytes} bytes) to ${value.zipPath}.`,
        ]
        if (value.extractedDir) {
          lines.push(`Extracted to ${value.extractedDir} (${value.extractedFiles.length} file(s)):`)
          for (const file of value.extractedFiles.slice(0, 20)) lines.push(`- ${file}`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
      presentationMeta: (_args, value) => ({
        kind: 'github-artifact-download',
        artifactId: value.artifactId,
        name: value.name,
        sizeInBytes: value.sizeInBytes,
        zipPath: value.zipPath,
        ...(value.extractedDir ? { extractedDir: value.extractedDir } : {}),
        extractedFiles: value.extractedFiles,
      }),
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) throw new Error('GitHub account is not signed in.')
      const sandboxPolicy = resolveSandboxPolicy(ctx, exec)
      const resolvedDir = await resolveWorkingDir(ctx, exec, args.output_dir)
      const writableDir = await ensureWritablePath(ctx, resolvedDir, sandboxPolicy, exec.signal)
      const result = unwrap(await access.downloadArtifact({
        owner: args.owner,
        repo: args.repo,
        artifactId: args.artifact_id,
        outputDir: writableDir,
        extract: args.extract ?? true,
      }, exec.signal), 'Downloading GitHub Actions artifact')
      return {
        artifactId: result.artifactId,
        name: result.name,
        sizeInBytes: result.sizeInBytes,
        zipPath: result.zipPath,
        ...(result.extractedDir ? { extractedDir: result.extractedDir } : {}),
        extractedFiles: [...result.extractedFiles],
      }
    },
  })

  const clearTools = (): void => {
    while (disposers.length > 0) {
      disposers.pop()?.()
    }
    toolsRegistered = false
  }

  const reconcile = (): void => {
    const signedIn = access.isSignedIn()
    if (signedIn && !toolsRegistered) {
      disposers.push(
        ctx.tools.register(listReposTool),
        ctx.tools.register(repoStatusTool),
        ctx.tools.register(cloneRepoTool),
        ctx.tools.register(pushTool),
        ctx.tools.register(createReleaseTool),
        ctx.tools.register(listWorkflowsTool),
        ctx.tools.register(dispatchWorkflowTool),
        ctx.tools.register(listWorkflowRunsTool),
        ctx.tools.register(getWorkflowRunTool),
        ctx.tools.register(downloadArtifactTool),
      )
      toolsRegistered = true
    } else if (!signedIn && toolsRegistered) {
      clearTools()
    }
    syncPrompt()
  }

  reconcile()
  ctx.effect(() => () => {
    clearTools()
    disposePrompt?.()
    disposePrompt = undefined
    lastPromptText = null
  }, 'github-account:tools lifecycle')

  return { reconcile }
}
