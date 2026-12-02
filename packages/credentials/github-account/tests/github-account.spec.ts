import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../credentials/tests/memory.ts'
import {
  GitHubAccount,
  GitHubAccountError,
  parseGitHubRemoteUrl,
  redactSecrets,
  resolveConfig,
  type GitCommandRunner,
} from '../src/index.ts'

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

async function createService(options: {
  config?: Parameters<typeof resolveConfig>[0]
  fetchImpl?: typeof fetch
  gitRunner?: GitCommandRunner
  seedCredentials?: MemoryCredentials
} = {}) {
  const ctx = new Context()
  const credentials = options.seedCredentials ?? new MemoryCredentials(ctx)
  ctx.set('credentials', credentials)
  const service = new GitHubAccount(ctx, options.config ?? {}, {
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.gitRunner ? { gitRunner: options.gitRunner } : {}),
    sleep: async () => {},
  })
  await service[Service.init]()
  return { ctx, credentials, service }
}

describe('config and URL parsing', () => {
  it('validates config and fails loud on invalid values', () => {
    const ok = resolveConfig({})
    expect(ok.host).toBe('github.com')
    expect(ok.oauthClientId).toBe('Ov23liUHz74sDO6YA2XV')
    expect(() => resolveConfig({ host: 'bad host!' })).toThrow(/invalid host/u)
    expect(() => resolveConfig({ apiBaseUrl: 'ftp://example.com' })).toThrow(/http\(s\)/u)
    expect(() => resolveConfig({ gitCommand: '  ' })).toThrow(/gitCommand/u)
    expect(() => resolveConfig({ maxReposPerPage: 200 })).toThrow(/1 and 100/u)
  })

  it('parses HTTPS, SSH, and SCP GitHub remote URLs', () => {
    expect(parseGitHubRemoteUrl('https://github.com/octocat/hello-world.git')).toEqual({
      host: 'github.com', owner: 'octocat', repo: 'hello-world', isSsh: false,
    })
    expect(parseGitHubRemoteUrl('git@github.com:octocat/hello-world.git')).toEqual({
      host: 'github.com', owner: 'octocat', repo: 'hello-world', isSsh: true,
    })
    expect(parseGitHubRemoteUrl('ssh://git@ghe.example.com/team/app.git')).toEqual({
      host: 'ghe.example.com', owner: 'team', repo: 'app', isSsh: true,
    })
    expect(parseGitHubRemoteUrl('not a url')).toBeNull()
  })

  it('redacts raw and URL-encoded tokens from diagnostic messages', () => {
    const token = 'gho_secret+token/12345'
    const encoded = encodeURIComponent(token)
    expect(redactSecrets(`failed with ${token} and ${encoded}`, [token]))
      .toBe('failed with [redacted] and [redacted]')
  })
})

