// @vitest-environment jsdom
/** AI browser plugin settings card and staged controller tests. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { SettingsFormPathOp, SettingsFormScope, SettingsFormScopeSnapshot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ObscuraLiveSettings } from '../src/settings.ts'
import { ObscuraSettings, type ObscuraSettingsProps } from '../src/client/ObscuraSettings.tsx'
import { ObscuraSettingsController } from '../src/client/settings-controller.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

const t = ((key: keyof typeof zh) => zh[key]) as ObscuraSettingsProps['t']

function makeScope(
  initial: Partial<ObscuraLiveSettings> = {},
  overrides: Partial<SettingsFormScopeSnapshot<ObscuraLiveSettings>> = {},
) {
  const value: ObscuraLiveSettings = {
    proxyMode: 'system',
    proxy: '',
    allowPrivateNetwork: false,
    stealth: false,
    ...initial,
  }
  const store = createSnapshotStore<SettingsFormScopeSnapshot<ObscuraLiveSettings>>({
    status: 'ready',
    value,
    base: { proxyMode: 'system', proxy: '', allowPrivateNetwork: false, stealth: false },
    user: {},
    writable: true,
    revision: 1,
    ...overrides,
  })
  const mutations: Array<{ ops: readonly SettingsFormPathOp[]; revision: number | undefined }> = []
  const scope: SettingsFormScope<ObscuraLiveSettings> = {
    getSnapshot: () => store.getSnapshot(),
    subscribe: listener => store.subscribe(listener),
    mutate: vi.fn(async (ops, revision) => {
      mutations.push({ ops, revision })
      return true
    }),
  }
  return { scope, store, mutations }
}

function renderCard(controller: ObscuraSettingsController) {
  const face = controller.inject()
  const useObscuraSettings = bindSnapshotSelector(face.hooks.obscuraSettings)
  const props = {
    view: 'page' as const,
    t,
    useObscuraSettings,
    setProxyMode: face.setProxyMode,
    editProxy: face.editProxy,
    resetProxy: face.resetProxy,
    setAllowPrivateNetwork: face.setAllowPrivateNetwork,
    setStealth: face.setStealth,
    save: face.save,
    discard: face.discard,
  } as ObscuraSettingsProps
  return render(<ObscuraSettings {...props} />)
}

describe('ObscuraSettings card and controller', () => {
  it('renders system proxy mode by default and hides the custom proxy URL input', () => {
    const { scope } = makeScope()
    const controller = new ObscuraSettingsController(scope)
    try {
      renderCard(controller)
      expect(screen.getByRole('tab', { name: zh.proxyModeSystem }).getAttribute('aria-selected')).toBe('true')
      expect(screen.queryByLabelText(zh.proxyUrl)).toBeNull()
      expect((screen.getByRole('button', { name: zh.save }) as HTMLButtonElement).disabled).toBe(true)
    } finally {
      controller.dispose()
    }
  })

  it('requires a valid proxy URL in custom mode and saves staged proxy and toggle edits together', async () => {
    const { scope, mutations } = makeScope()
    const controller = new ObscuraSettingsController(scope)
    try {
      renderCard(controller)
      fireEvent.click(screen.getByRole('tab', { name: zh.proxyModeCustom }))
      const saveButton = screen.getByRole('button', { name: zh.save }) as HTMLButtonElement
      expect(saveButton.disabled).toBe(true)
      expect(screen.getByText(zh.invalidProxyUrl)).toBeTruthy()

      const input = screen.getByLabelText(zh.proxyUrl)
      fireEvent.change(input, { target: { value: 'not-a-proxy' } })
      expect(saveButton.disabled).toBe(true)

      fireEvent.change(input, { target: { value: 'socks5://127.0.0.1:7891' } })
      expect(saveButton.disabled).toBe(false)

      fireEvent.click(screen.getByRole('switch', { name: zh.allowPrivateNetwork }))
      fireEvent.click(screen.getByRole('switch', { name: zh.stealth }))

      await act(async () => {
        fireEvent.click(saveButton)
      })
      expect(mutations).toHaveLength(1)
      expect(mutations[0]!.revision).toBe(1)
      expect(mutations[0]!.ops).toEqual([
        { op: 'set', path: ['proxyMode'], value: 'custom' },
        { op: 'set', path: ['proxy'], value: 'socks5://127.0.0.1:7891' },
        { op: 'set', path: ['allowPrivateNetwork'], value: true },
        { op: 'set', path: ['stealth'], value: true },
      ])
    } finally {
      controller.dispose()
    }
  })

  it('allows switching to direct mode without a proxy URL and persists the change', async () => {
    const { scope, mutations } = makeScope()
    const controller = new ObscuraSettingsController(scope)
    try {
      renderCard(controller)
      fireEvent.click(screen.getByRole('tab', { name: zh.proxyModeDirect }))
      expect(screen.queryByLabelText(zh.proxyUrl)).toBeNull()
      const saveButton = screen.getByRole('button', { name: zh.save }) as HTMLButtonElement
      expect(saveButton.disabled).toBe(false)
      await act(async () => {
        fireEvent.click(saveButton)
      })
      expect(mutations[0]!.ops).toEqual([{ op: 'set', path: ['proxyMode'], value: 'direct' }])
    } finally {
      controller.dispose()
    }
  })
})
