// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createPlatformClient, type PlatformRemote } from '../src/client/platform-client.ts'
import { formatTokenCapacity, ModelSection } from '../src/client/ModelSection.tsx'
import { ImagePanel } from '../src/client/ImagePanel.tsx'
import { BillingSection } from '../src/client/BillingSection.tsx'
import { InvoiceSection } from '../src/client/InvoiceSection.tsx'
import { initialUsageState } from '../src/client/usage-state.ts'
import { initialCheckInState, type AccountInjected, type ClientAccountState } from '../src/client/AccountSection.tsx'
import type { PlatformProps } from '../src/client/PlatformCommon.tsx'
import type { AccountView, CheckoutView, GatewayId, ImageOutputId, InvoiceId, InvoiceRequest, PaymentChannelId, PaymentOrderId,
  RechargeBatchId, Sub2apiGroupId, Sub2apiUserId, SubscriptionPlanId } from '../src/types.ts'
import { zh } from '../src/client/locales.ts'

const releases: Array<() => void> = []
afterEach(() => { cleanup(); for (const release of releases.splice(0)) release(); vi.restoreAllMocks() })
const failure = () => Promise.resolve({ ok: true as const, value: { ok: false as const, error: 'network' as const } })
const gateways = { endpoints: [
  { id: 'https://platform.example' as GatewayId, origin: 'https://platform.example', name: '主站', description: '', insecure: false },
  { id: 'http://39.106.5.29' as GatewayId, origin: 'http://39.106.5.29', name: '专用线路', description: '', insecure: true },
], selected: 'https://platform.example' as GatewayId }
const invoice = { id: '11' as InvoiceId, kind: 'personal' as const, title: '样例发票', taxId: '', email: 'user@example.com',
  amountCents: 53000, paymentAmountCents: 50000, feeCents: 3000, version: 1, status: 'pending', emailStatus: 'unsent', createdAt: '', note: '', files: [] }

const testPlan = { id: '5' as SubscriptionPlanId, name: '测试订阅', description: '**套餐说明**', group: 'Standard', price: 10,
  currency: 'CNY', validity: 30, validityUnit: 'day', features: [] }

function fixture(plans: CheckoutView['plans'] = [], generatedImages?: PlatformProps['generatedImageDownloads']) {
  const view: AccountView = { productName: 'Waibibabo Harnesss', platformOrigin: 'https://platform.example', status: 'signed-in', authorizationUrl: null,
    profile: { id: '7' as Sub2apiUserId, email: 'user@example.com', name: 'Example', balance: 10 }, groups: [
      { id: '3' as Sub2apiGroupId, name: 'Standard', platform: 'openai', imageGeneration: true },
    ], selectedGroup: '3' as Sub2apiGroupId, models: ['gpt-5.1', 'gpt-image-2'],
    modelLimitOverrides: {}, balanceStale: false, imageUploadLimits: { maxCount: 16, maxBytes: 20 * 1024 * 1024 },
    modelLimits: { contextWindow: 262144, maxInputTokens: 229376, maxOutputTokens: 32768 }, modelProtocols: [
      { model: 'gpt-5.1', choice: 'auto', effective: 'openai-responses', transport: 'sse' },
    ], usage: null, error: null }
  const account = createSnapshotStore<ClientAccountState>({ view, busy: false, failed: false, loginVisible: false, usageVisible: false })
  const actions: AccountInjected = { hooks: { account, usage: createSnapshotStore(initialUsageState()),
    checkIn: createSnapshotStore(initialCheckInState()) },
    registrationOptions: vi.fn(), sendRegistrationCode: vi.fn(), registerAccount: vi.fn(),
    signIn: vi.fn(async () => {}), start: vi.fn(async () => {}), verify: vi.fn(async () => {}), cancel: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}), refresh: vi.fn(async () => {}), selectGroup: vi.fn(async () => {}),
    setGroupVisibility: vi.fn(async () => {}),
    setAccountOrigin: vi.fn(async () => {}),
    setProtocol: vi.fn(async () => {}), setTransport: vi.fn(async () => {}),
    setGroupLimitOverride: vi.fn(async () => {}),
    setModelLimitOverride: vi.fn(async () => {}), setModelLimits: vi.fn(async () => {}),
    setMediaFeatures: vi.fn(async () => {}),
    showLogin: vi.fn(), showUsage: vi.fn(), loadUsage: vi.fn(async () => {}),
    loadCheckIn: vi.fn(async () => {}), claimCheckIn: vi.fn(async () => {}) }
  const remote = {
    getGateways: vi.fn<PlatformRemote['getGateways']>(async () => ({ ok: true, value: { ok: true, data: gateways } })),
    setGateway: vi.fn<PlatformRemote['setGateway']>(async (id: GatewayId | null) => ({ ok: true, value: { ok: true, data: { ...gateways, selected: id } } })),
    generateImages: vi.fn<PlatformRemote['generateImages']>(failure),
    getImageModels: vi.fn<PlatformRemote['getImageModels']>(async () => ({ ok: true, value: { ok: true, data: ['gpt-image-2', 'flux-2'] } })),
    getCheckout: vi.fn<PlatformRemote['getCheckout']>(async () => ({ ok: true, value: { ok: true, data: { enabled: true, balanceDisabled: false,
      methods: [{ id: 'alipay', name: '支付宝', currency: 'CNY', minimum: 1, maximum: 5000, feeRate: 2, available: true }],
      plans, balanceMultiplier: 1, subscriptionExchangeRate: 0, bonusMode: 'bonus', bonusTiers: [], notice: '', help: '' } } })),
    getSubscriptions: vi.fn<PlatformRemote['getSubscriptions']>(async () => ({ ok: true, value: { ok: true, data: [] } })),
    getOrders: vi.fn<PlatformRemote['getOrders']>(async () => ({ ok: true, value: { ok: true, data: { items: [], total: 0, page: 1, pageSize: 20 } } })),
    createOrder: vi.fn<PlatformRemote['createOrder']>(failure), getOrder: vi.fn<PlatformRemote['getOrder']>(failure),
    verifyBusinessPayment: vi.fn<PlatformRemote['verifyBusinessPayment']>(failure),
    getBusinessQrImage: vi.fn<PlatformRemote['getBusinessQrImage']>(failure),
    cancelOrder: vi.fn<PlatformRemote['cancelOrder']>(failure),
    quoteRechargeBatch: vi.fn<PlatformRemote['quoteRechargeBatch']>(failure),
    getRechargeBatches: vi.fn<PlatformRemote['getRechargeBatches']>(failure),
    updateRechargeBatch: vi.fn<PlatformRemote['updateRechargeBatch']>(failure),
    getInvoices: vi.fn<PlatformRemote['getInvoices']>(async () => ({ ok: true, value: { ok: true, data: { items: [], total: 0 } } })),
    getInvoice: vi.fn<PlatformRemote['getInvoice']>(failure),
    quoteInvoice: vi.fn<PlatformRemote['quoteInvoice']>(async () => ({ ok: true, value: { ok: true, data: { paymentAmountCents: 50000, feeCents: 3000, amountCents: 53000 } } })),
    saveInvoice: vi.fn<PlatformRemote['saveInvoice']>(failure), getInvoiceFile: vi.fn<PlatformRemote['getInvoiceFile']>(failure),
  }
  const files = { save: vi.fn<import('@deepseek-ai/dsh-client-ui-file-actions/client').FileActions['save']>(async () => ({ status: 'requested' })),
    generatedImages }
  const platform = createPlatformClient(remote, actions, files)
  releases.push(platform.dispose)
  const props: PlatformProps = { ...platform.injected, useAccount: bindSnapshotSelector(account),
    usePlatform: bindSnapshotSelector(platform.injected.hooks.platform),
    t: (key, parameters) => {
      const copy = Object.hasOwn(zh, key) ? zh[key as keyof typeof zh] : key
      return copy.replace(/\{(\w+)\}/gu, (_match, name: string) => {
        const value = parameters?.[name]
        return typeof value === 'string' || typeof value === 'number' ? String(value) : name
      })
    } }
  return { account, actions, platform, remote, props, view, files }
}

