// @vitest-environment jsdom
/** Client proxy settings card and staged controller tests for WSS. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { SettingsFormPathOp, SettingsFormScope, SettingsFormScopeSnapshot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientProxySettings } from '../src/proxy.ts'
import { ClientProxyCard, type ClientProxyCardProps } from '../src/client/ClientProxyCard.tsx'
import { ClientProxyController } from '../src/client/proxy-controller.ts'
import { proxyZh } from '../src/client/proxy-locales.ts'

afterEach(cleanup)

const t = ((key: keyof typeof proxyZh, params?: Record<string, unknown>) =>
  proxyZh[key].replace(/\{(\w+)\}/gu, (match, name: string) =>
    params !== undefined && name in params ? String(params[name]) : match)) as ClientProxyCardProps['t']

function makeScope(initial: Partial<ClientProxySettings> = {}) {
  const value: ClientProxySettings = {
    proxyEnabled: false,
    proxyHost: '127.0.0.1',
    proxyPort: 7897,
    ...initial,
  }
  const store = createSnapshotStore<SettingsFormScopeSnapshot<ClientProxySettings>>({
    status: 'ready',
    value,
    base: { proxyEnabled: false, proxyHost: '127.0.0.1', proxyPort: 7897 },
    user: {},
    writable: true,
    revision: 3,
  })
  const mutations: Array<{ ops: readonly SettingsFormPathOp[]; revision: number | undefined }> = []
  const scope: SettingsFormScope<ClientProxySettings> = {
    getSnapshot: () => store.getSnapshot(),
    subscribe: listener => store.subscribe(listener),
    mutate: vi.fn(async (ops, revision) => {
      mutations.push({ ops, revision })
      return true
    }),
  }
  return { scope, store, mutations }
}

function renderCard(controller: ClientProxyController) {
  const face = controller.inject()
  const useClientProxy = bindSnapshotSelector(face.hooks.clientProxy)
  const props = {
    t,
    useClientProxy,
    setEnabled: face.setEnabled,
    editHost: face.editHost,
    editPort: face.editPort,
    save: face.save,
    discard: face.discard,
  } as ClientProxyCardProps
  return render(<ClientProxyCard {...props} />)
}

describe('ClientProxyCard', () => {
  it('defaults to disabled, pre-fills 127.0.0.1:7897 when enabled, and saves cleanly', async () => {
    const { scope, mutations } = makeScope()
    const controller = new ClientProxyController(scope)
    try {
      renderCard(controller)
      const toggle = screen.getByRole('switch', { name: proxyZh.title })
      expect(toggle.getAttribute('aria-checked')).toBe('false')
      expect(screen.queryByLabelText(proxyZh.hostLabel)).toBeNull()

      fireEvent.click(toggle)
      expect((screen.getByLabelText(proxyZh.hostLabel) as HTMLInputElement).value).toBe('127.0.0.1')
      expect((screen.getByLabelText(proxyZh.portLabel) as HTMLInputElement).value).toBe('7897')
      expect(screen.getByText('生效地址：http://127.0.0.1:7897')).toBeTruthy()

      const saveButton = screen.getByRole('button', { name: proxyZh.save }) as HTMLButtonElement
      expect(saveButton.disabled).toBe(false)
      await act(async () => {
        fireEvent.click(saveButton)
      })
      expect(mutations).toHaveLength(1)
      expect(mutations[0]!.revision).toBe(3)
      expect(mutations[0]!.ops).toEqual([{ op: 'set', path: ['proxyEnabled'], value: true }])
    } finally {
      controller.dispose()
    }
  })

  it('validates custom IP and port and submits edited values', async () => {
    const { scope, mutations } = makeScope()
    const controller = new ClientProxyController(scope)
    try {
      renderCard(controller)
      fireEvent.click(screen.getByRole('switch', { name: proxyZh.title }))

      const hostInput = screen.getByLabelText(proxyZh.hostLabel)
      const portInput = screen.getByLabelText(proxyZh.portLabel)
      const saveButton = screen.getByRole('button', { name: proxyZh.save }) as HTMLButtonElement

      fireEvent.change(hostInput, { target: { value: 'http://127.0.0.1' } })
      expect(saveButton.disabled).toBe(true)
      expect(screen.getByText(proxyZh.invalidHost)).toBeTruthy()

      fireEvent.change(hostInput, { target: { value: '192.168.1.5' } })
      fireEvent.change(portInput, { target: { value: '70000' } })
      expect(saveButton.disabled).toBe(true)
      expect(screen.getByText(proxyZh.invalidPort)).toBeTruthy()

      fireEvent.change(portInput, { target: { value: '7890' } })
      expect(saveButton.disabled).toBe(false)
      expect(screen.getByText('生效地址：http://192.168.1.5:7890')).toBeTruthy()

      await act(async () => {
        fireEvent.click(saveButton)
      })
      expect(mutations[0]!.ops).toEqual([
        { op: 'set', path: ['proxyEnabled'], value: true },
        { op: 'set', path: ['proxyHost'], value: '192.168.1.5' },
        { op: 'set', path: ['proxyPort'], value: 7890 },
      ])
    } finally {
      controller.dispose()
    }
  })
})
