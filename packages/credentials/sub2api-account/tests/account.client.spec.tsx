// @vitest-environment jsdom
/** Account forms preserve secrets locally and require an explicit login action. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ComponentProps } from 'react'
import { AccountContent, AccountGate, initialCheckInState, type CheckInState, type ClientAccountState } from '../src/client/AccountSection.tsx'
import { zh } from '../src/client/locales.ts'
import { initialUsageState } from '../src/client/usage-state.ts'
import type { AccountView, Sub2apiGroupId, Sub2apiUserId } from '../src/types.ts'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const initial: AccountView = {
  productName: '歪比巴卜', platformOrigin: 'https://www.waibibabo.com', status: 'signed-out',
  authorizationUrl: null, profile: null, groups: [], selectedGroup: null, models: [], modelProtocols: [],
  modelLimitOverrides: {}, balanceStale: false, imageUploadLimits: { maxCount: 16, maxBytes: 20 * 1024 * 1024 },
  modelLimits: { contextWindow: 262144, maxInputTokens: 229376, maxOutputTokens: 32768 }, usage: null, error: null,
}

function account(view: Partial<AccountView> = {}, language = zh, gate = false, checkIn: Partial<CheckInState> = {}) {
  const store = createSnapshotStore<ClientAccountState>({ view: { ...initial, ...view },
    busy: false, failed: false, loginVisible: true, usageVisible: false })
  const checkInStore = createSnapshotStore<CheckInState>({ ...initialCheckInState(), ...checkIn })
  const actions = {
    registrationOptions: vi.fn(async () => ({ ok: true as const, data: { enabled: true, emailVerification: true, registrationCode: true,
      promo: false, affiliate: true, captcha: false, notice: '', agreements: [{ id: 'terms', title: '服务协议' }] } })),
    sendRegistrationCode: vi.fn(async (_id: string, _email: string, _code: string) => ({ ok: true as const, data: 60 })),
    registerAccount: vi.fn(async () => ({ ok: true as const, data: null })),
    signIn: vi.fn(), start: vi.fn(), verify: vi.fn(), cancel: vi.fn(), openBilling: vi.fn(),
    refresh: vi.fn(), signOut: vi.fn(), selectGroup: vi.fn(), setGroupVisibility: vi.fn(), setAccountOrigin: vi.fn(),
    showLogin: vi.fn(), showUsage: vi.fn(), loadUsage: vi.fn(), loadCheckIn: vi.fn(), claimCheckIn: vi.fn(),
    setProtocol: vi.fn(), setTransport: vi.fn(), setGroupLimitOverride: vi.fn(),
    setModelLimitOverride: vi.fn(), setModelLimits: vi.fn() }
  const props = { ...actions, useAccount: bindSnapshotSelector(store),
    useUsage: bindSnapshotSelector(createSnapshotStore(initialUsageState(new Date(2026, 10, 12)))),
    useCheckIn: bindSnapshotSelector(checkInStore),
    renderFactorySlot: vi.fn(), useFactorySlot: vi.fn(),
    renderSlot: () => <img src="/product-logo.png" alt="" />,
    t: (key: keyof typeof zh, params?: Record<string, string>) =>
      language[key].replace(/\{(\w+)\}/gu, (_match, name: string) => params?.[name] ?? name),
  } as ComponentProps<typeof AccountContent>
  render(gate
    ? <AccountGate {...props} renderFactorySlot={() => <AccountContent {...props} />} /> : <AccountContent {...props} />)
  return actions
}

describe('platform account UI', () => {
  it('uses one attempt for native signup and email verification', async () => {
    const actions = account({}, zh, true)
    fireEvent.click(screen.getByRole('button', { name: zh.registerAccount }))
    await screen.findByLabelText(zh.signupRegistrationCode)
    const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
    fill(zh.email, 'new@example.com')
    fill(zh.signupPassword, 'example-password')
    fill(zh.signupConfirm, 'example-password')
    fill(zh.signupRegistrationCode, 'REG')
    expect(screen.getByRole('button', { name: zh.signupSend })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: zh.signupSend }))
    await screen.findByText(zh.signupSent)
    fill(zh.signupEmailCode, '123456')
    fireEvent.click(screen.getByRole('button', { name: zh.signupSubmit }))
    await screen.findByText(zh.registrationReturned)
    const attempt = actions.sendRegistrationCode.mock.calls[0]
    expect(attempt).toEqual([expect.any(String), 'new@example.com', 'REG'])
    expect(actions.registerAccount).toHaveBeenCalledWith(expect.objectContaining({ id: attempt?.[0],
      email: 'new@example.com', registrationCode: 'REG', emailCode: '123456' }))
    expect(screen.getByLabelText(zh.email)).toHaveProperty('value', 'new@example.com')
  })

  it('offers automatic and manual account routing before sign-in', () => {
    const actions = account({ connection: { origins: [initial.platformOrigin, 'https://sub.example'], selected: null, active: initial.platformOrigin } })
    const select = screen.getByRole('combobox', { name: zh.accountLine })
    expect(select).toHaveProperty('value', '')
    fireEvent.change(select, { target: { value: 'https://sub.example' } })
    fireEvent.click(screen.getByRole('button', { name: zh.gatewayApply }))
    expect(actions.setAccountOrigin).toHaveBeenCalledWith('https://sub.example')
    fireEvent.change(select, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: zh.lineDetect }))
    expect(actions.setAccountOrigin).toHaveBeenLastCalledWith(null)
    expect(screen.getByLabelText(zh.email)).toBeTruthy()
  })

  it('shows route guidance on demand without dismissing sign-in or clearing its draft', async () => {
    const origin = initial.platformOrigin
    account({ connection: { origins: [origin], selected: origin, active: origin } }, zh, true)
    const email = screen.getByLabelText(zh.email)
    fireEvent.change(email, { target: { value: 'draft@example.com' } })
    const help = screen.getByRole('button', { name: '账号线路说明' })
    expect(screen.queryByText(zh.description)).toBeNull()
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.pointerOver(help)
    const tip = await screen.findByRole('tooltip')
    expect(tip.textContent).toContain(zh.accountLineHint)
    expect(tip.textContent).toContain(initial.platformOrigin)
    expect(help.getAttribute('aria-describedby')).toBe(tip.id)
    fireEvent.pointerOut(help)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(help)
    fireEvent.keyDown(help, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(email).toHaveProperty('value', 'draft@example.com')
  })

  it('keeps account actions available when only usage statistics are unavailable', () => {
    account({ status: 'signed-in', usageError: 'server', balanceStale: true, profile: { id: '7' as Sub2apiUserId,
      name: 'user@example.com', email: 'user@example.com', balance: 123.45 } })
    expect(screen.getByText(zh.usageSummaryUnavailable)).toBeTruthy()
    expect(screen.getByText(zh.balanceStale)).toBeTruthy()
    expect(screen.queryByText(zh.balanceAutoRefresh)).toBeNull()
    expect(screen.getByRole('button', { name: zh.refresh })).toHaveProperty('disabled', false)
    expect(screen.getByRole('button', { name: zh.signOut })).toHaveProperty('disabled', false)
  })

  it.each([['timeout', 'connectionTimeout'], ['server', 'serverUnavailable']] as const)('shows the specific %s login failure and permits retry', (error, key) => {
    account({ error })
    expect(screen.getByRole('alert').textContent).toBe(zh[key])
    expect(screen.getByRole('button', { name: zh.browserSignIn })).toHaveProperty('disabled', false)
  })

  it('keeps account actions without the duplicate usage button or model controls', () => {
    const actions = account({ status: 'signed-in', selectedGroup: '3' as Sub2apiGroupId, models: ['gpt-5.1'],
      modelProtocols: [{ model: 'gpt-5.1', choice: 'auto', effective: 'openai-responses', transport: 'sse' }] })
    expect(screen.queryByLabelText('gpt-5.1 · ' + zh.modelProtocol)).toBeNull()
    expect(screen.queryByLabelText(zh.group)).toBeNull()
    expect(screen.queryByRole('button', { name: zh.usageTitle })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: zh.billingBuy }))
    expect(actions.openBilling).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: zh.refresh }))
    expect(actions.refresh).toHaveBeenCalledOnce()
  })

  it('signs out only after confirmation and returns focus on cancel or Escape', () => {
    const actions = account({ status: 'signed-in' })
    const trigger = screen.getByRole('button', { name: zh.signOut })
    trigger.focus()
    fireEvent.click(trigger)
    let dialog = within(screen.getByRole('dialog', { name: zh.signOutTitle }))
    expect(document.activeElement).toBe(dialog.getByRole('button', { name: zh.cancel }))
    fireEvent.click(dialog.getByRole('button', { name: zh.cancel }))
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(actions.signOut).not.toHaveBeenCalled()
    fireEvent.click(trigger)
    dialog = within(screen.getByRole('dialog', { name: zh.signOutTitle }))
    fireEvent.click(dialog.getByRole('button', { name: zh.signOutConfirm }))
    expect(actions.signOut).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('shows the brand mark and avoids repeating an email used as the display name', () => {
    account({ status: 'signed-in', profile: { id: '7' as Sub2apiUserId,
      name: 'user@example.com', email: 'user@example.com', balance: 95957.2563 },
    usage: { todayRequests: 939, todayCost: 18.4766, totalRequests: 1000, totalCost: 3257.9524 } })
    expect(document.querySelector('img[src="/product-logo.png"]')).toBeTruthy()
    expect(screen.getAllByText('user@example.com')).toHaveLength(1)
    expect(screen.getByText(zh.balance).parentElement?.textContent).toBe(zh.balance + '95,957.26')
    expect(screen.getByText(zh.todayCost).parentElement?.textContent).toBe(zh.todayCost + '18.48')
    expect(screen.getByText(zh.totalCost).parentElement?.textContent).toBe(zh.totalCost + '3,257.95')
    expect(screen.getByRole('navigation', { name: zh.accountActions })).toBeTruthy()
  })
  it('abbreviates large todayRequests counts while keeping quota amounts exact', () => {
    account({
      status: 'signed-in',
      profile: { id: '7' as Sub2apiUserId, name: 'Example', email: 'user@example.com', balance: 95957.2563 },
      usage: { todayRequests: 3_000, todayCost: 18.4766, totalRequests: 10_000, totalCost: 3257.9524 },
    })
    const requests = screen.getByText(zh.todayRequests).nextElementSibling
    expect(requests?.textContent).toBe('3K')
    expect(requests?.getAttribute('title')).toBe('3,000')
    expect(screen.getByText(zh.balance).nextElementSibling?.textContent).toBe('95,957.26')
  })

  it('closes account sign-in after authentication even before model setup', () => {
    account({ status: 'signed-in' }, zh, true)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByLabelText(zh.password)).toBeNull()
    cleanup()
    account({ status: 'signed-in', models: ['relay-model'] }, zh, true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('submits credentials only on request and clears the password input', () => {
    const actions = account()
    expect(actions.signIn).not.toHaveBeenCalled()
    expect(actions.start).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(zh.email), { target: { value: 'user@example.com' } })
    fireEvent.change(screen.getByLabelText(zh.password), { target: { value: 'one-use-password' } })
    fireEvent.click(screen.getByRole('button', { name: zh.passwordSignIn }))
    expect(actions.signIn).toHaveBeenCalledWith('user@example.com', 'one-use-password')
    expect(screen.getByLabelText(zh.password)).toHaveProperty('value', '')
    expect(document.body.textContent).not.toContain('one-use-password')
  })

  it('shows the active authorization link and cancellation while password submission is disabled', () => {
    const authorizationUrl = initial.platformOrigin + '/oauth/desktop/authorize?state=opaque'
    const actions = account({ status: 'signing-in', authorizationUrl })
    expect(screen.getByRole('link', { name: zh.openBrowser })).toHaveProperty('href', authorizationUrl)
    expect(screen.getByRole('button', { name: zh.passwordSignIn })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: zh.cancel }))
    expect(actions.cancel).toHaveBeenCalledOnce()
  })

  it('localizes CAPTCHA recovery and does not display unavailable balances as zero', () => {
    const actions = account({ error: 'captcha' }, zh)
    expect(screen.getByRole('alert').textContent).toBe(zh.captcha)
    fireEvent.click(screen.getByRole('button', { name: zh.browserSignIn }))
    expect(actions.start).toHaveBeenCalledOnce()
    cleanup()
    account({ status: 'signed-in' })
    expect(screen.getByText(zh.balance).parentElement?.textContent).toBe(zh.balance + '—')
    expect(screen.queryByLabelText(zh.password)).toBeNull()
  })

  it('renders manual daily check-in, claims rewards, and opens history', () => {
    const actions = account(
      { status: 'signed-in', profile: { id: '7' as Sub2apiUserId, name: 'Example', email: 'user@example.com', balance: 10 } },
      zh,
      false,
      {
        data: {
          enabled: true, today: '2026-12-21', resetAt: '2026-12-22T00:00:00Z', timezone: 'Asia/Shanghai',
          checkedIn: false, reward: 0, claimed: false, autoBySpend: false, spendThreshold: 0, spent: 0, balance: 10,
          history: { records: [{ date: '2026-12-20', reward: 1.5, automatic: false }], totalReward: 1.5, longestStreak: 3 },
        },
      },
    )
    expect(actions.loadCheckIn).toHaveBeenCalledWith(false)
    fireEvent.click(screen.getByRole('button', { name: zh.checkInAction }))
    expect(actions.claimCheckIn).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: zh.checkInHistory }))
    expect(actions.loadCheckIn).toHaveBeenCalledWith(true)
    const dialog = within(screen.getByRole('dialog', { name: zh.checkInHistory }))
    expect(dialog.getByText('2026-12-20')).toBeTruthy()
    expect(dialog.getByText('+1.50')).toBeTruthy()
  })

  it('shows auto-by-spend progress without a manual claim button', () => {
    account(
      { status: 'signed-in', profile: { id: '7' as Sub2apiUserId, name: 'Example', email: 'user@example.com', balance: 10 } },
      zh,
      false,
      {
        data: {
          enabled: true, today: '2026-12-21', resetAt: '2026-12-22T00:00:00Z', timezone: 'Asia/Shanghai',
          checkedIn: false, reward: 0, claimed: false, autoBySpend: true, spendThreshold: 5, spent: 2.5, balance: 10,
        },
      },
    )
    expect(screen.queryByRole('button', { name: zh.checkInAction })).toBeNull()
    expect(screen.getByText(/5\.00.*2\.50/u)).toBeTruthy()
  })
})
