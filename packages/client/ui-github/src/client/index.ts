/** Browser entry for GitHub settings, sidebar panel, and chat tool views over `remote.githubAccount`. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import remote from '@deepseek-ai/dsh-github-account/remote'
import type { GitHubAccountView, GitHubResult } from '@deepseek-ai/dsh-github-account/types'
import { GitHubSettingsIcon, GitHubSidebarIcon } from './GitHubIcon.tsx'
import { GitHubPanel } from './GitHubPanel.tsx'
import { GitHubSettingsSection } from './GitHubSettingsSection.tsx'
import {
  GitHubArtifactDownloadToolView,
  GitHubCloneToolView,
  GitHubPushToolView,
  GitHubReleaseToolView,
  GitHubWorkflowDispatchToolView,
} from './GitHubToolViews.tsx'
import { en, GITHUB_LOCALE_NS, zh, type GitHubLocaleKey } from './locales.ts'
import type { ClientGitHubState, GitHubInjected } from './types.ts'

export type { ClientGitHubState, GitHubInjected } from './types.ts'

const PANEL_ID = 'github' as MainPanelId

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** GitHub account settings, workspace panel, and tool-card copy. */
    'github.ui': GitHubLocaleKey
  }
}

/** Depend only on `remote` at top level so namespace mounting precedes slot activation. */
export const inject = ['remote']

async function callGitHub<T>(
  request: () => Promise<{ ok: true; value: GitHubResult<T> } | { ok: false; error?: { message?: string } }>,
  mutation = false,
): Promise<GitHubResult<T>> {
  try {
    const response = await request()
    if (response.ok) return response.value
    return {
      ok: false,
      error: mutation ? 'unknown' : 'network',
      message: response.error?.message ?? 'Failed to reach Host GitHub service.',
    }
  } catch (error) {
    return {
      ok: false,
      error: mutation ? 'unknown' : 'network',
      message: error instanceof Error ? error.message : 'Disconnected from Host GitHub service.',
    }
  }
}

/**
 * Mount the `remote.githubAccount` client, subscribe to live account state, and register Settings,
 * Sidebar, Main Panel, and Tool View slots.
 * @param ctx - browser Cordis context.
 */
