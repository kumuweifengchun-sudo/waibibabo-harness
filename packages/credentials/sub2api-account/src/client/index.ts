/** Account settings, sidebar entry and first-run login over the generated Remote. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-file-actions/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { IconClockOutlineMedium, IconLayersOutlineMedium, IconListPenOutlineMedium, IconUserOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives/client'
import remote from '@deepseek-ai/dsh-sub2api-account/remote'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { AccountView, PlatformResult } from '../types.ts'
import { accountProviderFilterSnapshot, selectableProvider } from '../model-provider.ts'
import { AccountContent, AccountGate, AccountLauncher, AccountSection, initialCheckInState,
  type AccountInjected, type CheckInState, type ClientAccountState } from './AccountSection.tsx'
import { en, zh } from './locales.ts'
import { UsageOverlay, UsageSection } from './UsageSection.tsx'
import { initialUsageState, type UsageState } from './usage-state.ts'
import { createPlatformClient } from './platform-client.ts'
import { ModelSection } from './ModelSection.tsx'
import { ImagePanel, ImagePanelIcon } from './ImagePanel.tsx'
import { VideoPanel, VideoPanelIcon } from './VideoPanel.tsx'
import { GenerateImageToolView, GenerateVideoToolView, type MediaToolInjected } from './MediaToolViews.tsx'
import { MediaFeaturesCard } from './MediaFeaturesCard.tsx'
import { BillingSection } from './BillingSection.tsx'
import { InvoiceSection } from './InvoiceSection.tsx'
export type { AccountInjected } from './AccountSection.tsx'

/** Namespace installation depends only on the transport; page consumers have their own injected lifetime. */
export const inject = ['remote']

/** Register the desktop account without exposing credentials to the browser.
 * @param ctx - client plugin context.
 */
