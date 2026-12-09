// @vitest-environment jsdom
/** Shortcut directory chooser renders workspace folders, supports keyboard navigation, and emits selection. */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { allowAllAccess, contextMenuHook, makeTranslate, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  TerminalDirectoryPicker, type TerminalDirectoryPickerProps, type TerminalDirectoryRequest,
} from '../src/client/TerminalDirectoryPicker.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => { cleanup() })

const unused = (): never => { throw new Error('unused') }
const standard: GlobalStandardProps = {
  usePanelInfo: unused, useSessions: unused, useSessionStatus: unused,
  useSessionRetainInfo: unused, useResource: unused, useWorkspaces: unused,
  ...allowAllAccess, useContextMenu: contextMenuHook(), ...responsiveHooks(), ...themeHooks(),
}

function mount(request: TerminalDirectoryRequest | null) {
  const choose = vi.fn()
  const cancel = vi.fn()
  const props: TerminalDirectoryPickerProps = {
    ...standard,
    useRequest: selector => selector(request),
    choose, cancel, t: makeTranslate(en),
  }
  const view = render(<TerminalDirectoryPicker {...props} />)
  return { view, choose, cancel }
}

it('renders nothing when closed and lets the user choose or cancel via click and arrow keys when open', () => {
  const closed = mount(null)
  expect(closed.view.queryByRole('dialog')).toBeNull()
  closed.view.unmount()

  const h = mount({ directories: ['D:\\Project\\deepseek-harness', 'D:\\Project\\sub2api'] })
  const dialog = h.view.getByRole('dialog')
  expect(dialog.textContent).toContain('deepseek-harness')
  expect(dialog.textContent).toContain('sub2api')
  expect(dialog.textContent).toContain(en.directoryPrimary)

  const first = h.view.getByRole('button', { name: /deepseek-harness/u })
  const second = h.view.getByRole('button', { name: /sub2api/u })
  first.focus()
  fireEvent.keyDown(first, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(second)
  fireEvent.keyDown(second, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(first)

  fireEvent.click(second)
  expect(h.choose).toHaveBeenCalledExactlyOnceWith('D:\\Project\\sub2api')

  fireEvent.click(h.view.getByRole('button', { name: en.close }))
  expect(h.cancel).toHaveBeenCalledOnce()
})
