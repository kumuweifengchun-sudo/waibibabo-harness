/** Private Host-to-shell bridge for short-lived desktop update sessions; credentials never reach renderers. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-sub2api-account'
import type { DesktopUpdateAuthSession } from '@deepseek-ai/dsh-sub2api-account/types'

/**
 * Subscribe to platform account sign-ins and resolve short-lived update sessions for the Electron shell.
 * @param ctx - Host context owning the optional sub2apiAccount service.
 * @param onSignedIn - Notifies Electron main to trigger an immediate background update check after login.
 * @returns Callback resolving a scoped update session, or null when signed out or unavailable.
 */
export function installDesktopUpdateAuthControl(
  ctx: Context,
  onSignedIn: () => void,
): () => Promise<DesktopUpdateAuthSession | null> {
  ctx.inject(['sub2apiAccount'], (accountCtx) => {
    const account = accountCtx.sub2apiAccount
    accountCtx.effect(() => {
      const lifetime = new AbortController()
      const subscription = (async () => {
        let wasSignedIn = false
        try {
          for await (const view of account.watch(lifetime.signal)) {
            if (lifetime.signal.aborted) break
            const signedIn = view.status === 'signed-in'
            if (signedIn && !wasSignedIn) onSignedIn()
            wasSignedIn = signedIn
          }
        } catch {
          if (!lifetime.signal.aborted) accountCtx.logger('desktop-update-auth').warn('Sub2API account watch ended')
        }
      })()
      return async () => {
        lifetime.abort()
        await subscription
      }
    }, 'desktop-host: platform update auth watch')
  })

  return async () => {
    const account = ctx.get('sub2apiAccount')
    if (account === undefined) return null
    return account.issueUpdateSession()
  }
}