export function apply(ctx: Context): void {
  const initial: ClientAccountState = { view: undefined, busy: false, failed: false, loginVisible: true, usageVisible: false }
  const source = createSnapshotStore(initial)
  ctx.inject(['modelDirectories'], (scope) => {
    scope.effect(() => scope.modelDirectories.registerProviderFilter({
      getSnapshot: () => {
        const view = source.getSnapshot().view
        return view?.status === 'signed-in' ? accountProviderFilterSnapshot(view) : false
      },
      subscribe: listener => source.subscribe(listener),
    }, selectableProvider), 'sub2api-account: selectable model providers')
  })
  ctx.plugin(async (owner) => {
    await owner.remote.$mount(remote)
    owner.inject(['remote.sub2apiAccount', 'remote.sub2apiMedia', 'slots', 'locale', 'remoteAccess', 'fileActions'], (scope) => {
      scope.effect(() => scope.locale.register('sub2api.account', { en, zh }), 'sub2api-account: dictionaries')
      const t = scope.locale.bind('sub2api.account')
      const account = scope.remote.sub2apiAccount
      let usage: UsageState = initialUsageState()
      const usageListeners = new Set<() => void>()
      let usageRequest: AbortController | undefined
      const publishUsage = (patch: Partial<UsageState>) => {
        if (disposed) return
        usage = { ...usage, ...patch }
        for (const listener of usageListeners) listener()
      }
      let checkIn: CheckInState = initialCheckInState()
      const checkInListeners = new Set<() => void>()
      let checkInRequest: AbortController | undefined
      const publishCheckIn = (patch: Partial<CheckInState>) => {
        if (disposed) return
        checkIn = { ...checkIn, ...patch }
        for (const listener of checkInListeners) listener()
      }
      let disposed = false
      let disposeImageSidebar: (() => void) | undefined
      let disposeVideoSidebar: (() => void) | undefined
      let disposeInvoiceSection: (() => void) | undefined
      let disposeInvoiceIcon: (() => void) | undefined
      const syncInvoiceSettings = (view: AccountView | undefined) => {
        if (disposed) return
        const invoiceEnabled = view?.invoiceEnabled !== false
        if (invoiceEnabled && disposeInvoiceSection === undefined) {
          disposeInvoiceSection = scope.slots.inject('settings.section', () => scope.slots.register({
            name: 'settings.section', id: 'sub2api-invoices', order: -10,
            label: () => t('invoiceTitle'), locale: 'sub2api.account', inject: () => native,
          }, InvoiceSection))
          disposeInvoiceIcon = scope.slots.inject('settings.section.icon', () =>
            scope.slots.register({ name: 'settings.section.icon', id: 'sub2api-invoices' }, IconListPenOutlineMedium))
        } else if (!invoiceEnabled && disposeInvoiceSection !== undefined) {
          disposeInvoiceSection()
          disposeInvoiceSection = undefined
          disposeInvoiceIcon?.()
          disposeInvoiceIcon = undefined
        }
      }
      const syncMediaSidebar = (view: AccountView | undefined) => {
        if (disposed) return
        const imageEnabled = view?.mediaFeatures?.imageGenerationEnabled !== false
        const videoEnabled = view?.mediaFeatures?.videoGenerationEnabled !== false
        if (imageEnabled && disposeImageSidebar === undefined) {
          disposeImageSidebar = scope.slots.inject('sidebar.panellist', () => scope.slots.register({
            name: 'sidebar.panellist', id: 'sub2api-images', order: 5,
            label: () => t('imageTitle'), locale: 'sub2api.account',
          }, ImagePanelIcon))
        } else if (!imageEnabled && disposeImageSidebar !== undefined) {
          disposeImageSidebar()
          disposeImageSidebar = undefined
        }
        if (videoEnabled && disposeVideoSidebar === undefined) {
          disposeVideoSidebar = scope.slots.inject('sidebar.panellist', () => scope.slots.register({
            name: 'sidebar.panellist', id: 'sub2api-videos', order: 6,
            label: () => t('videoTitle'), locale: 'sub2api.account',
          }, VideoPanelIcon))
        } else if (!videoEnabled && disposeVideoSidebar !== undefined) {
          disposeVideoSidebar()
          disposeVideoSidebar = undefined
        }
      }
      const publish = (patch: Partial<ClientAccountState>) => {
        if (disposed) return
        const snapshot = source.getSnapshot()
        const next = { ...snapshot, ...patch }
        if (next.view?.profile?.id !== snapshot.view?.profile?.id) {
          platform.reset()
          usageRequest?.abort()
          usageRequest = undefined
          publishUsage(initialUsageState())
          checkInRequest?.abort()
          checkInRequest = undefined
          publishCheckIn(initialCheckInState())
          next.usageVisible = false
        }
        const browserReturned = snapshot.view?.status === 'signing-in' && snapshot.view.authorizationUrl !== null
          && (next.view?.status === 'signed-in' || next.view?.error === 'authorization')
        if (next.view?.status === 'signed-in') next.loginVisible = false
        else if (next.view?.status === 'signed-out' && snapshot.view?.status === 'signed-in') next.loginVisible = true
        source.set(next)
        syncMediaSidebar(next.view)
        syncInvoiceSettings(next.view)
        if (browserReturned) {
          const desktop = (globalThis as { dshDesktop?: { activate?: () => Promise<void> } }).dshDesktop
          void desktop?.activate?.().catch(() => { scope.logger.warn('sub2api-account: native window activation failed') })
        }
      }
      const run = async (action: () => ReturnType<typeof account.getState>): Promise<AccountView | undefined> => {
        if (source.getSnapshot().busy) return undefined
        publish({ busy: true, failed: false })
        try {
          const result = await action()
          if (!result.ok) throw new Error('Account operation failed')
          publish({ view: result.value })
          return result.value
        } catch { publish({ failed: true }); return undefined }
        finally { publish({ busy: false }) }
      }
      const signup = async <T>(request: () => Promise<{ ok: true; value: PlatformResult<T> } | { ok: false }>,
        mutation = false, submitting = false): Promise<PlatformResult<T>> => {
        if (mutation && source.getSnapshot().busy) return { ok: false, error: 'busy' }
        if (mutation) publish({ busy: true })
        try {
          const response = await request()
          if (response.ok) return response.value
        } catch { /* A disconnected Host cannot confirm the request outcome. */ }
        finally { if (mutation) publish({ busy: false }) }
        return { ok: false, error: submitting ? 'registration-unknown' : 'network' }
      }
      const operations: AccountInjected = {
        hooks: {
          account: source,
          usage: { getSnapshot: () => usage, subscribe: (listener) => {
            usageListeners.add(listener)
            return () => { usageListeners.delete(listener) }
          } },
          checkIn: { getSnapshot: () => checkIn, subscribe: (listener) => {
            checkInListeners.add(listener)
            return () => { checkInListeners.delete(listener) }
          } },
        },
        registrationOptions: () => signup(() => account.getRegistrationOptions()),
        sendRegistrationCode: (id, email, code) => signup(() => account.sendRegistrationCode(id, email, code), true),
        registerAccount: input => signup(() => account.registerAccount(input), true, true),
        signIn: async (email, password) => { await run(() => account.signInWithPassword(email, password)) },
        verify: async (code) => { await run(() => account.finishTwoFactor(code)) },
        cancel: async () => { await run(() => account.cancelSignIn()) },
        signOut: async () => { await run(() => account.signOut()); publish({ loginVisible: true }) },
        refresh: async () => { await run(() => account.refresh()) },
        setAccountOrigin: async (origin) => { await run(() => account.setAccountOrigin(origin)) },
        setMediaFeatures: async (features) => { await run(() => account.setMediaFeatures(features)) },
        selectGroup: async (group) => { await run(() => account.selectGroup(group)) },
        setGroupVisibility: async (group, visible) => { await run(() => account.setGroupVisibility(group, visible)) },
        showLogin: (visible) => { publish({ loginVisible: visible }) },
        showUsage: (visible) => { publish({ usageVisible: visible }) },
        setProtocol: async (group, model, protocol) => { await run(() => account.setModelProtocol(group, model, protocol)) },
        setTransport: async (group, model, transport) => { await run(() => account.setModelTransport(group, model, transport)) },
        setModelLimits: async (limits) => { await run(() => account.setModelLimits(limits)) },
        setGroupLimitOverride: async (group, limits) => { await run(() => account.setGroupLimitOverride(group, limits)) },
        setModelLimitOverride: async (group, model, limits) => { await run(() => account.setModelLimitOverride(group, model, limits)) },
        loadUsage: async (query) => {
          const user = source.getSnapshot().view?.profile?.id
          if (disposed || user === undefined) return
          usageRequest?.abort()
          const controller = new AbortController()
          usageRequest = controller
          const current = () => !disposed && !controller.signal.aborted && source.getSnapshot().view?.profile?.id === user
          publishUsage({ loading: true, error: null })
          try {
            const response = await account.getUsage(query, controller.signal)
            if (!current()) return
            if (!response.ok) { publishUsage({ error: 'network' }); return }
            const result = response.value
            if (result.ok) publishUsage({ data: result.data, query, error: null })
            else publishUsage({ error: result.error })
          } catch {
            if (current()) publishUsage({ error: 'network' })
          } finally {
            if (usageRequest === controller) { usageRequest = undefined; publishUsage({ loading: false }) }
          }
        },
        loadCheckIn: async (history = false) => {
          const user = source.getSnapshot().view?.profile?.id
          if (disposed || user === undefined) return
          checkInRequest?.abort()
          const controller = new AbortController()
          checkInRequest = controller
          const current = () => !disposed && !controller.signal.aborted && source.getSnapshot().view?.profile?.id === user
          publishCheckIn({ loading: true, ...(history ? { error: null } : {}) })
          try {
            const response = await account.getDailyCheckIn(history, controller.signal)
            if (!current()) return
            if (!response.ok) { if (history) publishCheckIn({ error: 'network' }); return }
            const result = response.value
            if (result.ok) {
              publishCheckIn({
                data: result.data,
                error: null,
                ...(result.data.checkedIn ? {} : { claimedAmount: null }),
              })
            } else if (result.error === 'upgrade-required') {
              publishCheckIn({ data: null, error: null })
            } else if (history) {
              publishCheckIn({ error: result.error })
            }
          } catch {
            if (current() && history) publishCheckIn({ error: 'network' })
          } finally {
            if (checkInRequest === controller) { checkInRequest = undefined; publishCheckIn({ loading: false }) }
          }
        },
        claimCheckIn: async () => {
          const user = source.getSnapshot().view?.profile?.id
          if (disposed || user === undefined || checkIn.claiming) return
          const current = () => !disposed && source.getSnapshot().view?.profile?.id === user
          publishCheckIn({ claiming: true, error: null, claimedAmount: null })
          try {
            const response = await account.claimDailyCheckIn()
            if (!current()) return
            if (!response.ok) { publishCheckIn({ error: 'network' }); return }
            const result = response.value
            if (result.ok) {
              publishCheckIn({
                data: result.data,
                error: null,
                claimedAmount: result.data.claimed && result.data.reward > 0 ? result.data.reward : null,
              })
            } else {
              publishCheckIn({ error: result.error })
            }
          } catch {
            if (current()) publishCheckIn({ error: 'network' })
          } finally {
            if (current()) publishCheckIn({ claiming: false })
          }
        },
        start: async () => {
          const view = await run(() => account.startSignIn())
          if (!disposed && view?.authorizationUrl) window.open(view.authorizationUrl, '_blank', 'noopener,noreferrer')
        },
      }
      const platform = createPlatformClient(account, operations, scope.fileActions, scope.remote.sub2apiMedia)
      const native = platform.injected
      scope.slots.registerFactory({ name: 'sub2api.account.content', scope: 'root', locale: 'sub2api.account',
        children: {
          'sub2api.account.brand': { kind: 'single', scope: 'root' },
          'sub2api.account.network': { kind: 'single', scope: 'root' },
        }, inject: () => operations }, AccountContent)
      scope.remoteAccess.whenAccess('sub2apiAccount/watch', function* () {
        const stream = scope.remote.$stream<AccountView>({ name: 'sub2api-account', open: signal => account.watch(signal), ended: () => new Error('Account stream ended') })
        const subscription = new AbortController()
        yield () => { subscription.abort(); publish({ view: undefined }); return stream.dispose() }
        void (async () => {
          try {
            for await (const frame of stream) {
              if (subscription.signal.aborted) return
              publish({ view: frame.value, failed: false })
              frame.accept()
            }
          } catch { if (!subscription.signal.aborted) publish({ failed: true }) }
        })()
        void run(() => account.getState())
      })
      scope.slots.inject('settings.section', () => scope.slots.register({ name: 'settings.section', id: 'sub2api-account', order: -30,
        label: () => t('nav') }, AccountSection))
      scope.slots.inject('settings.section', () => scope.slots.register({ name: 'settings.section', id: 'sub2api-usage', order: -20,
        label: () => t('usageTitle'), locale: 'sub2api.account', inject: () => operations }, UsageSection))
      scope.slots.inject('settings.models.footer', () => scope.slots.register({ name: 'settings.models.footer', id: 'sub2api-models',
        locale: 'sub2api.account', inject: () => native }, ModelSection))
      scope.slots.inject('settings.section', () => scope.slots.register({ name: 'settings.section', id: 'sub2api-billing', order: -15,
        label: () => t('billingTitle'), locale: 'sub2api.account', inject: () => native }, BillingSection))
      scope.slots.inject('settings.section.icon', () =>
        scope.slots.register({ name: 'settings.section.icon', id: 'sub2api-account' }, IconUserOutlineMedium))
      scope.slots.inject('settings.section.icon', () =>
        scope.slots.register({ name: 'settings.section.icon', id: 'sub2api-usage' }, IconClockOutlineMedium))
      scope.slots.inject('settings.section.icon', () =>
        scope.slots.register({ name: 'settings.section.icon', id: 'sub2api-billing' }, IconLayersOutlineMedium))
      scope.slots.inject('main', () => scope.slots.register({ name: 'main', key: 'sub2api-images', locale: 'sub2api.account', inject: () => native }, ImagePanel))
      scope.slots.inject('main', () => scope.slots.register({ name: 'main', key: 'sub2api-videos', locale: 'sub2api.account', inject: () => native }, VideoPanel))
      syncMediaSidebar(source.getSnapshot().view)
      syncInvoiceSettings(source.getSnapshot().view)
      scope.slots.inject('settings.general.item', () => scope.slots.register({
        name: 'settings.general.item', id: 'sub2api-media-features', order: 20,
        locale: 'sub2api.account', inject: () => ({ hooks: operations.hooks, setMediaFeatures: operations.setMediaFeatures }),
      }, MediaFeaturesCard))
      const mediaToolInject = (): MediaToolInjected => ({
        downloadMedia: async (url, name, mediaType) => {
          await scope.fileActions.save({ url, name, ...(mediaType ? { mediaType } : {}) }, 'download')
        },
      })
      scope.slots.inject('tool.call.toolview', function* () {
        yield scope.slots.register({ name: 'tool.call.toolview', key: 'generate_image', locale: 'sub2api.account', inject: mediaToolInject }, GenerateImageToolView)
        yield scope.slots.register({ name: 'tool.call.toolview', key: 'generate_video', locale: 'sub2api.account', inject: mediaToolInject }, GenerateVideoToolView)
      })
      scope.slots.inject('settings.launcher', () => scope.slots.register({ name: 'settings.launcher', locale: 'sub2api.account', inject: () => operations }, AccountLauncher))
      scope.slots.inject('shell.overlay', () => scope.slots.register({ name: 'shell.overlay', id: 'sub2api-account.sign-in', locale: 'sub2api.account', inject: () => operations }, AccountGate))
      scope.slots.inject('shell.overlay', () => scope.slots.register({ name: 'shell.overlay', id: 'sub2api-account.usage', locale: 'sub2api.account', inject: () => operations }, UsageOverlay))
      scope.effect(() => () => {
        disposeImageSidebar?.(); disposeImageSidebar = undefined
        disposeVideoSidebar?.(); disposeVideoSidebar = undefined
        disposeInvoiceSection?.(); disposeInvoiceSection = undefined
        disposeInvoiceIcon?.(); disposeInvoiceIcon = undefined
        platform.dispose(); disposed = true; usageRequest?.abort(); usageListeners.clear()
        checkInRequest?.abort(); checkInListeners.clear(); source.set(initial)
      }, 'sub2api-account: client state lifetime')
    })
  })
}