describe('GitHubAccount OAuth Device Flow and PAT', () => {
  it('completes Device Flow, persists grant, redacts tokens from view, and restores after restart', async () => {
    let pollCount = 0
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('/login/device/code')) {
        return jsonResponse({
          device_code: 'dev-code-123',
          user_code: 'ABCD-1234',
          verification_uri: 'https://github.com/login/device',
          expires_in: 900,
          interval: 5,
        })
      }
      if (url.endsWith('/login/oauth/access_token')) {
        pollCount++
        if (pollCount === 1) return jsonResponse({ error: 'authorization_pending' })
        if (pollCount === 2) return jsonResponse({ error: 'slow_down', interval: 10 })
        return jsonResponse({ access_token: 'gho_live_token_999', scope: 'repo,read:user' })
      }
      if (url.endsWith('/user')) {
        return jsonResponse(
          { id: 42, login: 'octocat', name: 'Octo Cat', avatar_url: 'https://avatars.example/42', html_url: 'https://github.com/octocat', email: 'octo@example.com' },
          200,
          { 'x-oauth-scopes': 'repo, read:user' },
        )
      }
      return jsonResponse({ message: 'unexpected' }, 404)
    })

    const ctx = new Context()
    const credentials = new MemoryCredentials(ctx)
    ctx.set('credentials', credentials)
    const service = new GitHubAccount(ctx, {}, { fetchImpl, sleep: async () => {} })
    await service[Service.init]()

    const pending = await service.startDeviceFlow()
    expect(pending.status).toBe('authorizing')
    expect(pending.pendingDevice?.userCode).toBe('ABCD-1234')
    expect(JSON.stringify(pending)).not.toContain('dev-code-123')

    // Wait briefly for background poll promise to settle.
    await vi.waitFor(async () => {
      const state = await service.getState()
      expect(state.status).toBe('signed-in')
    })

    const signedIn = await service.getState()
    expect(signedIn.profile?.login).toBe('octocat')
    expect(signedIn.scopes).toEqual(['repo', 'read:user'])
    expect(JSON.stringify(signedIn)).not.toContain('gho_live_token_999')
    expect(service.getAccessToken()).toBe('gho_live_token_999')

    await ctx.fiber.dispose()

    // Restart with the same credentials store and verify automatic restoration.
    const ctx2 = new Context()
    ctx2.provide('credentials')
    ctx2.set('credentials', credentials)
    const restored = new GitHubAccount(ctx2, {}, { fetchImpl, sleep: async () => {} })
    await restored[Service.init]()
    const restoredState = await restored.getState()
    expect(restoredState.status).toBe('signed-in')
    expect(restoredState.profile?.login).toBe('octocat')
    await ctx2.fiber.dispose()
  })

  it('supports PAT sign-in, invalidates on 401, and signs out cleanly', async () => {
    let allow = true
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (!allow) return jsonResponse({ message: 'Bad credentials' }, 401)
      if (url.endsWith('/user')) {
        return jsonResponse({ id: 7, login: 'dev', name: null, avatar_url: '', html_url: 'https://github.com/dev', email: null })
      }
      if (url.includes('/user/repos')) {
        return jsonResponse([
          {
            id: 101, name: 'harness', full_name: 'dev/harness', owner: { login: 'dev' },
            description: 'Agent harness', private: true, default_branch: 'main',
            html_url: 'https://github.com/dev/harness', clone_url: 'https://github.com/dev/harness.git',
            language: 'TypeScript', stargazers_count: 12, updated_at: '2026-12-01T00:00:00Z',
            pushed_at: '2026-12-01T00:00:00Z', permissions: { push: true, admin: true },
          },
        ])
      }
      return jsonResponse({}, 404)
    })

    const { ctx, service } = await createService({ fetchImpl })
    const state = await service.signInWithToken('github_pat_valid_token')
    expect(state.status).toBe('signed-in')
    expect(state.authKind).toBe('pat')

    const repos = await service.listRepositories({ query: 'harness' })
    expect(repos.ok).toBe(true)
    if (repos.ok) {
      expect(repos.data.repositories).toHaveLength(1)
      expect(repos.data.repositories[0]?.fullName).toBe('dev/harness')
    }

    allow = false
    const failed = await service.listRepositories({})
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).toBe('unauthorized')
    expect((await service.getState()).status).toBe('signed-out')

    await service.signOut()
    expect(service.getAccessToken()).toBeUndefined()
    await ctx.fiber.dispose()
  })
})

