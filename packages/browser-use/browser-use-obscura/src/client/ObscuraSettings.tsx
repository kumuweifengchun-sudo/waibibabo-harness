/** Proxy and safety settings form mounted on the AI browser bundle detail page. @module */

import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import { useId } from 'react'
import {
  SegmentedControl,
  SettingsForm,
  SettingsValueField,
  Switch,
  type SegmentedControlOption,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObscuraProxyMode } from '../settings.ts'
import { NS, formLabels } from './locales.ts'
import type { ObscuraSettingsInjected } from './settings-controller.ts'
import css from './ObscuraSettings.module.css'

/** Props supplied by the slot renderer for `plugins.bundle.config`. */
export type ObscuraSettingsProps =
  PropsRuntime<'plugins.bundle.config'>
  & PropsLocale<typeof NS>
  & InjectFace<ObscuraSettingsInjected>

function proxyHintKey(mode: ObscuraProxyMode) {
  switch (mode) {
    case 'system': return 'proxyModeSystemHint' as const
    case 'direct': return 'proxyModeDirectHint' as const
    case 'custom': return 'proxyModeCustomHint' as const
  }
}

/**
 * Render the AI browser plugin configuration card inside the Plugins detail view.
 * @param props - localized copy, reactive settings snapshot, and staged edit actions.
 * @returns the settings form element.
 */
export function ObscuraSettings(props: ObscuraSettingsProps) {
  const { t } = props
  const state = props.useObscuraSettings(snapshot => snapshot)
  const baseId = useId()
  const disabled = !state.writable || state.saving
  const proxyOptions: readonly SegmentedControlOption<ObscuraProxyMode>[] = [
    { value: 'system', label: t('proxyModeSystem') },
    { value: 'direct', label: t('proxyModeDirect') },
    { value: 'custom', label: t('proxyModeCustom') },
  ]
  const privateHintId = `${baseId}-private-hint`
  const stealthHintId = `${baseId}-stealth-hint`

  return (
    <SettingsForm labels={formLabels(t)} state={state} onSave={props.save} onDiscard={props.discard}>
      <p className={css.notice}>{t('appliesNextSession')}</p>
      <section className={css.section} aria-labelledby={`${baseId}-proxy-title`}>
        <h4 id={`${baseId}-proxy-title`} className={css.sectionTitle}>{t('proxySection')}</h4>
        <SegmentedControl
          id={`${baseId}-proxy-mode`}
          label={t('proxyModeLabel')}
          value={state.proxyMode}
          options={proxyOptions}
          disabled={disabled}
          onChange={props.setProxyMode}
        />
        <p className={css.hint}>{t(proxyHintKey(state.proxyMode))}</p>
        {state.proxyMode === 'custom' && (
          <div className={css.panel}>
            <SettingsValueField
              id={`${baseId}-proxy-url`}
              label={t('proxyUrl')}
              hint={t('proxyUrlHint')}
              {...state.proxy}
              overriddenLabel={t('overridden')}
              resetLabel={t('reset')}
              invalidLabel={t('invalidProxyUrl')}
              disabled={disabled}
              onEdit={props.editProxy}
              onReset={props.resetProxy}
            />
          </div>
        )}
      </section>
      <section className={css.section} aria-labelledby={`${baseId}-behavior-title`}>
        <h4 id={`${baseId}-behavior-title`} className={css.sectionTitle}>{t('behaviorSection')}</h4>
        <div className={css.panel}>
          <div className={css.toggleRow}>
            <div className={css.toggleCopy}>
              <span className={css.toggleLabel}>{t('allowPrivateNetwork')}</span>
              <p id={privateHintId} className={css.hint}>{t('allowPrivateNetworkHint')}</p>
            </div>
            <Switch
              checked={state.allowPrivateNetwork}
              disabled={disabled}
              label={t('allowPrivateNetwork')}
              describedBy={privateHintId}
              onChange={props.setAllowPrivateNetwork}
            />
          </div>
          <div className={css.toggleRow}>
            <div className={css.toggleCopy}>
              <span className={css.toggleLabel}>{t('stealth')}</span>
              <p id={stealthHintId} className={css.hint}>{t('stealthHint')}</p>
            </div>
            <Switch
              checked={state.stealth}
              disabled={disabled}
              label={t('stealth')}
              describedBy={stealthHintId}
              onChange={props.setStealth}
            />
          </div>
        </div>
      </section>
    </SettingsForm>
  )
}
