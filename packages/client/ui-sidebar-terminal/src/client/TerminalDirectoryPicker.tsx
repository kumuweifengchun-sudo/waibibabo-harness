/** Directory chooser modal opened by the new-terminal shortcut in multi-directory workspaces. */
import { useRef, type KeyboardEvent, type ReactNode } from 'react'
import { IconFolderCloseRegular, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { directoryBasename } from './directories.ts'
import type {} from './locales.ts'
import css from './TerminalDirectoryPicker.module.css'

/** Active directory-choice request for a pending shortcut launch. */
export interface TerminalDirectoryRequest {
  readonly directories: readonly string[]
}

/** Injected state and handlers for the directory chooser overlay. */
export interface TerminalDirectoryPickerInjected {
  readonly hooks: { readonly request: HostObservable<TerminalDirectoryRequest | null> }
  /** @param cwd - selected workspace directory. */
  readonly choose: (cwd: string) => void
  /** Dismiss without opening a terminal. */
  readonly cancel: () => void
}

/** Composed props for the overlay directory chooser. */
export type TerminalDirectoryPickerProps =
  PropsRuntime<'shell.overlay'> & PropsLocale<'sidebarTerminal'> & InjectFace<TerminalDirectoryPickerInjected>

/**
 * Let the user pick which workspace directory to open a terminal in when triggered via shortcut.
 * @param props - active directory choices, selection callbacks and localized copy.
 * @returns the modal chooser while a request is pending.
 */
export function TerminalDirectoryPicker({ useRequest, choose, cancel, t }: TerminalDirectoryPickerProps): ReactNode {
  const request = useRequest(value => value)
  const listRef = useRef<HTMLDivElement>(null)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const buttons = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    if (buttons.length === 0) return
    event.preventDefault()
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const step = event.key === 'ArrowDown' ? 1 : -1
    const next = current < 0 ? (step > 0 ? 0 : buttons.length - 1) : (current + step + buttons.length) % buttons.length
    buttons[next]?.focus()
  }
  return (
    <Modal open={request !== null} onClose={cancel} closeLabel={t('close')} title={t('directoryTitle')}>
      {request !== null && (
        <div ref={listRef} className={css.list} onKeyDown={onKeyDown}>
          {request.directories.map((path, index) => (
            <button
              key={path}
              type="button"
              className={css.row}
              data-modal-autofocus={index === 0 ? '' : undefined}
              onClick={() => { choose(path) }}
            >
              <span className={css.icon} aria-hidden="true"><IconFolderCloseRegular size={18} /></span>
              <span className={css.text}>
                <span className={css.name}>{directoryBasename(path)}</span>
                <span className={css.path}>{path}</span>
              </span>
              {index === 0 && <span className={css.primary}>{t('directoryPrimary')}</span>}
            </button>
          ))}
        </div>
      )}
    </Modal>
  )
}