it('reuses the confirmation key after a lost response and resumes the first split payment', async () => {
  const f = fixture()
  const channelId = '31' as PaymentChannelId
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: {
    enabled: true, balanceDisabled: false, desktopPaymentExtensions: true, plans: [], balanceMultiplier: 1,
    subscriptionExchangeRate: 0, bonusMode: 'bonus', bonusTiers: [], notice: '', help: '',
    methods: [{ id: 'alipay', channelId, name: '支付宝', currency: 'CNY', minimum: 1, maximum: 100,
      feeRate: 0, available: true, splitRecharge: true }],
  } } })
  const quote = { amountCents: 15_000, payCents: 15_000, creditCents: 15_000, bonusCents: 0, completionBonusCents: 0,
    channelId, channelName: '支付宝', parts: [{ payCents: 7_501 }, { payCents: 7_499 }] }
  const batch = { ...quote, id: '41' as RechargeBatchId, status: 'OPEN', expiresAt: '2099-01-01T00:00:00Z',
    creditedCents: 0, paidCents: 0, awardedBonusCents: 0, nextPart: 1, canContinue: true,
    codeUncertain: false, payment: null, payments: [] }
  f.remote.getRechargeBatches.mockResolvedValue({ ok: true, value: { ok: true, data: [] } })
  f.remote.quoteRechargeBatch.mockResolvedValue({ ok: true, value: { ok: true, data: { ...quote, token: 'quote-1' } } })
  f.remote.updateRechargeBatch.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, value: { ok: true, data: batch } })
  render(<BillingSection {...f.props} />)
  const amount = await screen.findByRole('spinbutton', { name: /充值金额/u })
  fireEvent.change(amount, { target: { value: '150' } })
  const preview = screen.getByRole('button', { name: zh.rechargePreview })
  await waitFor(() => { expect(preview).toHaveProperty('disabled', false) })
  fireEvent.click(preview)
  const confirm = await screen.findByRole('button', { name: zh.rechargeConfirm })
  expect(f.remote.createOrder).not.toHaveBeenCalled()
  fireEvent.click(confirm)
  await waitFor(() => { expect(screen.getByRole('dialog').textContent).toContain(zh.uncertain) })
  fireEvent.click(confirm)
  const pay = await screen.findByRole('button', { name: '支付第 1 笔' })
  expect(f.remote.updateRechargeBatch.mock.calls[0]?.[0]).toEqual(f.remote.updateRechargeBatch.mock.calls[1]?.[0])
  fireEvent.click(pay)
  await waitFor(() => { expect(f.remote.updateRechargeBatch).toHaveBeenLastCalledWith({ kind: 'continue', id: '41', part: 1 }) })
})

it('places platform protocol controls in Models and requires consent for an HTTP gateway', async () => {
  const f = fixture()
  render(<ModelSection {...f.props} />)
  const protocol = screen.getByLabelText('gpt-5.1 · ' + zh.modelProtocol)
  expect(protocol.textContent).toContain('自动（Responses）')
  fireEvent.change(protocol, { target: { value: 'anthropic-messages' } })
  expect(f.actions.setProtocol).toHaveBeenCalledWith('3', 'gpt-5.1', 'anthropic-messages')
  const gateway = await screen.findByRole('combobox', { name: zh.gateways })
  expect(gateway.parentElement).toBe(screen.getByRole('button', { name: zh.gatewayApply }).parentElement)
  expect(screen.queryByText(/^当前连接/u)).toBeNull()
  fireEvent.change(gateway, { target: { value: 'http://39.106.5.29' } })
  expect(screen.getByRole('button', { name: zh.gatewayApply })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByLabelText(zh.gatewayConsent))
  await expect(`${document.body.textContent}\n`).toMatchFileSnapshot('./expected/platform-models.txt')
  const visibility = screen.getByRole('switch', { name: `Standard · ${zh.groupVisibleInPicker}` })
  expect(visibility.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(visibility)
  expect(f.actions.setGroupVisibility).toHaveBeenCalledWith('3', false)
  fireEvent.click(screen.getByRole('button', { name: zh.gatewayApply }))
  await waitFor(() => { expect(f.remote.setGateway).toHaveBeenCalledWith('http://39.106.5.29', true) })
})

it('restores automatic model routing without changing the account connection', async () => {
  const f = fixture()
  render(<ModelSection {...f.props} />)
  const gateway = await screen.findByRole('combobox', { name: zh.gateways })
  fireEvent.change(gateway, { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: zh.lineDetect }))
  await waitFor(() => { expect(f.remote.setGateway).toHaveBeenCalledWith(null, false) })
  expect(f.actions.setAccountOrigin).not.toHaveBeenCalled()
  expect(f.account.getSnapshot().view?.platformOrigin).toBe('https://platform.example')
})

it('shows the detected route in the automatic option and restores the saved mode after a failed switch', async () => {
  const f = fixture()
  const automatic = { ...gateways, selected: null, active: gateways.selected }
  f.remote.getGateways.mockResolvedValue({ ok: true, value: { ok: true, data: automatic } })
  f.remote.setGateway.mockResolvedValue({ ok: true, value: { ok: false, error: 'gateway-unavailable' } })
  render(<ModelSection {...f.props} />)
  const select = await screen.findByRole('combobox', { name: zh.gateways })
  const active = within(select).getByRole('option', { name: '主站 · https://platform.example（自动）' })
  expect(active).toHaveProperty('selected', true)
  expect(select.parentElement).toBe(screen.getByRole('button', { name: zh.lineDetect }).parentElement)
  fireEvent.change(select, { target: { value: gateways.selected } })
  fireEvent.click(screen.getByRole('button', { name: zh.gatewayApply }))
  await screen.findByRole('alert')
  await waitFor(() => { expect(active).toHaveProperty('selected', true) })
  expect(f.remote.setGateway).toHaveBeenCalledExactlyOnceWith(gateways.selected, false)
})

it('explains both Responses transports, starts with SSE and saves the model choice', async () => {
  const f = fixture()
  render(<ModelSection {...f.props} />)
  await screen.findByRole('combobox', { name: zh.gateways })
  const transport = screen.getByRole('combobox', { name: 'gpt-5.1 · ' + zh.modelTransport })
  expect(transport).toHaveProperty('value', 'sse')
  expect(transport).toHaveProperty('disabled', false)
  expect(screen.queryByText(zh.transportSseHint)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '可用模型说明' }))
  const help = screen.getByRole('tooltip')
  expect(help.textContent).toContain(zh.transportSseHint)
  expect(help.textContent).toContain(zh.transportWebSocketHint)
  expect(transport.getAttribute('aria-description')).toContain(zh.transportWebSocketHint)
  fireEvent.change(transport, { target: { value: 'websocket' } })
  expect(f.actions.setTransport).toHaveBeenCalledWith('3', 'gpt-5.1', 'websocket')
  expect(f.actions.setProtocol).not.toHaveBeenCalled()
  await act(async () => { f.account.set({ ...f.account.getSnapshot(), busy: true }) })
  expect(transport).toHaveProperty('disabled', true)
  await act(async () => { f.account.set({ ...f.account.getSnapshot(), busy: false, view: { ...f.view,
    modelProtocols: [{ model: 'gpt-5.1', choice: 'auto', effective: 'openai-responses', transport: 'websocket' }] } }) })
  expect(transport).toHaveProperty('value', 'websocket')
  fireEvent.change(transport, { target: { value: 'sse' } })
  expect(f.actions.setTransport).toHaveBeenLastCalledWith('3', 'gpt-5.1', 'sse')
})

it('hides WebSocket choices for other protocols and retains the last selection on a save error', async () => {
  const f = fixture()
  render(<ModelSection {...f.props} />)
  await screen.findByRole('combobox', { name: zh.gateways })
  await act(async () => { f.account.set({ ...f.account.getSnapshot(), view: { ...f.view, error: 'storage' } }) })
  expect(screen.getByRole('alert').textContent).toBe(zh.storage)
  expect(screen.getByRole('combobox', { name: 'gpt-5.1 · ' + zh.modelTransport })).toHaveProperty('value', 'sse')
  await act(async () => { f.account.set({ ...f.account.getSnapshot(), view: { ...f.view,
    modelProtocols: [{ model: 'gpt-5.1', choice: 'openai-completions', effective: 'openai-completions', transport: null }] } }) })
  expect(screen.queryByRole('combobox', { name: 'gpt-5.1 · ' + zh.modelTransport })).toBeNull()
  expect(screen.queryByText(zh.transportWebSocketHint)).toBeNull()
})

it('submits images only on request and retains completed results across panel remount', async () => {
  const f = fixture()
  f.remote.generateImages.mockResolvedValue({ ok: true, value: { ok: true, data: { images: [{ id: 'image-1' as ImageOutputId,
    source: 'data:image/png;base64,iVBORw0KGgo=', revisedPrompt: null }] } } })
  const first = render(<ImagePanel {...f.props} />)
  fireEvent.click(screen.getByRole('button', { name: zh.imageEnterModel }))
  fireEvent.change(screen.getByLabelText(zh.imageManualModel), { target: { value: 'gpt-image-2' } })
  fireEvent.change(screen.getByLabelText(zh.imagePrompt), { target: { value: '蓝色方块' } })
  expect(f.remote.generateImages).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: zh.imageGenerate }))
  await screen.findByRole('img')
  expect(f.remote.generateImages.mock.calls[0]?.[0]).toMatchObject({ groupId: '3', prompt: '蓝色方块' })
  first.unmount()
  render(<ImagePanel {...f.props} />)
  expect(screen.getByRole('img')).toBeTruthy()
  expect(screen.getByLabelText(zh.imagePrompt)).toHaveProperty('value', '蓝色方块')
  fireEvent.click(screen.getByRole('button', { name: zh.imageDownload }))
  await waitFor(() => { expect(f.files.save).toHaveBeenCalledWith({ url: 'data:image/png;base64,iVBORw0KGgo=',
    name: 'waibibabo-image-1.png' }, 'download') })
})

function referenceFile(name = 'reference.png', type = 'image/png') {
  return new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], name, { type })
}

