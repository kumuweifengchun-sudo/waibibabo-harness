// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { GitHubAccountView } from '@deepseek-ai/dsh-github-account/types'
import type {} from '../src/client/index.ts'
import { en } from '../src/client/locales.ts'
import { GitHubSettingsSection, type GitHubSettingsSectionProps } from '../src/client/GitHubSettingsSection.tsx'
import { GitHubPanel, type GitHubPanelProps } from '../src/client/GitHubPanel.tsx'
import { GitHubPushToolView, GitHubReleaseToolView, type GitHubToolViewProps } from '../src/client/GitHubToolViews.tsx'
import type { ClientGitHubState, GitHubInjected } from '../src/client/types.ts'

afterEach(() => {
  cleanup()
})

function translate(key: keyof typeof en, params?: Record<string, string | number>): string {
  let text: string = en[key]
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{{${k}}}`, String(v))
    }
  }
  return text
}

function makeInjected(initialView: GitHubAccountView): {
  store: ReturnType<typeof createSnapshotStore<ClientGitHubState>>
  injected: GitHubInjected
} {
  const store = createSnapshotStore<ClientGitHubState>({
    view: initialView,
    busy: false,
    streamFailed: false,
  })
  const injected: GitHubInjected = {
    hooks: { github: store },
    startDeviceFlow: vi.fn(async () => {
      const next: GitHubAccountView = {
        ...initialView,
        status: 'authorizing',
        pendingDevice: {
          userCode: 'WXYZ-9876',
          verificationUri: 'https://github.com/login/device',
          expiresAt: Date.now() + 600_000,
        },
      }
      store.set({ view: next, busy: false, streamFailed: false })
      return next
    }),
    cancelSignIn: vi.fn(async () => {
      const next: GitHubAccountView = { ...initialView, status: 'signed-out', pendingDevice: null }
      store.set({ view: next, busy: false, streamFailed: false })
      return next
    }),
    signInWithToken: vi.fn(async () => initialView),
    signOut: vi.fn(async () => initialView),
    refreshProfile: vi.fn(async () => initialView),
    listRepositories: vi.fn(async () => ({
      ok: true as const,
      data: {
        page: 1,
        perPage: 30,
        hasMore: false,
        repositories: [
          {
            id: 1,
            owner: 'octocat',
            name: 'demo-repo',
            fullName: 'octocat/demo-repo',
            description: 'Sample repo',
            private: false,
            defaultBranch: 'main',
            htmlUrl: 'https://github.com/octocat/demo-repo',
            cloneUrl: 'https://github.com/octocat/demo-repo.git',
            language: 'TypeScript',
            stargazersCount: 5,
            updatedAt: '2026-12-01T00:00:00Z',
            pushedAt: '2026-12-01T00:00:00Z',
            canPush: true,
            isAdmin: true,
          },
        ],
      },
    })),
    listBranches: vi.fn(async () => ({ ok: true as const, data: [] })),
    inspectLocalRepo: vi.fn(async () => ({
      ok: true as const,
      data: {
        isGitRepo: true,
        rootDir: '/workspace/demo-repo',
        branch: 'main',
        detached: false,
        remoteName: 'origin',
        remoteUrl: 'https://github.com/octocat/demo-repo.git',
        owner: 'octocat',
        repo: 'demo-repo',
        hostMatches: true,
        upstream: 'origin/main',
        ahead: 1,
        behind: 0,
        dirtyFiles: 0,
        stagedFiles: 0,
        untrackedFiles: 0,
        unpushedCommits: [
          { sha: '1234567890', shortSha: '1234567', subject: 'feat: add github sync', author: 'Octo', date: '2026-12-01' },
        ],
      },
    })),
    cloneRepository: vi.fn(async () => ({
      ok: true as const,
      data: { localPath: '/tmp/demo-repo', owner: 'octocat', repo: 'demo-repo', branch: 'main', workspaceId: 'ws-1' },
    })),
    pushBranch: vi.fn(async () => ({
      ok: true as const,
      data: { repoDir: '/workspace/demo-repo', remote: 'origin', branch: 'main', owner: 'octocat', repo: 'demo-repo', summary: 'main -> main' },
    })),
    createAndPushTag: vi.fn(async () => ({
      ok: true as const,
      data: { repoDir: '/workspace/demo-repo', remote: 'origin', tagName: 'v1.0.0', owner: 'octocat', repo: 'demo-repo' },
    })),
    listReleases: vi.fn(async () => ({
      ok: true as const,
      data: [
        {
          id: 10,
          tagName: 'v1.0.0',
          name: 'Release v1.0.0',
          body: 'First release',
          draft: false,
          prerelease: false,
          htmlUrl: 'https://github.com/octocat/demo-repo/releases/tag/v1.0.0',
          targetCommitish: 'main',
          createdAt: '2026-12-01T00:00:00Z',
          publishedAt: '2026-12-01T00:00:00Z',
          assets: [],
        },
      ],
    })),
    generateReleaseNotes: vi.fn(async () => ({ ok: true as const, data: { name: 'v1.1.0', body: '## Changes' } })),
    createRelease: vi.fn(async () => ({
      ok: true as const,
      data: {
        release: {
          id: 11,
          tagName: 'v1.1.0',
          name: 'v1.1.0',
          body: '## Changes',
          draft: false,
          prerelease: false,
          htmlUrl: 'https://github.com/octocat/demo-repo/releases/tag/v1.1.0',
          targetCommitish: 'main',
          createdAt: '2026-12-02T00:00:00Z',
          publishedAt: '2026-12-02T00:00:00Z',
          assets: [],
        },
        uploadedAssets: [],
      },
    })),
    pickDirectory: vi.fn(async () => '/tmp'),
    openExternal: vi.fn(),
  }
  return { store, injected }
}

const signedOutView: GitHubAccountView = {
  status: 'signed-out',
  host: 'github.com',
  deviceFlowConfigured: true,
  authKind: null,
  profile: null,
  scopes: [],
  pendingDevice: null,
  error: null,
  errorMessage: null,
}

const signedInView: GitHubAccountView = {
  status: 'signed-in',
  host: 'github.com',
  deviceFlowConfigured: true,
  authKind: 'device-flow',
  profile: {
    id: 1,
    login: 'octocat',
    name: 'Octo Cat',
    avatarUrl: '',
    htmlUrl: 'https://github.com/octocat',
    email: 'octo@example.com',
  },
  scopes: ['repo', 'read:user'],
  pendingDevice: null,
  error: null,
  errorMessage: null,
}

describe('GitHubSettingsSection', () => {
  it('starts Device Flow and renders one-time code with browser open action', async () => {
    const { store, injected } = makeInjected(signedOutView)
    const sectionProps: Partial<GitHubSettingsSectionProps> = {
      ...injected,
      useGithub: ((selector: (s: ClientGitHubState) => unknown) => selector(store.getSnapshot())) as GitHubSettingsSectionProps['useGithub'],
      t: translate as GitHubSettingsSectionProps['t'],
    }
    const { rerender } = render(
      <GitHubSettingsSection {...(sectionProps as GitHubSettingsSectionProps)} />,
    )

    fireEvent.click(screen.getByRole('button', { name: en.signInDevice }))
    await waitFor(() => { expect(injected.startDeviceFlow).toHaveBeenCalledOnce() })

    rerender(
      <GitHubSettingsSection {...(sectionProps as GitHubSettingsSectionProps)} />,
    )
    expect(screen.getByText('WXYZ-9876')).toBeTruthy()
    expect(injected.openExternal).toHaveBeenCalledWith('https://github.com/login/device')
  })
})

describe('GitHubPanel', () => {
  it('lists repositories, inspects local unpushed commits, and loads releases', async () => {
    const { store, injected } = makeInjected(signedInView)
    const workspaceSnapshot = {
      items: [{
        workspaceId: 'ws-1' as never,
        title: 'demo-repo',
        path: '/workspace/demo-repo',
        sessionIds: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
      archivedSessionIds: [],
      pinnedSessionIds: [],
      state: 'idle' as const,
      phase: 'ready' as const,
      error: null,
    }
    const panelProps: Partial<GitHubPanelProps> = {
      ...injected,
      useGithub: ((selector: (s: ClientGitHubState) => unknown) => selector(store.getSnapshot())) as GitHubPanelProps['useGithub'],
      useWorkspaces: ((selector: (s: typeof workspaceSnapshot) => unknown) => selector(workspaceSnapshot)) as GitHubPanelProps['useWorkspaces'],
      t: translate as GitHubPanelProps['t'],
    }

    render(
      <GitHubPanel {...(panelProps as GitHubPanelProps)} />,
    )

    await waitFor(() => { expect(screen.getByText('octocat/demo-repo')).toBeTruthy() })

    fireEvent.click(screen.getByRole('tab', { name: en.tabPush }))
    await waitFor(() => { expect(screen.getByText('feat: add github sync')).toBeTruthy() })

    fireEvent.click(screen.getByRole('button', { name: en.pushSubmit }))
    await waitFor(() => { expect(injected.pushBranch).toHaveBeenCalledOnce() })

    fireEvent.click(screen.getByRole('tab', { name: en.tabReleases }))
    fireEvent.click(screen.getByRole('button', { name: en.releaseLoad }))
    await waitFor(() => { expect(screen.getByText('Release v1.0.0')).toBeTruthy() })
  })
})

describe('GitHubToolViews', () => {
  it('renders push and release result cards with external release link', () => {
    const pushProps: Partial<Extract<GitHubToolViewProps, { phase: 'result' }>> = {
      phase: 'result',
      block: {
        kind: 'tool-result',
        seq: 1,
        time: Date.now(),
        callId: 'call-push',
        name: 'github_push',
        args: {} as never,
        call: { name: 'github_push', argsRaw: '{}' },
        callTime: Date.now(),
        isError: false,
        content: [],
        meta: { kind: 'github-push', fullName: 'octocat/demo-repo', branch: 'main', summary: 'main -> main' },
        subCalls: [],
      },
      t: translate as GitHubToolViewProps['t'],
    }
    const releaseProps: Partial<Extract<GitHubToolViewProps, { phase: 'result' }>> = {
      phase: 'result',
      block: {
        kind: 'tool-result',
        seq: 2,
        time: Date.now(),
        callId: 'call-release',
        name: 'github_release',
        args: {} as never,
        call: { name: 'github_release', argsRaw: '{}' },
        callTime: Date.now(),
        isError: false,
        content: [],
        meta: {
          kind: 'github-release',
          fullName: 'octocat/demo-repo',
          tagName: 'v1.0.0',
          htmlUrl: 'https://github.com/octocat/demo-repo/releases/tag/v1.0.0',
          draft: false,
          prerelease: false,
        },
        subCalls: [],
      },
      t: translate as GitHubToolViewProps['t'],
    }
    render(
      <>
        <GitHubPushToolView {...(pushProps as GitHubToolViewProps)} />
        <GitHubReleaseToolView {...(releaseProps as GitHubToolViewProps)} />
      </>,
    )

    expect(screen.getByText('Pushed main to octocat/demo-repo')).toBeTruthy()
    expect(screen.getByText('Published release v1.0.0 on octocat/demo-repo')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'https://github.com/octocat/demo-repo/releases/tag/v1.0.0' })).toBeTruthy()
  })
})
