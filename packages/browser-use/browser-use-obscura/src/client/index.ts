/** Browser half of the AI browser bundle: registers its configuration card on the Plugins page. @module */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { OBSCURA_BUNDLE_PACKAGE, OBSCURA_SETTINGS_NAMESPACE, type ObscuraLiveSettings } from '../settings.ts'
import { NS, en, zh } from './locales.ts'
import { ObscuraSettings } from './ObscuraSettings.tsx'
import { ObscuraSettingsController } from './settings-controller.ts'

export type { ObscuraSettingsProps } from './ObscuraSettings.tsx'
export type { ObscuraSettingsInjected, ObscuraSettingsState } from './settings-controller.ts'
export type { ObscuraSettingsLocaleKey } from './locales.ts'

/** Client services required to mount the AI browser settings card. */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Register localized copy and the `plugins.bundle.config` settings card for AI browser.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'browser-use-obscura: labels')
  const scope = ctx.configForms.get<ObscuraLiveSettings>(OBSCURA_SETTINGS_NAMESPACE)
  const controller = new ObscuraSettingsController(scope)
  ctx.effect(() => () => { controller.dispose() }, 'browser-use-obscura: settings controller')
  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: OBSCURA_BUNDLE_PACKAGE,
    locale: NS,
    inject: () => controller.inject(),
  }, ObscuraSettings))
}