it('uploads, previews and removes references, retaining the draft across panel remounts', async () => {
  const f = fixture()
  const first = render(<ImagePanel {...f.props} />)
  await screen.findByRole('option', { name: 'gpt-image-2' })
  const picker = screen.getByLabelText(zh.imageUpload)
  fireEvent.change(picker, { target: { files: [referenceFile('first.png'), referenceFile('second.png', '')] } })
  await screen.findByRole('img', { name: 'second.png' })
  expect(screen.getByRole('img', { name: 'first.png' }).getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
  expect(f.remote.generateImages).not.toHaveBeenCalled()
  const region = screen.getByRole('region', { name: zh.imageReferences })
  await expect(`${region.textContent}\n`).toMatchFileSnapshot('./expected/platform-image-references.txt')
  fireEvent.click(screen.getByRole('button', { name: '移除参考图：first.png' }))
  expect(screen.queryByRole('img', { name: 'first.png' })).toBeNull()
  fireEvent.change(picker, { target: { files: [referenceFile('first.png')] } })
  await screen.findByRole('img', { name: 'first.png' })
  first.unmount()
  render(<ImagePanel {...f.props} />)
  expect(screen.getAllByRole('img')).toHaveLength(2)
  await screen.findByRole('option', { name: 'gpt-image-2' })
  fireEvent.change(screen.getByLabelText(zh.imageModel), { target: { value: 'gpt-image-2' } })
  fireEvent.change(screen.getByLabelText(zh.imagePrompt), { target: { value: 'Combine both pictures' } })
  fireEvent.click(screen.getByRole('button', { name: zh.imageGenerate }))
  await waitFor(() => { expect(f.remote.generateImages).toHaveBeenCalledTimes(1) })
  expect(f.remote.generateImages.mock.calls[0]?.[0]).toMatchObject({ references: [
    { name: 'second.png', mime: 'image/png', base64: 'iVBORw0KGgo=' },
    { name: 'first.png', mime: 'image/png', base64: 'iVBORw0KGgo=' },
  ] })
  await screen.findByText(zh.network)
  expect(screen.getAllByRole('img')).toHaveLength(2)
  await act(async () => { f.platform.reset() })
  expect(screen.queryAllByRole('img')).toHaveLength(0)
})

it('retains existing references when a batch is invalid or exceeds the shared count or byte limit', async () => {
  const f = fixture()
  f.account.set({ ...f.account.getSnapshot(), view: { ...f.view, imageUploadLimits: { maxCount: 3, maxBytes: 24 } } })
  await f.platform.injected.addImageReferences([referenceFile('kept.png')])
  render(<ImagePanel {...f.props} />)
  const picker = screen.getByLabelText(zh.imageUpload)
  for (const files of [
    [referenceFile(), new File(['<svg/>'], 'bad.svg', { type: 'image/svg+xml' })],
    [referenceFile(), referenceFile(), referenceFile()],
    [new File([new Uint8Array(17)], 'large.png', { type: 'image/png' })],
    [new File([], 'empty.png', { type: 'image/png' })],
    [referenceFile('mismatch.jpg', 'image/jpeg')],
  ]) {
    fireEvent.change(picker, { target: { files } })
    await screen.findByText(zh.imageReferenceError)
    expect(screen.getAllByRole('img')).toHaveLength(1)
    expect(screen.getByRole('img', { name: 'kept.png' })).toBeTruthy()
  }
  fireEvent.change(picker, { target: { files: [referenceFile('added.png'), referenceFile('third.png')] } })
  await screen.findByRole('img', { name: 'added.png' })
  expect(screen.queryByText(zh.imageReferenceError)).toBeNull()
  expect(screen.getByRole('button', { name: zh.imageUpload })).toHaveProperty('disabled', true)
  expect(f.remote.generateImages).not.toHaveBeenCalled()
})

it('blocks generation while references are reading and aborts reads on account reset', async () => {
  const f = fixture()
  const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(() => {})
  const abort = vi.spyOn(FileReader.prototype, 'abort')
  f.platform.injected.updateImageDraft({ model: 'gpt-image-2', prompt: 'private reference' })
  const first = render(<ImagePanel {...f.props} />)
  let task: Promise<void> | undefined
  await act(async () => { task = f.platform.injected.addImageReferences([referenceFile()]) })
  expect(read).toHaveBeenCalledTimes(1)
  expect(screen.getByText(zh.imageReading)).toBeTruthy()
  expect(screen.getByRole('button', { name: zh.imageGenerate })).toHaveProperty('disabled', true)
  first.unmount()
  render(<ImagePanel {...f.props} />)
  expect(screen.getByText(zh.imageReading)).toBeTruthy()
  await f.platform.injected.generate({ groupId: '3' as Sub2apiGroupId, model: 'model', prompt: 'prompt', size: '', count: 1 })
  expect(f.remote.generateImages).not.toHaveBeenCalled()
  await act(async () => { f.platform.reset(); await task })
  expect(abort).toHaveBeenCalledTimes(1)
  expect(screen.queryByText(zh.imageReading)).toBeNull()
  expect(f.platform.injected.hooks.platform.getSnapshot().imageDraft.references).toEqual([])
  expect(f.platform.injected.hooks.platform.getSnapshot().errors.imageUploads).toBeNull()
})

it('opens and resumes a subscription checkout in its own dialog without changing the billing page', async () => {
  const f = fixture([testPlan])
  const open = vi.spyOn(window, 'open').mockImplementation(() => null)
  const expiresAt = new Date(2099, 0, 1, 9).toISOString()
  f.remote.createOrder.mockResolvedValue({ ok: true, value: { ok: true, data: { id: '19' as PaymentOrderId, amount: 10, payAmount: 10.2,
    currency: 'CNY', expiresAt, paymentUrl: 'https://pay.example/19', qrCode: 'data:image/png;base64,aGVsbG8=' } } })
  const { container } = render(<BillingSection {...f.props} />)
  const subscribe = await screen.findByRole('button', { name: zh.billingSubscribe })
  const resume = screen.getByRole('button', { name: zh.billingPayment })
  expect(resume).toHaveProperty('disabled', true)
  const before = container.textContent
  subscribe.focus()
  fireEvent.click(subscribe)
  const dialog = await screen.findByRole('dialog', { name: '订单详情 #19' })
  expect(container.contains(dialog)).toBe(false)
  expect(container.textContent).toBe(before)
  expect(dialog.contains(document.activeElement)).toBe(true)
  expect(within(dialog).getByRole('link', { name: zh.billingOpenPayment })).toHaveProperty('href', 'https://pay.example/19')
  expect(within(dialog).getByRole('img', { name: zh.billingScan })).toBeTruthy()
  await expect(`${dialog.textContent}\n`).toMatchFileSnapshot('./expected/platform-payment-dialog.txt')
  expect(open).not.toHaveBeenCalled()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(subscribe)
  fireEvent.click(resume)
  const reopened = within(screen.getByRole('dialog', { name: '订单详情 #19' }))
  expect(reopened.getByRole('img', { name: zh.billingScan })).toBeTruthy()
  expect(f.remote.createOrder).toHaveBeenCalledTimes(1)
  expect(f.remote.cancelOrder).not.toHaveBeenCalled()
  expect(f.platform.injected.hooks.platform.getSnapshot().paymentState).toBeNull()
  f.remote.getOrder.mockResolvedValueOnce({ ok: true, value: { ok: true, data: { id: '19' as PaymentOrderId,
    number: 'ORDER-19', amount: 10, payAmount: 10.2, currency: 'CNY', expiresAt: '2099-01-01T09:00:00Z',
    status: 'COMPLETED', kind: 'balance', method: 'alipay', createdAt: '2026-11-12T08:00:00Z' } } })
  fireEvent.click(reopened.getByRole('button', { name: zh.billingCheckPayment }))
  await reopened.findByText(zh.statusCompleted)
  expect(screen.queryByRole('link', { name: zh.billingOpenPayment })).toBeNull()
  await waitFor(() => { expect(f.actions.refresh).toHaveBeenCalled() })
})

it.each([
  { status: 'CANCELLED', retryRead: false }, { status: 'COMPLETED', retryRead: false }, { status: 'CANCELLED', retryRead: true },
])('reads the current order after cancellation outside the history page ($status, retry=$retryRead)', async ({ status, retryRead }) => {
  const f = fixture()
  const id = '236' as PaymentOrderId
  const launch = { id, amount: 10, payAmount: 10, currency: 'CNY', expiresAt: '2099-01-01T09:00:00Z',
    paymentUrl: null, qrCode: 'data:image/png;base64,aGVsbG8=' }
  f.remote.createOrder.mockResolvedValue({ ok: true, value: { ok: true, data: launch } })
  f.remote.cancelOrder.mockResolvedValue({ ok: true, value: { ok: true, data: null } })
  const record = { ...launch, number: 'ORDER-236', status, kind: 'balance', method: 'alipay', createdAt: '2026-11-21T02:00:00Z' }
  f.remote.getOrder.mockResolvedValue({ ok: true, value: { ok: true, data: record } })
  if (retryRead) f.remote.getOrder.mockResolvedValueOnce({ ok: true, value: { ok: false, error: 'network' } })
  render(<BillingSection {...f.props} />)
  fireEvent.change(await screen.findByLabelText('充值金额（CNY）'), { target: { value: '10' } })
  fireEvent.click(screen.getByRole('button', { name: zh.billingCreateRecharge }))
  let panel = within(await screen.findByRole('dialog', { name: '订单详情 #236' }))
  expect(panel.getByRole('img', { name: zh.billingScan })).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name: zh.billingCancel }))
  if (retryRead) {
    await waitFor(() => { expect(panel.getByRole('button', { name: zh.billingCheck })).toHaveProperty('disabled', false) })
    expect(panel.getByRole('status').textContent).toBe(zh.billingAwaitingCheck)
    expect(panel.getByRole('alert').textContent).toBe(zh.network)
    expect(panel.queryByRole('img')).toBeNull()
    fireEvent.click(panel.getByRole('button', { name: zh.close }))
    f.remote.getOrders.mockResolvedValueOnce({ ok: true, value: { ok: true, data: {
      items: [{ ...record, status: 'PENDING' }], total: 1, page: 1, pageSize: 20,
    } } })
    fireEvent.click(screen.getByRole('button', { name: zh.billingRefresh }))
    const row = await screen.findByRole('row', { name: /ORDER-236/u })
    fireEvent.click(within(row).getByRole('button', { name: zh.usageDetails }))
    panel = within(screen.getByRole('dialog', { name: '订单详情 #236' }))
    expect(panel.getByRole('status').textContent).toBe(zh.billingAwaitingCheck)
    expect(panel.queryByRole('button', { name: zh.billingCancel })).toBeNull()
    expect(panel.queryByRole('img')).toBeNull()
    fireEvent.click(panel.getByRole('button', { name: zh.billingCheck }))
  }
  await panel.findByText(status === 'CANCELLED' ? zh.statusCancelled : zh.statusCompleted)
  expect(f.remote.cancelOrder).toHaveBeenCalledExactlyOnceWith(id)
  expect(f.remote.getOrder).toHaveBeenCalledTimes(retryRead ? 2 : 1)
  expect(f.remote.getOrder).toHaveBeenLastCalledWith(id, false)
  expect(panel.queryByRole('img')).toBeNull()
  expect(panel.queryByRole('button', { name: zh.billingCancel })).toBeNull()
})