export function apply(ctx: Context): void {
  const initial: ClientGitHubState = { view: undefined, busy: false, streamFailed: false }
  const source = createSnapshotStore(initial)

  ctx.plugin(async (owner) => {
    await owner.remote.$mount(remote)
    owner.inject(['remote.githubAccount', 'slots', 'locale', 'remoteAccess'], (scope) => {
      scope.effect(() => scope.locale.register(GITHUB_LOCALE_NS, { en, zh }), 'ui-github: dictionaries')
      const t = scope.locale.bind(GITHUB_LOCALE_NS)
      const github = scope.remote.githubAccount
      let disposed = false

      const publish = (patch: Partial<ClientGitHubState>): void => {
        if (disposed) return
        const prev = source.getSnapshot()
        const next = { ...prev, ...patch }
        const justSignedIn = prev.view?.status === 'authorizing' && next.view?.status === 'signed-in'
        source.set(next)
        if (justSignedIn) {
          const desktop = (globalThis as { dshDesktop?: { activate?: () => Promise<void> } }).dshDesktop
          void desktop?.activate?.().catch(() => {
            scope.logger.warn('ui-github: native window activation failed')
          })
        }
      }

      const runAccount = async (
        action: () => Promise<{ ok: true; value: GitHubAccountView } | { ok: false }>,
      ): Promise<GitHubAccountView | undefined> => {
        if (source.getSnapshot().busy) return undefined
        publish({ busy: true, streamFailed: false })
        try {
          const response = await action()
          if (!response.ok) return undefined
          publish({ view: response.value })
          return response.value
        } catch (_rpcError) {
          publish({ streamFailed: true })
          return undefined
        } finally {
          publish({ busy: false })
        }
      }

      const injected: GitHubInjected = {
        hooks: { github: source },
        startDeviceFlow: () => runAccount(() => github.startDeviceFlow()),
        cancelSignIn: () => runAccount(() => github.cancelSignIn()),
        signInWithToken: token => runAccount(() => github.signInWithToken(token)),
        signOut: () => runAccount(() => github.signOut()),
        refreshProfile: () => runAccount(() => github.refreshProfile()),
        listRepositories: input => callGitHub(() => github.listRepositories(input ?? {})),
        listBranches: (ownerName, repoName) => callGitHub(() => github.listBranches(ownerName, repoName)),
        inspectLocalRepo: repoDir => callGitHub(() => github.inspectLocalRepo(repoDir)),
        cloneRepository: input => callGitHub(() => github.cloneRepository(input), true),
        pushBranch: input => callGitHub(() => github.pushBranch(input), true),
        createAndPushTag: input => callGitHub(() => github.createAndPushTag(input), true),
        listReleases: (ownerName, repoName) => callGitHub(() => github.listReleases(ownerName, repoName)),
        generateReleaseNotes: input => callGitHub(() => github.generateReleaseNotes(input)),
        createRelease: input => callGitHub(() => github.createRelease(input), true),
        pickDirectory: async () => {
          const picker = scope.get('remote.directoryPicker')
          if (!picker) return null
          try {
            const res = await picker.pick()
            if (res.ok && res.value.status === 'selected') return res.value.path
          } catch (_pickerError) {
            return null
          }
          return null
        },
        openExternal: (url) => {
          window.open(url, '_blank', 'noopener,noreferrer')
        },
      }

      scope.remoteAccess.whenAccess('githubAccount/watch', function* () {
        const stream = scope.remote.$stream<GitHubAccountView>({
          name: 'github-account',
          open: signal => github.watch(signal),
          ended: () => new Error('GitHub account stream ended'),
        })
        const sub = new AbortController()
        yield () => {
          sub.abort()
          publish({ view: undefined })
          return stream.dispose()
        }
        void (async () => {
          try {
            for await (const frame of stream) {
              if (sub.signal.aborted) return
              publish({ view: frame.value, streamFailed: false })
              frame.accept()
            }
          } catch (_streamError) {
            if (!sub.signal.aborted) publish({ streamFailed: true })
          }
        })()
        void runAccount(() => github.getState())
      })

      scope.slots.inject('settings.section', () => scope.slots.register({
        name: 'settings.section',
        id: 'github',
        order: 35,
        label: () => t('navTitle'),
        locale: GITHUB_LOCALE_NS,
        inject: () => injected,
      }, GitHubSettingsSection))

      scope.slots.inject('settings.section.icon', () => scope.slots.register({
        name: 'settings.section.icon',
        id: 'github',
      }, GitHubSettingsIcon))

      scope.slots.inject('sidebar.panellist', () => scope.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 12,
        locale: GITHUB_LOCALE_NS,
        label: () => t('panelTitle'),
      }, GitHubSidebarIcon))

      scope.slots.inject('main', () => scope.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: GITHUB_LOCALE_NS,
        inject: () => injected,
      }, GitHubPanel))

      scope.slots.inject('tool.call.toolview', function* () {
        yield scope.slots.register({
          name: 'tool.call.toolview',
          key: 'github_clone_repo',
          locale: GITHUB_LOCALE_NS,
        }, GitHubCloneToolView)
        yield scope.slots.register({
          name: 'tool.call.toolview',
          key: 'github_push',
          locale: GITHUB_LOCALE_NS,
        }, GitHubPushToolView)
        yield scope.slots.register({
          name: 'tool.call.toolview',
          key: 'github_create_release',
          locale: GITHUB_LOCALE_NS,
        }, GitHubReleaseToolView)
        yield scope.slots.register({
          name: 'tool.call.toolview',
          key: 'github_dispatch_workflow',
          locale: GITHUB_LOCALE_NS,
        }, GitHubWorkflowDispatchToolView)
        yield scope.slots.register({
          name: 'tool.call.toolview',
          key: 'github_download_artifact',
          locale: GITHUB_LOCALE_NS,
        }, GitHubArtifactDownloadToolView)
      })

      scope.effect(() => () => {
        disposed = true
        source.set(initial)
      }, 'ui-github: client state cleanup')
    })
  })
}
