/** Register interactive terminal tabs, workspace directory selection, and workspace-scoped sync with the sidebar. */
import type { ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { WebTerminalId, WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller/types'
import type { SidebarRightTabParamsMap, SidebarRightTarget, TabId } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-api-terminal-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-theme/client'
import { PluginArtworkTerminal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { workspaceDirectoriesFor } from './directories.ts'
import { TerminalGuide, type TerminalGuideInjected } from './TerminalGuide.tsx'
import { LazyTerminalBody } from './LazyTerminalBody.tsx'
import { TerminalTitle } from './TerminalTitle.tsx'
import { AgentTerminalOpener, type AgentTerminalOpenerInjected } from './AgentTerminalOpener.tsx'
import {
  TerminalDirectoryPicker, type TerminalDirectoryPickerInjected, type TerminalDirectoryRequest,
} from './TerminalDirectoryPicker.tsx'
import type { TerminalInjected } from './face.ts'
import { en, ja, es, fr, de, ru, pt, zh } from './locales.ts'

/** Services needed by the terminal's sidebar seats. */
export const inject = ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs', 'webTerminals', 'theme', 'shortcuts']

/**
 * Register the terminal type, observable views, workspace directory chooser and background process cleanup.
 * @param ctx - Client root Context with sidebar and terminal services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => {
    const sync = (): void => { ctx.webTerminals.retainTabs(ctx.sidebarRight.openTabs.getSnapshot().filter(tab => tab.kind === 'terminal')) }
    const unsubscribe = ctx.sidebarRight.openTabs.subscribe(sync)
    sync()
    return () => { unsubscribe(); ctx.webTerminals.retainTabs([]) }
  }, 'ui-sidebar-terminal.window-holds')
  const target = (sessionId: SessionId, key: string): SidebarRightTabParamsMap['terminal'] | undefined =>
    ctx.sidebarRight.tabDomain.occurrence(sessionId, { id: key as TabId }).navigation.getSnapshot().params
  const terminalId = (sessionId: SessionId, key: string): WebTerminalId | undefined => {
    const params = target(sessionId, key)
    return params !== undefined && 'terminalId' in params ? params.terminalId : undefined
  }
  const view = (sessionId: SessionId, key: string) => {
    const params = target(sessionId, key)
    const contentId = ctx.sidebarRight.tabDomain.occurrence(sessionId, { id: key as TabId }).navigation.getSnapshot().address
    const shellPath = params !== undefined && 'shellPath' in params ? params.shellPath : undefined
    const cwd = params !== undefined && 'cwd' in params ? params.cwd : undefined
    return ctx.webTerminals.view(sessionId, key, contentId, terminalId(sessionId, key), shellPath, cwd)
  }
  const namespace = 'sidebarTerminal'
  const id = '@deepseek-ai/dsh-client-ui-sidebar-terminal'
  const t = ctx.locale.bind(namespace)
  let pendingDirectoryLaunch: { readonly target: SidebarRightTarget; readonly directories: readonly string[] } | undefined
  const directoryPickerRequest = createSnapshotStore<TerminalDirectoryRequest | null>(null)
  const cancelDirectoryPicker = (): void => {
    pendingDirectoryLaunch = undefined
    directoryPickerRequest.set(null)
  }
  const chooseDirectory = (cwd: string): void => {
    const pending = pendingDirectoryLaunch
    pendingDirectoryLaunch = undefined
    directoryPickerRequest.set(null)
    if (pending !== undefined) ctx.sidebarRight.openTabFromTarget('terminal', pending.target, { params: { cwd } })
  }
  ctx.effect(() => ctx.shortcuts.register({
    id: 'terminal.new' as ShortcutCommandId, label: () => t('new'), aliases: ['new terminal', 'shell'],
    defaults: {
      'desktop:macos': { code: 'Backquote', modifiers: ['control'] },
      'desktop:windows': { code: 'Backquote', modifiers: ['control'] },
      'desktop:linux': { code: 'Backquote', modifiers: ['control'] },
      'web:macos': { code: 'Backquote', modifiers: ['control'] },
      'web:windows': { code: 'Backquote', modifiers: ['control'] },
    },
    regions: ['page', 'editable', 'terminal'], modals: [],
    resolve: ({ target: element }) => {
      const commandTarget = ctx.sidebarRight.commandTarget(element)
      if (commandTarget === undefined) return { status: 'blocked', reason: t('shortcut.noSession') }
      return { status: 'handled', run: () => {
        const directories = workspaceDirectoriesFor(ctx.get('workspaces')?.list.getSnapshot().items ?? [], commandTarget.sessionId)
        if (directories.length > 1) {
          pendingDirectoryLaunch = { target: commandTarget, directories }
          directoryPickerRequest.set({ directories })
          return
        }
        ctx.sidebarRight.openTabFromTarget('terminal', commandTarget)
      } }
    },
  }), 'ui-sidebar-terminal: shortcut')
  ctx.effect(() => ctx.locale.register(namespace, { zh, en, ja, es, fr, de, ru, pt }), 'ui-sidebar-terminal.copy')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id, kind: 'terminal', multiple: true, priority: 'builtin', title: () => t('title'),
    guide: [{ id: 'new', order: 20, title: () => t('new'), description: () => t('description'), icon: PluginArtworkTerminal }],
  }), 'ui-sidebar-terminal.type')
  // Tabs removed as a mirror of a terminal that already closed elsewhere detach locally instead of closing the Host process twice.
  const syncingClose = new Set<string>()
  const closeSyncedTab = (sessionId: SessionId, tabId: TabId): void => {
    const key = `${sessionId}:${tabId}`
    syncingClose.add(key)
    try { ctx.sidebarRight.closeIn(sessionId, tabId) }
    finally { syncingClose.delete(key) }
  }
  const closeMirroredTabs = (closedId: WebTerminalId, originSessionId: SessionId, originTabId: TabId): void => {
    for (const tab of ctx.sidebarRight.openTabs.getSnapshot()) {
      if (tab.kind !== 'terminal') continue
      if (tab.sessionId === originSessionId && tab.tabId === originTabId) continue
      if (ctx.webTerminals.boundTerminal(tab.sessionId, tab.contentId) !== closedId) continue
      closeSyncedTab(tab.sessionId, tab.tabId)
    }
  }
  ctx.effect(() => ctx.sidebarRight.registerCloseHandler('terminal', (sessionId, tab) => {
    const closeKey = `${sessionId}:${tab.id}`
    if (syncingClose.delete(closeKey)) {
      ctx.webTerminals.detachTab(sessionId, tab.id, tab.contentId)
      return
    }
    const explicit = terminalId(sessionId, tab.id)
    const bound = explicit ?? ctx.webTerminals.boundTerminal(sessionId, tab.contentId)
    ctx.webTerminals.close(sessionId, tab.id, tab.contentId, explicit)
    if (bound !== undefined) closeMirroredTabs(bound, sessionId, tab.id)
  }), 'ui-sidebar-terminal.close')
  const inject = (sessionId: SessionId): TerminalInjected => ({
    view: key => view(sessionId, key),
    keyedHooks: { terminal: key => view(sessionId, key).state },
  })
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.guide.entry', () => ctx.slots.register({
    name: 'sidebar.right.tab.guide.entry', key: id, locale: namespace,
    inject: (sessionId): TerminalGuideInjected => ({
      hooks: { shortcuts: ctx.shortcuts.catalog },
      loadShells: signal => ctx.webTerminals.launchShells(sessionId, signal),
      selectShell: (path) => { ctx.webTerminals.selectShell(path) },
    }),
  }, TerminalGuide)), 'ui-sidebar-terminal.guide')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab', key: id, locale: namespace,
      inject,
    }, LazyTerminalBody,
  )), 'ui-sidebar-terminal.body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: id, locale: namespace, inject }, TerminalTitle,
  )), 'ui-sidebar-terminal.title')
  ctx.effect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'terminal-directory-picker', locale: namespace,
    inject: (): TerminalDirectoryPickerInjected => ({
      hooks: { request: directoryPickerRequest },
      choose: chooseDirectory,
      cancel: cancelDirectoryPicker,
    }),
  }, TerminalDirectoryPicker)), 'ui-sidebar-terminal.directory-picker')
  const openSyncedTerminals = (sessionId: SessionId, terminals: readonly WebTerminalInfo[]): void => {
    for (const info of terminals) {
      const shouldSync = info.origin === 'agent' || info.workspaceId !== undefined
      if (!shouldSync || info.state !== 'running' || ctx.webTerminals.isRepresented(sessionId, info.id)) continue
      const before = new Set(ctx.sidebarRight.tabsIn(sessionId).map(tab => tab.id))
      ctx.sidebarRight.openTabIn(sessionId, 'terminal', { params: { terminalId: info.id } })
      // Binding before the body mounts keeps the tab attached to this terminal across reload.
      const opened = ctx.sidebarRight.tabsIn(sessionId).find(tab => tab.kind === 'terminal' && !before.has(tab.id))
      if (opened !== undefined) ctx.webTerminals.bind(sessionId, opened.contentId, info.id)
    }
  }
  // Terminals each Session's latest roster listed under Agent control or shared across its Workspace.
  // One that leaves the roster was ended by its Agent, Session, or another Workspace Session, so this window closes its tabs.
  const agentControlled = new Map<SessionId, ReadonlySet<WebTerminalId>>()
  const workspaceTerminals = new Map<SessionId, ReadonlySet<WebTerminalId>>()
  const latestRosters = new Map<SessionId, readonly WebTerminalInfo[]>()
  const closeEndedTerminals = (sessionId: SessionId, terminals: readonly WebTerminalInfo[]): void => {
    const listed = new Set(terminals.map(info => info.id))
    const endedAgent = new Set([...agentControlled.get(sessionId) ?? []].filter(terminal => !listed.has(terminal)))
    const endedWorkspace = new Set([...workspaceTerminals.get(sessionId) ?? []].filter(terminal => !listed.has(terminal)))
    const controlled = terminals.filter(info => info.origin === 'agent' && info.control === 'agent')
    const shared = terminals.filter(info => info.origin === 'user' && info.workspaceId !== undefined)
    agentControlled.set(sessionId, new Set(controlled.map(info => info.id)))
    workspaceTerminals.set(sessionId, new Set(shared.map(info => info.id)))
    for (const tab of ctx.sidebarRight.tabsIn(sessionId)) {
      if (tab.kind !== 'terminal') continue
      const bound = ctx.webTerminals.boundTerminal(sessionId, tab.contentId)
      if (bound === undefined) continue
      if (endedAgent.has(bound) || endedWorkspace.has(bound) || (!listed.has(bound) && ctx.webTerminals.isClosed(bound))) {
        closeSyncedTab(sessionId, tab.id)
      }
    }
  }
  const syncTerminals = (sessionId: SessionId, terminals: readonly WebTerminalInfo[]): void => {
    latestRosters.set(sessionId, terminals)
    closeEndedTerminals(sessionId, terminals)
    openSyncedTerminals(sessionId, terminals)
  }
  ctx.effect(() => {
    const mounted = ctx.sidebarRight.mounted
    const syncMounted = (): void => {
      const activeSession = mounted.getSnapshot()
      if (activeSession === undefined) return
      const roster = latestRosters.get(activeSession)
      if (roster !== undefined) syncTerminals(activeSession, roster)
      ctx.webTerminals.activateSession(activeSession)
    }
    const unsubscribe = mounted.subscribe(syncMounted)
    syncMounted()
    return unsubscribe
  }, 'ui-sidebar-terminal.mounted-sync')
  const watches = new Map<SessionId, AgentTerminalOpenerInjected>()
  ctx.effect(() => () => {
    cancelDirectoryPicker()
    latestRosters.clear()
    agentControlled.clear()
    workspaceTerminals.clear()
    watches.clear()
  }, 'ui-sidebar-terminal.state')
  ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions', id: 'agent-terminals', locale: namespace,
    inject: (sessionId): AgentTerminalOpenerInjected => {
      let watch = watches.get(sessionId)
      if (watch === undefined) {
        watch = {
          watchAgentTerminals: () => ctx.webTerminals.watch(sessionId, (terminals) => {
            syncTerminals(sessionId, terminals)
          }),
        }
        watches.set(sessionId, watch)
      }
      return watch
    },
  }, AgentTerminalOpener)), 'ui-sidebar-terminal.agent-terminals')
}