it('creates a balance order without a subscription plan and checks the selected method limits', async () => {
  const f = fixture()
  render(<BillingSection {...f.props} />)
  await screen.findByText(zh.billingNoPlans)
  const input = screen.getByLabelText('充值金额（CNY）')
  const submit = screen.getByRole('button', { name: zh.billingCreateRecharge })
  expect(submit).toHaveProperty('disabled', true)
  fireEvent.change(input, { target: { value: '5001' } })
  expect(submit).toHaveProperty('disabled', true)
  expect(f.remote.createOrder).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: '18.50' } })
  fireEvent.click(submit)
  await waitFor(() => { expect(f.remote.createOrder).toHaveBeenCalledExactlyOnceWith({ amount: 18.5, method: 'alipay', kind: 'balance', planId: null }) })
  expect(screen.getByRole('link', { name: zh.billingWebRecharge })).toHaveProperty('href', 'https://platform.example/purchase')
})

it('keeps a history order open after cancellation removes its row and reserves the QR code for its own checkout', async () => {
  const f = fixture([testPlan])
  const expiresAt = '2099-01-01T09:00:00Z'
  const previous = { id: '17' as PaymentOrderId, number: 'ORDER-17', amount: 5, payAmount: 5, currency: 'CNY',
    expiresAt, createdAt: '2026-11-21T02:00:00Z', status: 'PENDING', kind: 'balance', method: 'alipay' }
  f.remote.getOrders.mockResolvedValueOnce({ ok: true, value: { ok: true, data: { items: [previous], total: 1, page: 1, pageSize: 20 } } })
  f.remote.createOrder.mockResolvedValue({ ok: true, value: { ok: true, data: { id: '19' as PaymentOrderId, amount: 10, payAmount: 10,
    currency: 'CNY', expiresAt, paymentUrl: 'https://pay.example/19', qrCode: 'data:image/png;base64,aGVsbG8=' } } })
  f.remote.cancelOrder.mockResolvedValue({ ok: true, value: { ok: true, data: null } })
  f.remote.getOrder.mockResolvedValue({ ok: true, value: { ok: true, data: { ...previous, status: 'CANCELLED' } } })
  render(<BillingSection {...f.props} />)
  fireEvent.click(await screen.findByRole('button', { name: zh.billingSubscribe }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: '订单详情 #19' })).getByRole('button', { name: zh.close }))
  const history = within(screen.getByRole('region', { name: zh.billingOrders }))
  expect(history.queryByRole('button', { name: zh.billingCancel })).toBeNull()
  fireEvent.click(history.getByRole('button', { name: zh.usageDetails }))
  const dialog = within(screen.getByRole('dialog', { name: '订单详情 #17' }))
  expect(dialog.getByText('ORDER-17')).toBeTruthy()
  expect(dialog.getByText('5.00 CNY')).toBeTruthy()
  expect(dialog.queryByRole('img')).toBeNull()
  expect(dialog.queryByRole('link')).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: zh.billingCancel }))
  await history.findByText(zh.billingEmpty)
  expect(dialog.getByRole('status').textContent).toBe(zh.statusCancelled)
  expect(f.remote.cancelOrder).toHaveBeenCalledExactlyOnceWith(previous.id)
  expect(f.remote.getOrder).toHaveBeenCalledExactlyOnceWith(previous.id, false)
  fireEvent.click(dialog.getByRole('button', { name: zh.close }))
  fireEvent.click(history.getByRole('button', { name: zh.billingPayment }))
  const recent = within(screen.getByRole('dialog', { name: '订单详情 #19' }))
  expect(recent.getByRole('status').textContent).toBe(zh.statusPending)
  expect(recent.getByRole('img', { name: zh.billingScan })).toBeTruthy()
})

it('leaves a dismissed dialog closed when a late status check settles, even if the history still reports pending', async () => {
  const f = fixture([testPlan])
  const record = { id: '19' as PaymentOrderId, number: 'ORDER-19', amount: 10, payAmount: 10, currency: 'CNY', status: 'PENDING',
    createdAt: '2026-11-21T02:00:00Z', expiresAt: '2099-01-01T09:00:00Z', kind: 'subscription', method: 'alipay' }
  f.remote.createOrder.mockResolvedValue({ ok: true, value: { ok: true, data: { ...record, paymentUrl: 'https://pay.example/19', qrCode: null } } })
  f.remote.getOrders.mockResolvedValue({ ok: true, value: { ok: true, data: { items: [record], total: 1, page: 1, pageSize: 20 } } })
  const checking = Promise.withResolvers<Awaited<ReturnType<PlatformRemote['getOrder']>>>()
  f.remote.getOrder.mockReturnValueOnce(checking.promise)
  render(<BillingSection {...f.props} />)
  fireEvent.click(await screen.findByRole('button', { name: zh.billingSubscribe }))
  const dialog = within(await screen.findByRole('dialog'))
  fireEvent.click(dialog.getByRole('button', { name: zh.billingCheckPayment }))
  fireEvent.click(dialog.getByRole('button', { name: zh.close }))
  await act(async () => {
    checking.resolve({ ok: true, value: { ok: true, data: { ...record, status: 'COMPLETED' } } })
    await checking.promise
  })
  await waitFor(() => { expect(f.remote.getOrders).toHaveBeenCalledTimes(2) })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.billingPayment }))
  const reopened = within(screen.getByRole('dialog'))
  expect(reopened.getByRole('status').textContent).toBe(zh.statusCompleted)
  expect(reopened.queryByRole('link', { name: zh.billingOpenPayment })).toBeNull()
  expect(reopened.queryByRole('button', { name: zh.billingCancel })).toBeNull()
})

it('withdraws the QR code and payment link at the deadline while leaving the status check available', async () => {
  const f = fixture([testPlan])
  const start = new Date('2026-11-21T04:00:00Z')
  f.remote.createOrder.mockResolvedValue({ ok: true, value: { ok: true, data: { id: '20' as PaymentOrderId, amount: 10, payAmount: 10,
    currency: 'CNY', expiresAt: new Date(start.getTime() + 1_000).toISOString(), paymentUrl: 'https://pay.example/20',
    qrCode: 'data:image/png;base64,aGVsbG8=' } } })
  const view = render(<BillingSection {...f.props} />)
  const subscribe = await screen.findByRole('button', { name: zh.billingSubscribe })
  vi.useFakeTimers()
  try {
    vi.setSystemTime(start)
    await act(async () => { fireEvent.click(subscribe) })
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByRole('img', { name: zh.billingScan })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(dialog.getByText(zh.billingPaymentExpired)).toBeTruthy()
    expect(dialog.queryByRole('img')).toBeNull()
    expect(dialog.queryByRole('link')).toBeNull()
    expect(dialog.getByRole('button', { name: zh.billingCheck })).toHaveProperty('disabled', false)
    expect(f.remote.getOrder).not.toHaveBeenCalled()
    expect(f.remote.cancelOrder).not.toHaveBeenCalled()
  } finally { view.unmount(); vi.useRealTimers() }
})

it('uses the only available subscription payment method without showing a selector', async () => {
  const f = fixture([testPlan])
  const initial = await f.remote.getCheckout()
  if (!initial.ok || !initial.value.ok) throw new Error('fixture checkout missing')
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: { ...initial.value.data,
    methods: [{ id: 'disabled', name: '停用渠道', currency: 'CNY', minimum: 0, maximum: 0, feeRate: 0, available: false },
      ...initial.value.data.methods] } } })
  render(<BillingSection {...f.props} />)
  const subscribe = await screen.findByRole('button', { name: zh.billingSubscribe })
  expect(screen.queryByRole('combobox', { name: zh.billingMethod })).toBeNull()
  fireEvent.click(subscribe)
  await waitFor(() => { expect(f.remote.createOrder).toHaveBeenCalledWith({ amount: 10, method: 'alipay', kind: 'subscription', planId: '5' }) })
})

