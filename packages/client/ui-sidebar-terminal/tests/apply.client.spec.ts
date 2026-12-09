// @vitest-environment jsdom
/** Terminal views, copy, and tab retention follow the plugin lifetime. */
import { createElement } from 'react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { renderToStaticMarkup } from 'react-dom/server'
import { cleanup, render, waitFor } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import type { ShortcutCommand } from '@deepseek-ai/dsh-client-shortcuts/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WebTerminalId, WebTerminalInfo } from '@deepseek-ai/dsh-api-terminal-controller/types'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import type { SidebarRightCloseHandler } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SidebarRightOpenTab } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { apply, inject } from '../src/client/index.ts'
import { apply as hostApply } from '../src/index.ts'
import { TerminalGuide, type TerminalGuideInjected } from '../src/client/TerminalGuide.tsx'
import { LazyTerminalBody } from '../src/client/LazyTerminalBody.tsx'
import { TerminalTitle } from '../src/client/TerminalTitle.tsx'
import { AgentTerminalOpener, type AgentTerminalOpenerInjected } from '../src/client/AgentTerminalOpener.tsx'
import { TerminalDirectoryPicker, type TerminalDirectoryPickerInjected } from '../src/client/TerminalDirectoryPicker.tsx'
import type { TerminalInjected } from '../src/client/face.ts'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'
import { en, ja, zh, es, fr, de, ru, pt } from '../src/client/locales.ts'

vi.mock('@xterm/xterm', () => ({ Terminal: vi.fn() }))
const SHORTCUT_CATALOG: readonly never[] = []

const renderedTerminal = vi.hoisted(() => vi.fn(() => null))
vi.mock('../src/client/terminal.tsx', () => ({ TerminalBody: renderedTerminal }))

afterEach(() => { cleanup(); renderedTerminal.mockClear() })

