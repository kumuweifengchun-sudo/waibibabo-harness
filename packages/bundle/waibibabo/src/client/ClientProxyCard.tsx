/** WSS client HTTP proxy configuration card for General Settings and Sign-in/Account views. @module */

import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-sub2api-account/client'
import { useEffect, useId, useRef } from 'react'
import { Button, Input, Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PROXY_LOCALE_NS } from './proxy-locales.ts'
import type { ClientProxyCardInjected } from './proxy-controller.ts'
import css from './ClientProxyCard.module.css'

/** Props supplied by either `settings.general.item` or `sub2api.account.network`. */
export type ClientProxyCardProps =
  (PropsRuntime<'settings.general.item'> | PropsRuntime<'sub2api.account.network'>)
  & PropsLocale<typeof PROXY_LOCALE_NS>
  & InjectFace<ClientProxyCardInjected>

/**
 * Render the WSS client HTTP proxy card (toggle + IP default `127.0.0.1` + port default `7897`).
 * @param props - localized copy, reactive proxy form snapshot, and staged edit actions.
 * @returns the proxy configuration card, or null while settings are unavailable.
 */
export function ClientProxyCard(props: ClientProxyCardProps) {
  const { t } = props
  const state = props.useClientProxy(snapshot => snapshot)
  const baseId = useId()
  const discardRef = useRef(props.discard)
  discardRef.current = props.discard
  useEffect(() => () => { discardRef.current() }, [])

  if (!state.available) return null
  const disabled = !state.writable || state.saving
  const saveBlocked = disabled || !state.dirty || state.invalid
  const descriptionId = `${baseId}-desc`
  const hostId = `${baseId}-host`
  const portId = `${baseId}-port`

  return (
    <form
      className={css.card}
      aria-labelledby={`${baseId}-title`}
      onSubmit={(event) => {
        event.preventDefault()
        if (!saveBlocked) props.save()
      }}
    >
      <div className={css.header}>
        <div className={css.copy}>
          <h4 id={`${baseId}-title`} className={css.title}>{t('title')}</h4>
          <p id={descriptionId} className={css.description}>{t('description')}</p>
        </div>
        <Switch
          checked={state.proxyEnabled}
          disabled={disabled}
          label={t('title')}
          describedBy={descriptionId}
          onChange={props.setEnabled}
        />
      </div>
      {!state.writable && <p className={css.status} role="status">{t('readOnly')}</p>}
      {state.proxyEnabled && (
        <div className={css.fields}>
          <div className={css.field}>
            <label htmlFor={hostId} className={css.label}>{t('hostLabel')}</label>
            <Input
              id={hostId}
              value={state.proxyHost}
              placeholder={t('hostPlaceholder')}
              disabled={disabled}
              aria-invalid={state.hostInvalid || undefined}
              onChange={(event) => { props.editHost(event.target.value) }}
            />
            {state.hostInvalid && <p className={css.error} role="alert">{t('invalidHost')}</p>}
          </div>
          <div className={css.field}>
            <label htmlFor={portId} className={css.label}>{t('portLabel')}</label>
            <Input
              id={portId}
              inputMode="numeric"
              value={state.proxyPort}
              placeholder={t('portPlaceholder')}
              disabled={disabled}
              aria-invalid={state.portInvalid || undefined}
              onChange={(event) => { props.editPort(event.target.value) }}
            />
            {state.portInvalid && <p className={css.error} role="alert">{t('invalidPort')}</p>}
          </div>
        </div>
      )}
      <div className={css.footer}>
        {state.failed ? (
          <p className={css.error} role="alert">{t('saveFailed')}</p>
        ) : state.saved ? (
          <p className={css.status} role="status">{t('saved')}</p>
        ) : state.effectiveUrl !== undefined ? (
          <p className={css.status}>{t('effectiveUrl', { url: state.effectiveUrl })}</p>
        ) : (
          <span />
        )}
        {(state.dirty || state.saving) && (
          <Button type="submit" variant="primary" size="sm" disabled={saveBlocked}>
            {state.saving ? t('saving') : t('save')}
          </Button>
        )}
      </div>
    </form>
  )
}