it('checks a channel limit against the discounted payment plus fees and submits the original recharge amount', async () => {
  const f = fixture()
  const result = await f.remote.getCheckout()
  if (!result.ok || !result.value.ok) throw new Error('fixture checkout missing')
  const checkout = result.value.data
  const method = checkout.methods[0]!
  const id = '9' as PaymentChannelId
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: {
    ...checkout, methods: [method, { ...method, channelId: id, name: '支付宝二号', minimum: 0, maximum: 8, feeRate: 20 }],
    bonusMode: 'discount', bonusTiers: [{ minimum: 10, percent: 50 }],
  } } })
  render(<BillingSection {...f.props} />)
  fireEvent.change(await screen.findByLabelText(zh.billingMethod), { target: { value: 'alipay:9' } })
  const amount = screen.getByLabelText('充值金额（CNY）')
  const submit = screen.getByRole('button', { name: zh.billingCreateRecharge })
  fireEvent.change(amount, { target: { value: '15' } })
  expect(submit).toHaveProperty('disabled', true)
  fireEvent.change(amount, { target: { value: '12' } })
  fireEvent.click(submit)
  await waitFor(() => { expect(f.remote.createOrder).toHaveBeenCalledWith({
    kind: 'balance', amount: 12, method: 'alipay', channelId: id, planId: null,
  }) })
})

it('offers payment selection only when multiple channels can purchase a subscription', async () => {
  const f = fixture([testPlan])
  const initial = await f.remote.getCheckout()
  if (!initial.ok || !initial.value.ok) throw new Error('fixture checkout missing')
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: { ...initial.value.data,
    methods: [...initial.value.data.methods,
      { id: 'wxpay', name: '微信支付', currency: 'CNY', minimum: 1, maximum: 5000, feeRate: 0, available: true }] } } })
  render(<BillingSection {...f.props} />)
  fireEvent.change(await screen.findByRole('combobox', { name: zh.billingMethod }), { target: { value: 'wxpay' } })
  fireEvent.click(screen.getByRole('button', { name: zh.billingSubscribe }))
  await waitFor(() => { expect(f.remote.createOrder).toHaveBeenCalledWith({ amount: 10, method: 'wxpay', kind: 'subscription', planId: '5' }) })
  const multiple = await f.remote.getCheckout()
  if (!multiple.ok || !multiple.value.ok) throw new Error('fixture checkout missing')
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: {
    ...multiple.value.data, balanceDisabled: true, plans: [],
  } } })
  fireEvent.click(screen.getByRole('button', { name: zh.billingRefresh }))
  await screen.findByText(zh.billingNoPlans)
  expect(screen.queryByRole('form', { name: zh.billingRecharge })).toBeNull()
  expect(screen.queryByRole('combobox', { name: zh.billingMethod })).toBeNull()
})

it('explains unavailable subscription payment without showing an empty selector', async () => {
  const f = fixture([testPlan])
  const initial = await f.remote.getCheckout()
  if (!initial.ok || !initial.value.ok) throw new Error('fixture checkout missing')
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: { ...initial.value.data, methods: [] } } })
  render(<BillingSection {...f.props} />)
  await screen.findByText(zh.billingNoMethod)
  expect(screen.queryByRole('combobox', { name: zh.billingMethod })).toBeNull()
  expect(screen.getByRole('button', { name: zh.billingSubscribe })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: zh.billingCreateRecharge })).toHaveProperty('disabled', true)
})

it('previews payment guidance on hover and opens formatted plan details on activation', async () => {
  const f = fixture([testPlan])
  const response = await f.remote.getCheckout()
  if (!response.ok || !response.value.ok) throw new Error('fixture checkout missing')
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: { ...response.value.data,
    notice: '### 充值活动\n\n| 金额 | 赠送 |\n| --- | --- |\n| 100 | **额外赠送** |\n\n<script>bad()</script>', help: '[支付指南](https://platform.example/help)',
  } } })
  render(<BillingSection {...f.props} />)
  const paymentHelp = await screen.findByRole('button', { name: '支付说明' })
  expect(screen.queryByRole('heading', { name: '充值活动' })).toBeNull()
  expect(screen.queryByText('套餐说明')).toBeNull()
  fireEvent.pointerOver(paymentHelp)
  const preview = within(await screen.findByRole('tooltip'))
  expect(preview.getByRole('heading', { name: '充值活动' })).toBeTruthy()
  expect(preview.getByRole('cell', { name: '额外赠送' }).querySelector('strong')).toBeTruthy()
  fireEvent.click(paymentHelp)
  const payment = within(screen.getByRole('dialog', { name: '支付说明' }))
  expect(payment.getByRole('link', { name: '支付指南' })).toHaveProperty('href', 'https://platform.example/help')
  expect(payment.queryByText(/bad\(\)/u)).toBeNull()
  fireEvent.click(payment.getByRole('button', { name: zh.close }))
  fireEvent.click(screen.getByRole('button', { name: '测试订阅说明' }))
  const plan = within(screen.getByRole('dialog', { name: '测试订阅说明' }))
  expect(plan.getByText('套餐说明').tagName).toBe('STRONG')
  expect(document.querySelector('script')).toBeNull()
})

it('shows subscription creation progress and a channel failure beside its action', async () => {
  const f = fixture([testPlan])
  const pending = Promise.withResolvers<Awaited<ReturnType<PlatformRemote['createOrder']>>>()
  f.remote.createOrder.mockReturnValueOnce(pending.promise)
  render(<BillingSection {...f.props} />)
  fireEvent.click(await screen.findByRole('button', { name: zh.billingSubscribe }))
  expect(await screen.findByRole('button', { name: zh.billingCreating })).toHaveProperty('disabled', true)
  await act(async () => { pending.resolve({ ok: true, value: { ok: false, error: 'payment-gateway' } }); await pending.promise })
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', zh.paymentGatewayError)
  expect(screen.getByRole('button', { name: zh.billingSubscribe }).parentElement?.textContent).toContain(zh.paymentGatewayError)
})