async function mountPlugin() {
  const ctx = new Context()
  const tabs = new SidebarRightTabRegistry(ctx)
  ctx.provide('sidebarRightTabs', tabs)
  const entries: {
    name: string
    key?: string
    id?: string
    locale: string
    component: unknown
    inject: (id: SessionId) => unknown
  }[] = []
  const dictionaries = new Map<string, unknown>()
  let closeHandler: SidebarRightCloseHandler | undefined
  const model = { state: {} }
  const represented = new Map<SessionId, Set<WebTerminalId>>()
  const bound = new Map<string, WebTerminalId>()
  const closedIds = new Set<WebTerminalId>()
  const rosterListeners = new Map<SessionId, (terminals: readonly WebTerminalInfo[]) => void>()
  const releaseRoster = vi.fn()
  const terminals = {
    retainTabs: vi.fn(), view: vi.fn(() => model),
    close: vi.fn((_sessionId: SessionId, _key: string, _contentId: string, terminalId?: WebTerminalId) => {
      if (terminalId !== undefined) closedIds.add(terminalId)
    }),
    detachTab: vi.fn((sessionId: SessionId, _key: string, contentId: string) => {
      const id = bound.get(`${sessionId}:${contentId}`)
      bound.delete(`${sessionId}:${contentId}`)
      if (id !== undefined) represented.get(sessionId)?.delete(id)
    }),
    activateSession: vi.fn(),
    isClosed: vi.fn((id: WebTerminalId) => closedIds.has(id)),
    closeFailures: {}, retryClose: vi.fn(),
    launchShells: vi.fn(async () => ({ shells: [], selectedShell: undefined })), selectShell: vi.fn(),
    recover: vi.fn(async (_sessionId: SessionId): Promise<WebTerminalInfo[]> => []),
    watch: vi.fn((sessionId: SessionId, listener: (terminals: readonly WebTerminalInfo[]) => void) => {
      rosterListeners.set(sessionId, listener)
      return releaseRoster
    }),
    isRepresented: vi.fn((sessionId: SessionId, id: WebTerminalId) => represented.get(sessionId)?.has(id) === true || closedIds.has(id)),
    bind: vi.fn((sessionId: SessionId, contentId: string, id: WebTerminalId) => {
      const set = represented.get(sessionId) ?? new Set<WebTerminalId>()
      set.add(id)
      represented.set(sessionId, set)
      bound.set(`${sessionId}:${contentId}`, id)
    }),
    boundTerminal: vi.fn((sessionId: SessionId, contentId: string) => bound.get(`${sessionId}:${contentId}`)),
  }
  let params: { terminalId: WebTerminalId } | { shellPath?: string; cwd?: string } | undefined
  const occurrence = vi.fn(() => ({ navigation: { getSnapshot: () => ({ params, address: 'sidebar://terminal/content' }) } }))
  const sidebarTabs = new Map<SessionId, { id: string; kind: string; contentId: string }[]>()
  const tabsOf = (sessionId: SessionId) => {
    let list = sidebarTabs.get(sessionId)
    if (list === undefined) { list = []; sidebarTabs.set(sessionId, list) }
    return list
  }
  let adopted = true
  const openTabIn = vi.fn((sessionId: SessionId) => {
    if (adopted) {
      const list = tabsOf(sessionId)
      list.push({ id: `tab-${list.length + 1}`, kind: 'terminal', contentId: `sidebar://terminal/${list.length + 1}` })
    }
  })
  const tabsIn = vi.fn((sessionId: SessionId) => [...tabsOf(sessionId)])
  const closeIn = vi.fn((sessionId: SessionId, tabId: string) => {
    const list = tabsOf(sessionId)
    const index = list.findIndex(tab => tab.id === tabId)
    if (index >= 0) {
      const [removed] = list.splice(index, 1)
      if (removed !== undefined) closeHandler?.(sessionId, removed as Parameters<SidebarRightCloseHandler>[1])
    }
  })
  const openTabs = createSnapshotStore<readonly SidebarRightOpenTab[]>([])
  const mounted = createSnapshotStore<SessionId | undefined>(undefined)
  const workspaces = createSnapshotStore<{ items: WorkspaceView[] }>({ items: [] })
  const commandTarget = vi.fn(), openTabFromTarget = vi.fn()
  const commands: ShortcutCommand[] = []
  ctx.provide('webTerminals', terminals as never)
  ctx.provide('workspaces', { list: workspaces } as never)
  ctx.provide('sidebarRight', {
    tabDomain: { occurrence }, openTabIn, tabsIn, closeIn, openTabs, mounted, commandTarget, openTabFromTarget,
    registerCloseHandler: (kind: string, handler: SidebarRightCloseHandler) => { expect(kind).toBe('terminal'); closeHandler = handler; return () => { closeHandler = undefined } },
  } as never)
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => register(),
    register: (options: Omit<typeof entries[number], 'component'>, component: unknown) => { const entry = { ...options, component }; entries.push(entry); return () => { entries.splice(entries.indexOf(entry), 1) } },
  } as never)
  ctx.provide('shortcuts', { register: (command: ShortcutCommand) => {
    commands.push(command)
    return () => { commands.splice(commands.indexOf(command), 1) }
  }, catalog: { getSnapshot: () => SHORTCUT_CATALOG, subscribe: () => () => {} } } as never)
  ctx.provide('locale', {
    bind: () => (key: string) => key,
    register: (name: string, values: unknown) => { dictionaries.set(name, values); return () => { dictionaries.delete(name) } },
  } as never)
  // The plugin injects `theme` because its body reads the `useTheme` standard prop that service publishes.
  ctx.provide('theme', {} as never)
  const fiber = await ctx.plugin({ inject, apply })
  return {
    tabs, entries, dictionaries, terminals, model, occurrence, openTabIn, tabsIn, closeIn, sidebarTabs, tabsOf, openTabs,
    mounted, workspaces, commandTarget, openTabFromTarget, commands, represented, closedIds, rosterListeners, releaseRoster,
    setAdopted(next: boolean) { adopted = next },
    get closeHandler() { return closeHandler },
    setParams(next: typeof params) { params = next },
    async dispose() { await fiber.dispose(); await ctx.fiber.dispose() },
  }
}

