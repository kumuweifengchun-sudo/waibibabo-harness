/** Shell and workspace-directory launch menus owned by the terminal provider's guide entry. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  PluginArtworkTerminal, ShortcutKeys, Button, IconChevronDownOutlineRegular, IconFolderCloseRegular, Menu,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { TerminalLaunchShells } from '@deepseek-ai/dsh-api-terminal-controller/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { directoryOptionLabel, workspaceDirectoriesFor } from './directories.ts'
import type {} from './locales.ts'
import css from './TerminalGuide.module.css'

/** Provider-owned discovery and browser preference writes. */
export interface TerminalGuideInjected {
  readonly hooks: { readonly shortcuts: HostObservable<readonly ShortcutCatalogEntry[]> }
  /** @param signal - open menu lifetime. @returns current Host choices and browser preference. */
  readonly loadShells: (signal: AbortSignal) => Promise<TerminalLaunchShells>
  /** @param path - Host-discovered shell selected for the next terminal. */
  readonly selectShell: (path: string) => void
}

/** Session guide owner props, framework hooks and terminal actions. */
export type TerminalGuideProps = PropsRuntime<'sidebar.right.tab.guide.entry'> & PropsLocale<'sidebarTerminal'> & InjectFace<TerminalGuideInjected>

type MenuState = { phase: 'loading' } | { phase: 'ready'; choices: TerminalLaunchShells } | { phase: 'failed'; message: string }

/**
 * Open the remembered shell from the card or choose another shell or workspace folder from its menus.
 * The card displays its effective shortcut; the shell menu sits beside the title.
 * @param props - guide copy, enclosing tab actions and cancellable discovery.
 * @returns separate launch and menu buttons within one guide card.
 */
export function TerminalGuide({
  sessionId, title, description, kind, useTabInfo, useWorkspaces, loadShells, selectShell, t, useShortcuts,
}: TerminalGuideProps): ReactNode {
  const shortcut = useShortcuts(entries => entries.find(entry => entry.id === 'terminal.new'))
  const directories = useWorkspaces(snapshot => workspaceDirectoriesFor(snapshot.items, sessionId))
  const multipleDirectories = directories.length > 1
  const { tab } = useTabInfo()
  const entryRef = useRef<HTMLDivElement>(null)
  const [directoryOpen, setDirectoryOpen] = useState(false)
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<MenuState>({ phase: 'loading' })
  useEffect(() => {
    if (!open) return
    const lifetime = new AbortController()
    void loadShells(lifetime.signal).then((choices) => {
      if (!lifetime.signal.aborted) setState({ phase: 'ready', choices })
    }, (error: unknown) => {
      if (!lifetime.signal.aborted) setState({ phase: 'failed', message: error instanceof Error ? error.message : String(error) })
    })
    return () => { lifetime.abort() }
  }, [open, attempt, loadShells])
  const directoryEntries = (shellPath?: string): readonly MenuEntry[] => [
    { type: 'label', id: shellPath === undefined ? 'directory-label' : `directory-label:${shellPath}`, text: t('directory') },
    ...directories.map((path, index) => {
      const { name, detail } = directoryOptionLabel(path, directories)
      const meta = index === 0
        ? (detail === undefined ? t('directoryPrimary') : `${t('directoryPrimary')} · ${detail}`)
        : detail
      return {
        id: shellPath === undefined ? path : JSON.stringify([shellPath, path]),
        icon: <IconFolderCloseRegular />,
        label: <span className={css.directoryRow} title={path}>
          <span className={css.directoryName}>{name}</span>
          {meta !== undefined && <span className={css.directoryMeta}>{meta}</span>}
        </span>,
      }
    }),
  ]
  const items: readonly MenuEntry[] = state.phase === 'ready'
    ? state.choices.shells.map(shell => ({
      id: shell.path,
      label: shell.name,
      ...multipleDirectories ? { submenu: directoryEntries(shell.path) } : {},
    }))
    : state.phase === 'loading'
      ? [{ id: 'loading', label: t('shellLoading'), disabled: true }]
      : [{ id: 'error', label: t('failed', { message: state.message }), disabled: true }, { id: 'retry', label: t('retry') }]
  return <div ref={entryRef} className={css.entry} data-sidebar-right-guide-entry={kind}>
    <Button
      variant="ghost"
      className={css.main}
      aria-label={description === undefined ? title : `${title} ${description}`}
      aria-keyshortcuts={shortcut?.aria}
      aria-haspopup={multipleDirectories ? 'menu' : undefined}
      aria-expanded={multipleDirectories ? directoryOpen : undefined}
      onClick={() => {
        if (multipleDirectories) {
          setOpen(false)
          setDirectoryOpen(value => !value)
        } else {
          tab.actions.openTab('terminal', { replaceTab: true })
        }
      }}
    />
    {multipleDirectories && (
      <Menu
        open={directoryOpen}
        portal
        autoFocus
        minWidthFromAnchor
        anchorRef={entryRef}
        anchor={null}
        items={directoryEntries()}
        onClose={() => { setDirectoryOpen(false) }}
        onSelect={(cwd) => {
          setDirectoryOpen(false)
          tab.actions.openTab('terminal', { replaceTab: true, params: { cwd } })
        }}
      />
    )}
    <span className={css.icon} aria-hidden="true"><PluginArtworkTerminal size={description === undefined ? 22 : 26} /></span>
    <span className={css.text}>
      <span className={css.titleRow}>
        <span className={css.title} aria-hidden="true">{title}</span>
        <Menu
          open={open} portal autoFocus align="end" className={css.menu}
          items={items.length === 0 ? [{ id: 'empty', label: t('shellEmpty'), disabled: true }] : items}
          selectedId={state.phase === 'ready' ? state.choices.selectedShell : undefined}
          onClose={() => { setOpen(false) }}
          onSelect={(selected) => {
            if (state.phase === 'failed') { setState({ phase: 'loading' }); setAttempt(value => value + 1); return }
            if (multipleDirectories) {
              const [shellPath, cwd] = JSON.parse(selected) as [string, string]
              selectShell(shellPath)
              setOpen(false)
              tab.actions.openTab('terminal', { replaceTab: true, params: { shellPath, cwd } })
              return
            }
            selectShell(selected)
            setOpen(false)
            tab.actions.openTab('terminal', { replaceTab: true, params: { shellPath: selected } })
          }}
          anchor={<Button variant="ghost" className={css.trigger} aria-label={t('shell')} aria-haspopup="menu" aria-expanded={open}
            onClick={() => { setDirectoryOpen(false); setState({ phase: 'loading' }); setOpen(value => !value) }}>
            <IconChevronDownOutlineRegular />
          </Button>}
        />
      </span>
      {description !== undefined && <span className={css.description} aria-hidden="true">{description}</span>}
    </span>
    {shortcut !== undefined && shortcut.keys.length > 0 && <ShortcutKeys keys={shortcut.keys} className={css.shortcut} />}
  </div>
}