it('saves preset model budgets and prevents an input/output allocation beyond its context', () => {
  const f = fixture()
  render(<ModelSection {...f.props} />)
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${zh.modelLimitsTitle}(?!说明)`, 'u') }))
  const fallbackForm = screen.getByRole('form', { name: zh.modelLimitsTitle })
  expect(within(fallbackForm).getByLabelText(zh.modelContextWindow)).toHaveProperty('value', '262144')
  fireEvent.click(within(fallbackForm).getByRole('button', { name: '1M' }))
  expect(within(fallbackForm).getByLabelText(zh.modelMaxInput)).toHaveProperty('value', '1015808')
  fireEvent.click(within(fallbackForm).getByRole('button', { name: zh.modelLimitsSave }))
  expect(f.actions.setModelLimits).toHaveBeenCalledWith({ contextWindow: 1048576, maxInputTokens: 1015808, maxOutputTokens: 32768 })
  fireEvent.click(within(fallbackForm).getByRole('button', { name: '475K' }))
  expect(within(fallbackForm).getByLabelText(zh.modelContextWindow)).toHaveProperty('value', '486400')
  fireEvent.change(within(fallbackForm).getByLabelText(zh.modelMaxInput), { target: { value: '486400' } })
  expect(within(fallbackForm).getByRole('button', { name: zh.modelLimitsSave })).toHaveProperty('disabled', true)
  expect(screen.getByRole('alert').textContent).toBe(zh.modelLimitsInvalid)
})

it('shows the platform subscription weeks and months and sends the chosen plan id', async () => {
  const f = fixture()
  const initial = await f.remote.getCheckout()
  if (!initial.ok || !initial.value.ok) throw new Error('fixture checkout missing')
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: { ...initial.value.data,
    plans: [
      { id: '5' as SubscriptionPlanId, name: '季度套餐', description: '', group: 'Standard', price: 30,
        currency: 'USD', validity: 3, validityUnit: 'months', features: [] },
      { id: '6' as SubscriptionPlanId, name: '双周套餐', description: '', group: 'Standard', price: 5,
        currency: 'USD', validity: 2, validityUnit: 'weeks', features: [] },
    ] } } })
  render(<BillingSection {...f.props} />)
  await screen.findByText('有效期：3 月')
  expect(screen.getByText('有效期：2 周')).toBeTruthy()
  await expect(`${document.body.textContent}\n`).toMatchFileSnapshot('./expected/platform-billing.txt')
  fireEvent.click(screen.getAllByRole('button', { name: zh.billingSubscribe })[0]!)
  await waitFor(() => { expect(f.remote.createOrder).toHaveBeenCalledWith({ amount: 30, method: 'alipay', kind: 'subscription', planId: '5' }) })
})

it('keeps the invoice retry key and evidence unchanged after an uncertain result and list refresh', async () => {
  const f = fixture()
  await f.platform.injected.openInvoice(null)
  f.platform.injected.updateInvoiceDraft({ title: invoice.title, paymentAmount: '500' }, '7' as Sub2apiUserId)
  await f.platform.injected.quoteInvoice()
  const original = f.platform.injected.hooks.platform.getSnapshot().invoiceDraft
  f.remote.saveInvoice.mockResolvedValueOnce({ ok: true, value: { ok: false, error: 'uncertain' } })
  await f.platform.injected.submitInvoice()
  await f.platform.injected.loadInvoices()
  f.platform.injected.updateInvoiceDraft({ title: '不能覆盖未确认申请' }, '7' as Sub2apiUserId)
  await f.platform.injected.openInvoice(null)
  expect(f.platform.injected.hooks.platform.getSnapshot().invoiceDraft).toEqual(original)
  expect(f.platform.injected.hooks.platform.getSnapshot().invoiceUncertain).toBe(true)
  f.remote.saveInvoice.mockResolvedValueOnce({ ok: true, value: { ok: true, data: invoice } })
  await f.platform.injected.submitInvoice()
  expect(f.remote.saveInvoice.mock.calls.map((call: Parameters<PlatformRemote['saveInvoice']>) => call[0].requestKey))
    .toEqual([original.requestKey, original.requestKey])
  expect(f.platform.injected.hooks.platform.getSnapshot().invoiceUncertain).toBe(false)
})

it('clears uncertain invoice edits when a list refresh observes a newer server version or retry returns 409 conflict', async () => {
  const f = fixture()
  f.remote.getInvoice.mockResolvedValue({ ok: true, value: { ok: true, data: invoice } })
  await f.platform.injected.openInvoice(invoice.id)
  f.remote.saveInvoice.mockResolvedValueOnce({ ok: true, value: { ok: false, error: 'uncertain' } })
  await f.platform.injected.submitInvoice()
  expect(f.platform.injected.hooks.platform.getSnapshot().invoiceUncertain).toBe(true)
  f.remote.getInvoices.mockResolvedValueOnce({ ok: true, value: { ok: true, data: { items: [{ ...invoice, version: 2 }], total: 1 } } })
  await f.platform.injected.loadInvoices()
  expect(f.platform.injected.hooks.platform.getSnapshot().invoiceUncertain).toBe(false)

  await f.platform.injected.openInvoice(invoice.id)
  f.remote.saveInvoice.mockResolvedValueOnce({ ok: true, value: { ok: false, error: 'uncertain' } })
  await f.platform.injected.submitInvoice()
  expect(f.platform.injected.hooks.platform.getSnapshot().invoiceUncertain).toBe(true)
  f.remote.saveInvoice.mockResolvedValueOnce({ ok: true, value: { ok: false, error: 'conflict' } })
  await f.platform.injected.submitInvoice()
  expect(f.platform.injected.hooks.platform.getSnapshot().invoiceUncertain).toBe(false)
})

it('shows the server invoice quote before submission', async () => {
  const f = fixture()
  render(<InvoiceSection {...f.props} />)
  await waitFor(() => { expect(screen.getByRole('button', { name: zh.invoiceApply })).toHaveProperty('disabled', false) })
  fireEvent.click(screen.getByRole('button', { name: zh.invoiceApply }))
  await screen.findByRole('dialog')
  expect(screen.queryByText(zh.invoiceFileHint)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '付款凭证说明' }))
  expect(screen.getByRole('tooltip').textContent).toContain(zh.invoiceFileHint)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()
  fireEvent.change(screen.getByLabelText(zh.invoicePaymentAmount), { target: { value: '500' } })
  expect(screen.getByRole('button', { name: zh.invoiceSubmit })).toHaveProperty('disabled', true)
  fireEvent.click(screen.getByRole('button', { name: zh.invoiceCalculate }))
  await screen.findByText('530.00')
  await expect(`${screen.getByRole('dialog').textContent}\n`).toMatchFileSnapshot('./expected/platform-invoice.txt')
  expect(f.remote.quoteInvoice).toHaveBeenCalledWith('500')
  expect(f.remote.saveInvoice).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText(zh.invoiceHeading), { target: { value: invoice.title } })
  fireEvent.change(screen.getByLabelText(zh.invoicePaymentProof), { target: {
    files: [new File(['purchase'], 'purchase.png', { type: 'image/png' })],
  } })
  await screen.findByText('purchase.png · ' + zh.invoicePaymentProof)
  fireEvent.change(screen.getByLabelText(zh.invoiceFeeProof), { target: {
    files: [new File(['fee'], 'fee.jpg', { type: 'image/jpeg' })],
  } })
  await screen.findByText('fee.jpg · ' + zh.invoiceFeeProof)
  f.remote.saveInvoice.mockResolvedValueOnce({ ok: true, value: { ok: true, data: invoice } })
  fireEvent.click(screen.getByRole('button', { name: zh.invoiceSubmit }))
  await screen.findByText(zh.invoiceSaved)
  expect(f.remote.saveInvoice.mock.calls[0]?.[0]).toMatchObject({ title: invoice.title, email: 'user@example.com',
    paymentAmount: '500', files: [
      { name: 'purchase.png', mime: 'image/png', base64: btoa('purchase'), kind: 'payment' },
      { name: 'fee.jpg', mime: 'image/jpeg', base64: btoa('fee'), kind: 'fee_payment' },
    ] })
})

it('discards delayed outputs and drafts after an account reset', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<Awaited<ReturnType<PlatformRemote['generateImages']>>>()
  f.remote.generateImages.mockReturnValueOnce(pending.promise)
  const task = f.platform.injected.generate({ groupId: '3' as Sub2apiGroupId, model: 'gpt-image-2', prompt: 'private draft', count: 1, size: '' })
  f.platform.reset()
  await act(async () => { f.account.set({ ...f.account.getSnapshot(), view: { ...f.view, status: 'signed-out', profile: null } }) })
  pending.resolve({ ok: true, value: { ok: true, data: { images: [{ id: 'old' as ImageOutputId, source: 'https://image.example/old.png', revisedPrompt: null }] } } })
  await task
  expect(f.platform.injected.hooks.platform.getSnapshot().imageResult).toBeNull()
  expect(JSON.stringify(f.platform.injected.hooks.platform.getSnapshot())).not.toContain('private draft')
  const late: Partial<InvoiceRequest> = { title: 'old attachment result' }
  f.platform.injected.updateInvoiceDraft(late, '7' as Sub2apiUserId)
  expect(f.platform.injected.hooks.platform.getSnapshot().invoiceDraft.title).toBe('')
})


it('loads image models by group and submits ratio or custom pixel sizes', async () => {
  const f = fixture()
  render(<ImagePanel {...f.props} />)
  await screen.findByRole('option', { name: 'gpt-image-2' })
  expect(f.remote.getImageModels).toHaveBeenCalledWith('3', expect.any(AbortSignal))
  fireEvent.change(screen.getByLabelText(zh.imageModel), { target: { value: 'gpt-image-2' } })
  expect(screen.getByLabelText(zh.imageModel)).toHaveProperty('value', 'gpt-image-2')
  fireEvent.change(screen.getByLabelText(zh.imagePrompt), { target: { value: '一只猫' } })
  fireEvent.change(screen.getByLabelText(zh.imageSize), { target: { value: '1536x864' } })
  fireEvent.click(screen.getByRole('button', { name: zh.imageGenerate }))
  await waitFor(() => { expect(f.remote.generateImages).toHaveBeenCalledTimes(1) })
  expect(f.remote.generateImages.mock.calls[0]?.[0].size).toBe('1536x864')
  await waitFor(() => { expect(screen.getByLabelText(zh.imageSize)).toHaveProperty('disabled', false) })
  fireEvent.change(screen.getByLabelText(zh.imageSize), { target: { value: 'custom' } })
  fireEvent.change(screen.getByLabelText(zh.imageWidth), { target: { value: '1200' } })
  fireEvent.change(screen.getByLabelText(zh.imageHeight), { target: { value: '800' } })
  fireEvent.click(screen.getByRole('button', { name: zh.imageEnterModel }))
  fireEvent.change(screen.getByLabelText(zh.imageManualModel), { target: { value: 'custom-image-model' } })
  fireEvent.click(screen.getByRole('button', { name: zh.imageGenerate }))
  await waitFor(() => { expect(f.remote.generateImages).toHaveBeenCalledTimes(2) })
  expect(f.remote.generateImages.mock.calls[1]?.[0]).toMatchObject({ model: 'custom-image-model', size: '1200x800' })
})

it('keeps a custom model and prompt when switching model entry modes or reopening the image page', async () => {
  const f = fixture()
  const first = render(<ImagePanel {...f.props} />)
  await screen.findByRole('option', { name: 'gpt-image-2' })
  const form = screen.getByRole('form', { name: zh.imageSettings })
  const result = screen.getByRole('region', { name: zh.imageResult })
  await expect(`${form.textContent}\n${result.textContent}\n`).toMatchFileSnapshot('./expected/platform-images.txt')
  expect(screen.queryByLabelText(zh.imageManualModel)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: zh.imageEnterModel }))
  fireEvent.change(screen.getByLabelText(zh.imageManualModel), { target: { value: 'custom-model-with-a-long-name' } })
  fireEvent.change(screen.getByLabelText(zh.imagePrompt), { target: { value: '一座山' } })
  fireEvent.click(screen.getByRole('button', { name: zh.imageChooseModel }))
  expect(screen.getByLabelText(zh.imageModel)).toHaveProperty('value', 'custom-model-with-a-long-name')
  first.unmount()
  render(<ImagePanel {...f.props} />)
  expect(screen.getByLabelText(zh.imageManualModel)).toHaveProperty('value', 'custom-model-with-a-long-name')
  expect(screen.getByLabelText(zh.imagePrompt)).toHaveProperty('value', '一座山')
  expect(f.remote.generateImages).not.toHaveBeenCalled()
})

it('keeps the last image visible during generation and after a failed attempt', async () => {
  const f = fixture()
  f.remote.generateImages.mockResolvedValueOnce({ ok: true, value: { ok: true, data: {
    images: [{ id: 'previous' as ImageOutputId, source: 'https://image.example/previous.png', revisedPrompt: '蓝色天空' }],
  } } })
  await f.platform.injected.generate({ groupId: '3' as Sub2apiGroupId, model: 'gpt-image-2', prompt: 'sky', count: 1, size: '' })
  render(<ImagePanel {...f.props} />)
  fireEvent.click(screen.getByRole('button', { name: zh.imageChooseModel }))
  await screen.findByRole('option', { name: 'gpt-image-2' })
  fireEvent.change(screen.getByLabelText(zh.imageModel), { target: { value: 'gpt-image-2' } })
  fireEvent.change(screen.getByLabelText(zh.imagePrompt), { target: { value: 'sea' } })
  const pending = Promise.withResolvers<Awaited<ReturnType<PlatformRemote['generateImages']>>>()
  f.remote.generateImages.mockReturnValueOnce(pending.promise)
  fireEvent.click(screen.getByRole('button', { name: zh.imageGenerate }))
  expect(screen.getByRole('button', { name: zh.imageGeneratingAction })).toHaveProperty('disabled', true)
  expect(screen.getByRole('status').textContent).toBe(zh.imageGenerating)
  expect(screen.getByRole('img').getAttribute('src')).toBe('https://image.example/previous.png')
  await act(async () => { pending.resolve({ ok: true, value: { ok: false, error: 'network' } }) })
  expect(screen.getByRole('alert').textContent).toBe(zh.network)
  expect(screen.getByText(zh.imageRetained)).toBeTruthy()
  expect(screen.getByRole('img').getAttribute('src')).toBe('https://image.example/previous.png')
  expect(screen.getByRole('button', { name: zh.imageGenerate })).toHaveProperty('disabled', false)
  expect(screen.getByText(zh.imageRevisedPrompt).closest('details')?.textContent).toContain('蓝色天空')
})

it('opens an enlarged preview and reports native download progress, completion and failures', async () => {
  const f = fixture()
  const id = 'download-image' as ImageOutputId
  f.remote.generateImages.mockResolvedValue({ ok: true, value: { ok: true, data: {
    images: [{ id, source: 'https://image.example/original.png', revisedPrompt: null }],
  } } })
  await f.platform.injected.generate({ groupId: '3' as Sub2apiGroupId, model: 'gpt-image-2', prompt: 'cat', count: 1, size: '' })
  render(<ImagePanel {...f.props} />)
  fireEvent.click(screen.getByRole('button', { name: '放大第 1 张图片' }))
  expect(within(await screen.findByRole('dialog')).getByRole('img').getAttribute('src')).toBe('https://image.example/original.png')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: zh.close }))
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.files.save>>>()
  f.files.save.mockReturnValueOnce(pending.promise)
  fireEvent.click(screen.getByRole('button', { name: zh.imageDownload }))
  expect(await screen.findByRole('progressbar')).toBeTruthy()
  expect(screen.getByRole('button', { name: zh.imageDownloading })).toHaveProperty('disabled', true)
  await act(async () => { pending.resolve({ status: 'saved', path: 'D:/Pictures/cat.png' }) })
  expect(await screen.findByText('已保存到：D:/Pictures/cat.png')).toBeTruthy()
  expect(screen.queryByRole('progressbar')).toBeNull()
  f.files.save.mockRejectedValueOnce(new Error('write failed'))
  fireEvent.click(screen.getByRole('button', { name: zh.imageDownload }))
  expect(await screen.findByText(zh.imageDownloadFailed)).toBeTruthy()
})

it('changes the generated-image download directory and reveals the saved file', async () => {
  const downloads = { getDirectory: vi.fn(async () => 'D:/Downloads'), chooseDirectory: vi.fn(async () => 'D:/Pictures'),
    reveal: vi.fn(async (_path: string) => {}) }
  const f = fixture([], downloads)
  const id = 'download-image' as ImageOutputId
  f.remote.generateImages.mockResolvedValue({ ok: true, value: { ok: true, data: {
    images: [{ id, source: 'https://image.example/original.png', revisedPrompt: null }],
  } } })
  await f.platform.injected.generate({ groupId: '3' as Sub2apiGroupId, model: 'gpt-image-2', prompt: 'test', count: 1, size: '' })
  render(<ImagePanel {...f.props} />)
  expect(await screen.findByText('图片下载位置：D:/Downloads')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: zh.imageChangeDownloadDirectory }))
  expect(await screen.findByText('图片下载位置：D:/Pictures')).toBeTruthy()
  expect(screen.queryByRole('button', { name: zh.imageRevealFile })).toBeNull()
  f.files.save.mockResolvedValueOnce({ status: 'saved', path: 'D:/Pictures/generated.png' })
  fireEvent.click(screen.getByRole('button', { name: zh.imageDownload }))
  const reveal = await screen.findByRole('button', { name: zh.imageRevealFile })
  expect(f.files.save).toHaveBeenCalledWith({ url: 'https://image.example/original.png', name: 'waibibabo-download-image.png' },
    'download', 'generatedImages')
  await expect(`${reveal.parentElement?.parentElement?.textContent}\n`).toMatchFileSnapshot('./expected/platform-image-download.txt')
  fireEvent.click(reveal)
  await waitFor(() => { expect(downloads.reveal).toHaveBeenCalledExactlyOnceWith('D:/Pictures/generated.png') })
})

it('edits a single model allocation inline and can restore inheritance or fallback defaults', () => {
  const f = fixture()
  const own = { contextWindow: 131072, maxInputTokens: 98304, maxOutputTokens: 32768 }
  f.account.set({ ...f.account.getSnapshot(), view: {
    ...f.view,
    modelLimitsCustomized: true,
    effectiveModelLimits: { 'gpt-5.1': { contextWindow: 486400, maxOutputTokens: 32768, source: 'auto' } },
    modelLimitOverrides: { 'gpt-5.1': own },
  } })
  render(<ModelSection {...f.props} />)
  expect(screen.getByText('475K · 自动')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${zh.modelLimitsTitle}(?!说明)`, 'u') }))
  fireEvent.click(screen.getByRole('button', { name: zh.modelRestoreAuto }))
  expect(f.actions.setModelLimits).toHaveBeenCalledWith(null)

  fireEvent.click(screen.getByRole('button', { name: `gpt-5.1 · ${zh.modelCapacityEdit}` }))
  const form = screen.getByRole('form', { name: 'gpt-5.1 · ' + zh.modelOverrideTitle })
  fireEvent.change(within(form).getByLabelText(zh.modelMaxOutput), { target: { value: '16384' } })
  fireEvent.click(within(form).getByRole('button', { name: zh.modelLimitsSave }))
  expect(f.actions.setModelLimitOverride).toHaveBeenCalledWith('3', 'gpt-5.1', { ...own, maxOutputTokens: 16384 })
  expect(f.actions.setModelLimits).toHaveBeenCalledTimes(1)
  fireEvent.click(within(form).getByRole('button', { name: zh.modelRestoreGlobal }))
  expect(f.actions.setModelLimitOverride).toHaveBeenLastCalledWith('3', 'gpt-5.1', null)
})