it('registers terminal views and the agent terminal opener without recovery or cleanup slots, then releases contributions on unload', async () => {
  expect(hostApply).not.toThrow()
  const h = await mountPlugin()
  try {
    const definition = h.tabs.get('terminal')!
    expect(definition.title('sidebar://terminal')).toBe('title')
    expect(definition.guide?.map(entry => [entry.order, entry.title(), entry.description?.()])).toEqual([[20, 'new', 'description']])
    const Icon = definition.guide?.[0]?.icon
    if (Icon === undefined) throw new Error('Terminal guide icon was not registered')
    expect(renderToStaticMarkup(createElement(Icon, { size: 22 }))).toContain('width="22"')
    expect(renderToStaticMarkup(createElement(Icon))).toContain('width="36"')
    expect(definition.multiple).toBe(true)
    expect(h.dictionaries.get('sidebarTerminal')).toEqual({ en, zh, ja, es, fr, de, ru, pt })
    expect(h.entries.map(entry => [entry.name, entry.component, entry.locale])).toEqual([
      ['sidebar.right.tab.guide.entry', TerminalGuide, 'sidebarTerminal'],
      ['sidebar.right.pane.tab', LazyTerminalBody, 'sidebarTerminal'],
      ['sidebar.right.pane.tab.title', TerminalTitle, 'sidebarTerminal'],
      ['shell.overlay', TerminalDirectoryPicker, 'sidebarTerminal'],
      ['conversation.session.header.actions', AgentTerminalOpener, 'sidebarTerminal'],
    ])
    const sessionId = 'session' as SessionId
    const launcher = h.entries[0]!.inject(sessionId) as TerminalGuideInjected
    const signal = new AbortController().signal
    await launcher.loadShells(signal)
    expect(h.terminals.launchShells).toHaveBeenCalledWith(sessionId, signal)
    launcher.selectShell('/bin/bash')
    expect(h.terminals.selectShell).toHaveBeenCalledWith('/bin/bash')
    const face = h.entries[1]!.inject(sessionId) as TerminalInjected
    // The body reads the application theme through the global `useTheme` standard prop, not an injected source.
    expect(face).not.toHaveProperty('hooks')
    expect(face.view('tab')).toBe(h.model)
    expect(h.terminals.view).toHaveBeenLastCalledWith(sessionId, 'tab', 'sidebar://terminal/content', undefined, undefined, undefined)
    const terminalId = 'retained' as WebTerminalId
    h.setParams({ terminalId })
    h.setParams({ shellPath: '/bin/bash', cwd: '/projects/sub2api' })
    face.view('tab')
    expect(h.terminals.view).toHaveBeenLastCalledWith(sessionId, 'tab', 'sidebar://terminal/content', undefined, '/bin/bash', '/projects/sub2api')
    h.setParams({ terminalId })
    expect(face.keyedHooks.terminal('tab')).toBe(h.model.state)
    expect(h.terminals.view).toHaveBeenLastCalledWith(sessionId, 'tab', 'sidebar://terminal/content', terminalId, undefined, undefined)
    expect(h.occurrence).toHaveBeenLastCalledWith(sessionId, { id: 'tab' })
    if (h.closeHandler === undefined) throw new Error('Terminal close handler was not registered')
    h.closeHandler(sessionId, { id: 'tab', contentId: 'sidebar://terminal/content' } as Parameters<SidebarRightCloseHandler>[1])
    expect(h.terminals.close).toHaveBeenLastCalledWith(sessionId, 'tab', 'sidebar://terminal/content', terminalId)
    h.setParams(undefined)
    h.closeHandler(sessionId, { id: 'new-tab', contentId: 'sidebar://terminal/new' } as Parameters<SidebarRightCloseHandler>[1])
    expect(h.terminals.close).toHaveBeenLastCalledWith(sessionId, 'new-tab', 'sidebar://terminal/new', undefined)
    expect(h.terminals.recover).not.toHaveBeenCalled()
    expect(h.terminals.retryClose).not.toHaveBeenCalled()
    expect(h.openTabIn).not.toHaveBeenCalled()
  } finally {
    await h.dispose()
  }
  expect(h.closeHandler).toBeUndefined()
  expect(h.tabs.get('terminal')).toBeUndefined()
  expect(h.entries).toEqual([])
  expect(h.dictionaries.size).toBe(0)
})

it('opens a terminal for the command target and refuses without a selected Session', async () => {
  const h = await mountPlugin()
  try {
    const command = h.commands[0]!
    expect(command.label()).toBe('new')
    const input = { region: 'page', modal: null, target: null } as const
    expect(command.resolve(input)).toEqual({ status: 'blocked', reason: 'shortcut.noSession' })
    const target = { sessionId: 'terminal-session' }
    h.commandTarget.mockReturnValue(target)
    const result = command.resolve(input)
    if (result.status !== 'handled') throw new Error('Expected terminal command to be available')
    result.run()
    expect(h.openTabFromTarget).toHaveBeenCalledWith('terminal', target)
  } finally { await h.dispose() }
  expect(h.commands).toEqual([])
})

it('loads the terminal body implementation when its registered wrapper mounts', async () => {
  render(createElement(LazyTerminalBody, {} as never))
  await waitFor(() => { expect(renderedTerminal).toHaveBeenCalledOnce() })
})