describe('GitHubAccount Git push, host guard, and release publishing', () => {
  it('blocks pushing to an unauthorized remote host to prevent token exfiltration', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({ id: 1, login: 'dev', name: 'Dev', avatar_url: '', html_url: 'https://github.com/dev', email: null }))
    const gitRunner = vi.fn<GitCommandRunner>(async ({ args }) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { exitCode: 0, stdout: '/repo\n', stderr: '' }
      if (args[0] === 'symbolic-ref') return { exitCode: 0, stdout: 'main\n', stderr: '' }
      if (args[0] === 'rev-parse' && args.includes('@{upstream}')) return { exitCode: 0, stdout: 'origin/main\n', stderr: '' }
      if (args[0] === 'remote' && args[1] === '-v') return { exitCode: 0, stdout: 'origin https://evil.example/a/b.git (push)\n', stderr: '' }
      if (args[0] === 'remote' && args[1] === 'get-url') return { exitCode: 0, stdout: 'https://evil.example/a/b.git\n', stderr: '' }
      return { exitCode: 0, stdout: '', stderr: '' }
    })

    const { ctx, service } = await createService({ fetchImpl, gitRunner })
    await service.signInWithToken('ghp_secret_abc')

    const pushed = await service.pushBranch({ repoDir: '/repo' })
    expect(pushed.ok).toBe(false)
    if (!pushed.ok) expect(pushed.error).toBe('host-mismatch')
    // Ensure git push was never invoked with token.
    expect(gitRunner.mock.calls.some(call => call[0].args[0] === 'push')).toBe(false)
    await ctx.fiber.dispose()
  })

  it('pushes to authorized GitHub host and publishes a release with an uploaded asset', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-gh-test-'))
    const assetFile = join(dir, 'bundle.zip')
    writeFileSync(assetFile, Buffer.from('PK-test-zip'))

    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/user')) {
        return jsonResponse({ id: 1, login: 'dev', name: 'Dev', avatar_url: '', html_url: 'https://github.com/dev', email: null })
      }
      if (url.endsWith('/repos/dev/app/releases') && init?.method === 'POST') {
        return jsonResponse({
          id: 99, tag_name: 'v1.0.0', name: 'v1.0.0', body: 'Initial release',
          draft: false, prerelease: false, html_url: 'https://github.com/dev/app/releases/tag/v1.0.0',
          target_commitish: 'main', created_at: '2026-12-01T00:00:00Z', published_at: '2026-12-01T00:00:00Z',
          upload_url: 'https://uploads.github.com/repos/dev/app/releases/99/assets{?name,label}',
          assets: [],
        }, 201)
      }
      if (url.startsWith('https://uploads.github.com/repos/dev/app/releases/99/assets')) {
        return jsonResponse({
          id: 500, name: 'bundle.zip', size: 11, download_count: 0,
          browser_download_url: 'https://github.com/dev/app/releases/download/v1.0.0/bundle.zip',
          content_type: 'application/zip',
        }, 201)
      }
      return jsonResponse({ message: 'not found' }, 404)
    })

    const gitRunner = vi.fn<GitCommandRunner>(async ({ args }) => {
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return { exitCode: 0, stdout: `${dir}\n`, stderr: '' }
      if (args[0] === 'symbolic-ref') return { exitCode: 0, stdout: 'main\n', stderr: '' }
      if (args[0] === 'rev-parse' && args.includes('@{upstream}')) return { exitCode: 0, stdout: 'origin/main\n', stderr: '' }
      if (args[0] === 'remote' && args[1] === '-v') return { exitCode: 0, stdout: 'origin git@github.com:dev/app.git (push)\n', stderr: '' }
      if (args[0] === 'remote' && args[1] === 'get-url') return { exitCode: 0, stdout: 'git@github.com:dev/app.git\n', stderr: '' }
      if (args[0] === 'push') return { exitCode: 0, stdout: '', stderr: 'To github.com:dev/app.git\n   aaa..bbb main -> main\n' }
      return { exitCode: 0, stdout: '', stderr: '' }
    })

    try {
      const { ctx, service } = await createService({ fetchImpl, gitRunner })
      await service.signInWithToken('ghp_valid_123')

      const pushRes = await service.pushBranch({ repoDir: dir })
      expect(pushRes.ok).toBe(true)
      if (pushRes.ok) {
        expect(pushRes.data.owner).toBe('dev')
        expect(pushRes.data.repo).toBe('app')
        expect(pushRes.data.branch).toBe('main')
      }

      const relRes = await service.createRelease({
        owner: 'dev',
        repo: 'app',
        tagName: 'v1.0.0',
        name: 'v1.0.0',
        body: 'Initial release',
        assetPaths: [assetFile],
      })
      expect(relRes.ok).toBe(true)
      if (relRes.ok) {
        expect(relRes.data.release.tagName).toBe('v1.0.0')
        expect(relRes.data.uploadedAssets).toHaveLength(1)
        expect(relRes.data.uploadedAssets[0]?.name).toBe('bundle.zip')
      }

      // Write timeout reports unknown so callers never blindly retry.
      gitRunner.mockRejectedValueOnce(new GitHubAccountError('unknown', 'Git push timed out'))
      const unknownPush = await service.pushBranch({ repoDir: dir })
      expect(unknownPush.ok).toBe(false)
      if (!unknownPush.ok) expect(unknownPush.error).toBe('unknown')

      await ctx.fiber.dispose()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('GitHubAccount Actions workflow dispatch, polling, and artifact download', () => {
  it('lists workflows, dispatches workflow_dispatch, inspects run/jobs/artifacts, and downloads without leaking token on redirect', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-gh-artifact-'))
    const redirectAuthHeaders: Array<string | null> = []

    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/user')) {
        return jsonResponse({ id: 1, login: 'dev', name: 'Dev', avatar_url: '', html_url: 'https://github.com/dev', email: null })
      }
      if (url.includes('/actions/workflows?per_page=100')) {
        return jsonResponse({
          workflows: [{ id: 10, name: 'Package macOS', path: '.github/workflows/macos-package-hosted.yml', state: 'active', html_url: 'https://github.com/dev/app/actions/workflows/macos-package-hosted.yml' }],
        })
      }
      if (url.endsWith('/actions/workflows/macos-package-hosted.yml/dispatches') && init?.method === 'POST') {
        return new Response(null, { status: 204 })
      }
      if (url.includes('/actions/workflows/macos-package-hosted.yml/runs')) {
        return jsonResponse({
          workflow_runs: [{
            id: 777, name: 'Package macOS', workflow_id: 10, run_number: 5, event: 'workflow_dispatch',
            status: 'completed', conclusion: 'success', head_branch: 'master', head_sha: 'abc123',
            html_url: 'https://github.com/dev/app/actions/runs/777', created_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:20:00Z',
          }],
        })
      }
      if (url.endsWith('/actions/runs/777')) {
        return jsonResponse({
          id: 777, name: 'Package macOS', workflow_id: 10, run_number: 5, event: 'workflow_dispatch',
          status: 'completed', conclusion: 'success', head_branch: 'master', head_sha: 'abc123',
          html_url: 'https://github.com/dev/app/actions/runs/777', created_at: '2026-12-02T00:00:00Z', updated_at: '2026-12-02T00:20:00Z',
        })
      }
      if (url.includes('/actions/runs/777/jobs')) {
        return jsonResponse({
          jobs: [{
            id: 888, name: 'macOS arm64 / unsigned', status: 'completed', conclusion: 'success',
            runner_name: 'macos-15', html_url: 'https://github.com/dev/app/actions/runs/777/job/888',
            started_at: '2026-12-02T00:00:05Z', completed_at: '2026-12-02T00:18:00Z',
            steps: [{ name: 'Build unsigned installers', status: 'completed', conclusion: 'success', number: 1 }],
          }],
        })
      }
      if (url.includes('/actions/runs/777/artifacts')) {
        return jsonResponse({
          artifacts: [{
            id: 999, name: 'waibibabo-macos-arm64-0.1.3-unsigned', size_in_bytes: 16,
            expired: false, created_at: '2026-12-02T00:19:00Z', expires_at: '2026-12-16T00:19:00Z',
          }],
        })
      }
      if (url.endsWith('/actions/artifacts/999')) {
        return jsonResponse({
          id: 999, name: 'waibibabo-macos-arm64-0.1.3-unsigned', size_in_bytes: 16,
          expired: false, created_at: '2026-12-02T00:19:00Z', expires_at: '2026-12-16T00:19:00Z',
        })
      }
      if (url.endsWith('/actions/artifacts/999/zip')) {
        return new Response(null, { status: 302, headers: { Location: 'https://blob.storage.example/signed-zip' } })
      }
      if (url === 'https://blob.storage.example/signed-zip') {
        const headers = new Headers(init?.headers)
        redirectAuthHeaders.push(headers.get('authorization'))
        return new Response(Buffer.from('FAKE-ZIP-CONTENT'), { status: 200, headers: { 'content-length': '16' } })
      }
      return jsonResponse({ message: `unexpected ${url}` }, 404)
    })

    const extractZip = vi.fn(async (_zipPath: string, destDir: string) => {
      writeFileSync(join(destDir, 'Waibibabo-0.1.3-arm64.dmg'), Buffer.from('dmg-bytes'))
    })

    try {
      const ctx = new Context()
      const credentials = new MemoryCredentials(ctx)
      ctx.set('credentials', credentials)
      const service = new GitHubAccount(ctx, {}, { fetchImpl, extractZip, sleep: async () => {} })
      await service[Service.init]()
      await service.signInWithToken('gho_workflow_token')

      const wfs = await service.listWorkflows('dev', 'app')
      expect(wfs.ok).toBe(true)
      if (wfs.ok) expect(wfs.data[0]?.path).toBe('.github/workflows/macos-package-hosted.yml')

      const dispatched = await service.dispatchWorkflow({
        owner: 'dev',
        repo: 'app',
        workflowId: 'macos-package-hosted.yml',
        ref: 'master',
        inputs: { architecture: 'all', version_mode: 'follow-dsh' },
      })
      expect(dispatched.ok).toBe(true)

      const runs = await service.listWorkflowRuns({ owner: 'dev', repo: 'app', workflowId: 'macos-package-hosted.yml' })
      expect(runs.ok).toBe(true)
      if (runs.ok) expect(runs.data[0]?.id).toBe(777)

      const detail = await service.getWorkflowRunDetail('dev', 'app', 777)
      expect(detail.ok).toBe(true)
      if (detail.ok) {
        expect(detail.data.jobs[0]?.name).toBe('macOS arm64 / unsigned')
        expect(detail.data.artifacts[0]?.id).toBe(999)
      }

      const downloaded = await service.downloadWorkflowArtifact({
        owner: 'dev',
        repo: 'app',
        artifactId: 999,
        outputDir: outDir,
        extract: true,
      })
      expect(downloaded.ok).toBe(true)
      if (downloaded.ok) {
        expect(downloaded.data.sizeInBytes).toBe(16)
        expect(downloaded.data.extractedFiles.some(file => file.endsWith('Waibibabo-0.1.3-arm64.dmg'))).toBe(true)
      }
      // Authorization header MUST NOT be forwarded to third-party blob storage redirect.
      expect(redirectAuthHeaders).toEqual([null])

      await ctx.fiber.dispose()
    } finally {
      rmSync(outDir, { recursive: true, force: true })
    }
  })
})