it('switches between group cards and configures group-wide capacity via pills and custom drawers', () => {
  const f = fixture()
  f.account.set({ ...f.account.getSnapshot(), view: {
    ...f.view,
    groups: [
      { id: '3' as Sub2apiGroupId, name: 'Standard', platform: 'openai', imageGeneration: true, modelCount: 2 },
      { id: '9' as Sub2apiGroupId, name: 'Grok Heavy', platform: 'grok', imageGeneration: false, modelCount: 4 },
    ],
    effectiveModelLimits: { 'gpt-5.1': { contextWindow: 486400, maxOutputTokens: 32768, source: 'auto' } },
  } })
  const { rerender } = render(<ModelSection {...f.props} />)
  fireEvent.click(screen.getByRole('button', { name: /Grok Heavy/u }))
  expect(f.actions.selectGroup).toHaveBeenCalledWith('9')

  fireEvent.click(screen.getByRole('button', { name: `gpt-5.1 · ${zh.modelCapacityEdit}` }))
  const autoForm = screen.getByRole('form', { name: 'gpt-5.1 · ' + zh.modelOverrideTitle })
  expect(within(autoForm).getByLabelText(zh.modelContextWindow)).toHaveProperty('value', '486400')

  const groupPills = screen.getByRole('group', { name: zh.groupLimitsLabel })
  fireEvent.click(within(groupPills).getByRole('button', { name: '1M' }))
  expect(f.actions.setGroupLimitOverride).toHaveBeenCalledWith('3', {
    contextWindow: 1048576, maxInputTokens: 1015808, maxOutputTokens: 32768,
  })

  const customGroup = { contextWindow: 524288, maxInputTokens: 491520, maxOutputTokens: 32768 }
  f.account.set({ ...f.account.getSnapshot(), view: { ...f.view, groupLimitOverride: customGroup } })
  rerender(<ModelSection {...f.props} />)
  const updatedGroupPills = screen.getByRole('group', { name: zh.groupLimitsLabel })
  expect(within(updatedGroupPills).getByText('自定义（512K）')).toBeTruthy()
  fireEvent.click(within(updatedGroupPills).getByRole('button', { name: zh.groupLimitsAuto }))
  expect(f.actions.setGroupLimitOverride).toHaveBeenLastCalledWith('3', null)

  fireEvent.click(within(updatedGroupPills).getByRole('button', { name: '自定义（512K）' }))
  const groupForm = screen.getByRole('form', { name: 'Standard · ' + zh.groupLimitsLabel })
  fireEvent.change(within(groupForm).getByLabelText(zh.modelMaxOutput), { target: { value: '16384' } })
  fireEvent.click(within(groupForm).getByRole('button', { name: zh.modelLimitsSave }))
  expect(f.actions.setGroupLimitOverride).toHaveBeenLastCalledWith('3', { ...customGroup, maxOutputTokens: 16384 })
  fireEvent.click(within(groupForm).getByRole('button', { name: zh.groupRestoreAuto }))
  expect(f.actions.setGroupLimitOverride).toHaveBeenLastCalledWith('3', null)
  expect([1_048_576, 1_000_000, 486_400, 262_144, 200_000, 1_500].map(formatTokenCapacity))
    .toEqual(['1M', '1M', '475K', '256K', '200K', '1500'])
})