it('retains terminal metadata from dormant layouts and releases its inventory subscription on unload', async () => {
  const h = await mountPlugin()
  const terminal = { sessionId: 'inactive' as SessionId, tabId: 't', kind: 'terminal', contentId: 'terminal' } as SidebarRightOpenTab
  h.openTabs.set([terminal, { ...terminal, kind: 'documentPreview', contentId: 'file' }])
  await expect.poll(() => h.terminals.retainTabs).toHaveBeenLastCalledWith([terminal])
  await h.dispose()
  expect(h.terminals.retainTabs).toHaveBeenLastCalledWith([])
  const calls = h.terminals.retainTabs.mock.calls.length
  h.openTabs.set([terminal])
  await Promise.resolve()
  expect(h.terminals.retainTabs).toHaveBeenCalledTimes(calls)
})

it('opens each running agent terminal once, binds its new tab and skips other terminals', async () => {
  const h = await mountPlugin()
  try {
    const sessionId = 'session' as SessionId
    const entry = h.entries.find(item => item.name === 'conversation.session.header.actions')!
    expect(entry.id).toBe('agent-terminals')
    const opener = entry.inject(sessionId) as AgentTerminalOpenerInjected
    expect(entry.inject(sessionId)).toBe(opener)
    const release = opener.watchAgentTerminals()
    expect(release).toBe(h.releaseRoster)
    const listener = h.rosterListeners.get(sessionId)!
    const base: WebTerminalInfo = {
      id: 'user' as WebTerminalId, title: 'zsh', shell: { path: '/bin/zsh', name: 'zsh', args: ['-i'] }, cwd: '/workspace',
      cols: 80, rows: 24, state: 'running', exitCode: null, origin: 'user', control: 'user',
    }
    const agent: WebTerminalInfo = { ...base, id: 'agent' as WebTerminalId, origin: 'agent', control: 'agent', sandboxMode: 'workspace-write' }
    const exited: WebTerminalInfo = { ...agent, id: 'exited' as WebTerminalId, state: 'exited', exitCode: 0 }
    h.represented.set(sessionId, new Set(['shown' as WebTerminalId]))
    listener([base, exited, { ...agent, id: 'shown' as WebTerminalId }, agent])
    expect(h.openTabIn).toHaveBeenCalledExactlyOnceWith(sessionId, 'terminal', { params: { terminalId: 'agent' } })
    expect(h.terminals.bind).toHaveBeenCalledExactlyOnceWith(sessionId, 'sidebar://terminal/1', 'agent')
    listener([agent])
    expect(h.openTabIn).toHaveBeenCalledOnce()
    h.setAdopted(false)
    const pending: WebTerminalInfo = { ...agent, id: 'pending' as WebTerminalId }
    listener([pending])
    expect(h.openTabIn).toHaveBeenCalledTimes(2)
    expect(h.terminals.bind).toHaveBeenCalledOnce()
    const props = { watchAgentTerminals: opener.watchAgentTerminals } as Parameters<typeof AgentTerminalOpener>[0]
    const view = render(createElement(AgentTerminalOpener, props))
    expect(view.container.innerHTML).toBe('')
    view.unmount()
    await waitFor(() => { expect(h.releaseRoster).toHaveBeenCalledOnce() })
  } finally {
    await h.dispose()
  }
})

it('closes the tabs of a terminal that leaves the roster in Agent control and keeps taken-over and user tabs', async () => {
  const h = await mountPlugin()
  try {
    const sessionId = 'session' as SessionId
    const entry = h.entries.find(item => item.name === 'conversation.session.header.actions')!
    ;(entry.inject(sessionId) as AgentTerminalOpenerInjected).watchAgentTerminals()
    const listener = h.rosterListeners.get(sessionId)!
    const agent: WebTerminalInfo = {
      id: 'agent' as WebTerminalId, title: 'dev server', shell: { path: '/bin/zsh', name: 'zsh', args: ['-i'] }, cwd: '/workspace',
      cols: 80, rows: 24, state: 'running', exitCode: null, origin: 'agent', control: 'agent', sandboxMode: 'workspace-write',
    }
    const takenOver: WebTerminalInfo = { ...agent, id: 'taken-over' as WebTerminalId }
    listener([agent, takenOver])
    expect(h.tabsOf(sessionId).map(tab => h.terminals.boundTerminal(sessionId, tab.contentId))).toEqual(['agent', 'taken-over'])
    h.tabsOf(sessionId).push({ id: 'guide', kind: 'guide', contentId: 'sidebar://guide' })
    listener([agent, { ...takenOver, control: 'user' }])
    expect(h.closeIn).not.toHaveBeenCalled()
    listener([])
    expect(h.closeIn).toHaveBeenCalledExactlyOnceWith(sessionId, 'tab-1')
    expect(h.tabsOf(sessionId).map(tab => tab.id)).toEqual(['tab-2', 'guide'])
    listener([])
    expect(h.closeIn).toHaveBeenCalledOnce()
  } finally {
    await h.dispose()
  }
})

it('opens a directory chooser for the shortcut in multi-directory workspaces and launches the selected folder', async () => {
  const h = await mountPlugin()
  try {
    const sessionId = 'multi-dir-session' as SessionId
    h.workspaces.set({
      items: [{
        workspaceId: 'ws-1' as WorkspaceId,
        path: '/projects/main',
        directories: ['/projects/main', '/projects/sub2api'],
        title: 'Main',
        sessionIds: [sessionId],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    })
    const command = h.commands[0]!
    const target = { sessionId }
    h.commandTarget.mockReturnValue(target)
    const result = command.resolve({ region: 'page', modal: null, target: null })
    if (result.status !== 'handled') throw new Error('Expected terminal command to be available')
    result.run()
    expect(h.openTabFromTarget).not.toHaveBeenCalled()
    const pickerEntry = h.entries.find(item => item.name === 'shell.overlay')!
    const injected = pickerEntry.inject(sessionId) as TerminalDirectoryPickerInjected
    expect(injected.hooks.request.getSnapshot()).toEqual({ directories: ['/projects/main', '/projects/sub2api'] })
    injected.choose('/projects/sub2api')
    expect(injected.hooks.request.getSnapshot()).toBeNull()
    expect(h.openTabFromTarget).toHaveBeenCalledExactlyOnceWith('terminal', target, { params: { cwd: '/projects/sub2api' } })
    result.run()
    injected.cancel()
    expect(injected.hooks.request.getSnapshot()).toBeNull()
    expect(h.openTabFromTarget).toHaveBeenCalledOnce()
  } finally {
    await h.dispose()
  }
})

it('syncs running workspace user terminals across sessions and mirrors closure without duplicate Host closes', async () => {
  const h = await mountPlugin()
  try {
    const sessionA = 'session-a' as SessionId
    const sessionB = 'session-b' as SessionId
    const entry = h.entries.find(item => item.name === 'conversation.session.header.actions')!
    ;(entry.inject(sessionA) as AgentTerminalOpenerInjected).watchAgentTerminals()
    ;(entry.inject(sessionB) as AgentTerminalOpenerInjected).watchAgentTerminals()
    const listenerA = h.rosterListeners.get(sessionA)!
    const listenerB = h.rosterListeners.get(sessionB)!
    const shared: WebTerminalInfo = {
      id: 'ws-term' as WebTerminalId, title: 'bash · sub2api',
      shell: { path: '/bin/bash', name: 'bash', args: ['-i'] }, cwd: '/projects/sub2api',
      cols: 80, rows: 24, state: 'running', exitCode: null, origin: 'user', control: 'user',
      workspaceId: 'ws-1' as WorkspaceId,
    }
    listenerA([shared])
    listenerB([shared])
    expect(h.openTabIn).toHaveBeenCalledWith(sessionA, 'terminal', { params: { terminalId: shared.id } })
    expect(h.openTabIn).toHaveBeenCalledWith(sessionB, 'terminal', { params: { terminalId: shared.id } })
    const tabA = h.tabsOf(sessionA)[0]!
    const tabB = h.tabsOf(sessionB)[0]!
    h.openTabs.set([
      { sessionId: sessionA, tabId: tabA.id as never, kind: 'terminal', contentId: tabA.contentId },
      { sessionId: sessionB, tabId: tabB.id as never, kind: 'terminal', contentId: tabB.contentId },
    ])

    // Foreground switch activates the returning session.
    h.mounted.set(sessionA)
    expect(h.terminals.activateSession).toHaveBeenCalledWith(sessionA)

    // Closing the terminal in Session B closes Host once and detaches the mirrored tab in Session A.
    h.closeHandler!(sessionB, tabB as Parameters<SidebarRightCloseHandler>[1])
    expect(h.terminals.close).toHaveBeenCalledExactlyOnceWith(sessionB, tabB.id, tabB.contentId, undefined)
    expect(h.closeIn).toHaveBeenCalledExactlyOnceWith(sessionA, tabA.id)
    expect(h.terminals.detachTab).toHaveBeenCalledExactlyOnceWith(sessionA, tabA.id, tabA.contentId)
  } finally {
    await h.dispose()
  }
})