it('collapses disabled groups by default when enabled groups exist and shows all groups when none are enabled', () => {
  const f = fixture()
  const groups = [
    { id: '3' as Sub2apiGroupId, name: 'Standard', platform: 'openai', imageGeneration: true, modelCount: 2 },
    { id: '9' as Sub2apiGroupId, name: 'Grok Heavy', platform: 'grok', imageGeneration: false, modelCount: 4 },
    { id: '12' as Sub2apiGroupId, name: 'Claude Max', platform: 'anthropic', imageGeneration: false, modelCount: 8 },
  ]
  f.account.set({ ...f.account.getSnapshot(), view: {
    ...f.view,
    groups,
    hiddenGroups: ['9' as Sub2apiGroupId, '12' as Sub2apiGroupId],
  } })
  const { rerender } = render(<ModelSection {...f.props} />)
  expect(screen.getByText('Standard')).toBeTruthy()
  expect(screen.queryByText('Grok Heavy')).toBeNull()
  expect(screen.queryByText('Claude Max')).toBeNull()

  const toggle = screen.getByRole('button', { name: new RegExp(`${zh.disabledGroups}.*2`, 'u') })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('Grok Heavy')).toBeTruthy()
  expect(screen.getByText('Claude Max')).toBeTruthy()

  fireEvent.click(screen.getByRole('switch', { name: `Grok Heavy · ${zh.groupVisibleInPicker}` }))
  expect(f.actions.setGroupVisibility).toHaveBeenCalledWith('9', true)

  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('Grok Heavy')).toBeNull()

  f.account.set({ ...f.account.getSnapshot(), view: {
    ...f.view,
    groups,
    hiddenGroups: ['3' as Sub2apiGroupId, '9' as Sub2apiGroupId, '12' as Sub2apiGroupId],
  } })
  rerender(<ModelSection {...f.props} />)
  expect(screen.queryByRole('button', { name: new RegExp(zh.disabledGroups, 'u') })).toBeNull()
  expect(screen.getByText('Standard')).toBeTruthy()
  expect(screen.getByText('Grok Heavy')).toBeTruthy()
  expect(screen.getByText('Claude Max')).toBeTruthy()
})

it('shows an official-client restriction tag and guidance on antigravityOnly groups', () => {
  const f = fixture()
  f.account.set({ ...f.account.getSnapshot(), view: {
    ...f.view,
    selectedGroup: '18' as Sub2apiGroupId,
    groups: [
      { id: '18' as Sub2apiGroupId, name: 'Gemini科研分组', platform: 'antigravity', imageGeneration: false, antigravityOnly: true, modelCount: 1 },
    ],
    models: ['gemini-4-neon'],
    modelProtocols: [{ model: 'gemini-4-neon', choice: 'auto', effective: 'google-generative-ai', transport: null }],
  } })
  render(<ModelSection {...f.props} />)
  expect(screen.getByText(zh.groupAntigravityOnlyTag)).toBeTruthy()
  expect(screen.getByText(zh.groupAntigravityOnlyHint)).toBeTruthy()
})

it('shows the HarmonyOS 6-digit Alipay transfer memo code card and copies raw digits on click', async () => {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const f = fixture()
  f.remote.createOrder.mockResolvedValue({ ok: true, value: { ok: true, data: {
    id: '77' as PaymentOrderId, amount: 50, payAmount: 50, currency: 'CNY', method: 'alipay',
    expiresAt: '2099-01-01T00:00:00Z', paymentUrl: null, qrCode: 'data:image/png;base64,abc',
    alipayMemoCode: '482916',
  } } })
  render(<BillingSection {...f.props} />)
  const amount = await screen.findByRole('spinbutton', { name: /充值金额/u })
  fireEvent.change(amount, { target: { value: '50' } })
  fireEvent.click(screen.getByRole('button', { name: zh.billingCreateRecharge }))
  const memoCard = await screen.findByTestId('alipay-memo-code')
  expect(memoCard.textContent).toContain(zh.billingHarmonyMemoBadge)
  expect(memoCard.textContent).toContain(zh.billingHarmonyMemoTitle)
  expect(memoCard.textContent).toContain('482')
  expect(memoCard.textContent).toContain('916')
  expect(memoCard.textContent).toContain(zh.billingHarmonyMemoHint)
  fireEvent.click(memoCard)
  await waitFor(() => { expect(writeText).toHaveBeenCalledWith('482916') })
})

it('loads original Alipay business QR image and verifies 6-digit trade suffix', async () => {
  const f = fixture()
  f.remote.getCheckout.mockResolvedValue({ ok: true, value: { ok: true, data: {
    enabled: true, balanceDisabled: false, desktopPaymentExtensions: true, plans: [], balanceMultiplier: 1,
    subscriptionExchangeRate: 0, bonusMode: 'bonus', bonusTiers: [], notice: '', help: '',
    methods: [{ id: 'alipay_business', name: '支付宝商家收款', currency: 'CNY', minimum: 1, maximum: 5000, feeRate: 0, available: true }],
  } } })
  f.remote.createOrder.mockResolvedValue({ ok: true, value: { ok: true, data: {
    id: '88' as PaymentOrderId, amount: 25, payAmount: 25, currency: 'CNY', method: 'alipay_business',
    expiresAt: '2099-01-01T00:00:00Z', paymentUrl: null, qrCode: null,
    businessAttemptsLeft: 3, businessQrImage: true,
  } } })
  f.remote.getBusinessQrImage.mockResolvedValue({ ok: true, value: { ok: true, data: 'data:image/png;base64,bizqr' } })
  f.remote.verifyBusinessPayment
    .mockResolvedValueOnce({ ok: true, value: { ok: true, data: {
      id: '88' as PaymentOrderId, number: 'ORD-88', amount: 25, payAmount: 25, currency: 'CNY', status: 'PENDING',
      kind: 'balance', method: 'alipay_business', createdAt: '2026-12-21T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z',
      businessAttemptsLeft: 2,
    } } })
    .mockResolvedValueOnce({ ok: true, value: { ok: true, data: {
      id: '88' as PaymentOrderId, number: 'ORD-88', amount: 25, payAmount: 25, currency: 'CNY', status: 'COMPLETED',
      kind: 'balance', method: 'alipay_business', createdAt: '2026-12-21T00:00:00Z', expiresAt: '2099-01-01T00:00:00Z',
      businessAttemptsLeft: 2,
    } } })
  render(<BillingSection {...f.props} />)
  const amount = await screen.findByRole('spinbutton', { name: /充值金额/u })
  fireEvent.change(amount, { target: { value: '25' } })
  fireEvent.click(screen.getByRole('button', { name: zh.billingCreateRecharge }))
  const dialog = await screen.findByRole('dialog')
  await waitFor(() => {
    const img = within(dialog).getByRole('img', { name: zh.billingScan })
    expect(img.getAttribute('src')).toBe('data:image/png;base64,bizqr')
  })
  expect(within(dialog).queryByRole('button', { name: zh.billingLedgerCheck })).toBeNull()
  const suffixInput = within(dialog).getByLabelText(zh.billingBusinessSuffixLabel)
  fireEvent.change(suffixInput, { target: { value: '12a3456' } })
  expect(suffixInput).toHaveProperty('value', '123456')
  fireEvent.click(within(dialog).getByRole('button', { name: zh.billingBusinessVerify }))
  await waitFor(() => { expect(dialog.textContent).toContain(zh.billingBusinessNotFound) })
  expect(dialog.textContent).toContain('2')
  fireEvent.click(within(dialog).getByRole('button', { name: zh.billingBusinessVerify }))
  await waitFor(() => { expect(f.actions.refresh).toHaveBeenCalledOnce() })
  expect(f.remote.verifyBusinessPayment).toHaveBeenLastCalledWith('88', '123456')
})

it('hides the invoice form when invoiceEnabled is false on the account view', () => {
  const f = fixture()
  f.account.set({ ...f.account.getSnapshot(), view: { ...f.view, invoiceEnabled: false } })
  render(<InvoiceSection {...f.props} />)
  expect(screen.getByText(zh.invoiceDisabled)).toBeTruthy()
  expect(screen.queryByRole('button', { name: zh.invoiceApply })).toBeNull()
})
