/** Settings section for GitHub OAuth Device Flow and PAT authorization. */
import { useState } from 'react'
import { Button, IconBranchOutlineMedium, Input, Tag, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { GitHubInjected } from './types.ts'
import css from './GitHub.module.css'

/** Combined props for the GitHub Settings section. */
export type GitHubSettingsSectionProps = PropsRuntime<'settings.section'>
  & PropsLocale<'github.ui'>
  & InjectFace<GitHubInjected>

/**
 * Render GitHub authorization controls inside Settings (Device Flow + PAT fallback).
 * @param props - framework-bound GitHub snapshot, locale helper, and Host actions.
 * @returns settings section content.
 */
export function GitHubSettingsSection(props: GitHubSettingsSectionProps) {
  const { useGithub, startDeviceFlow, cancelSignIn, signInWithToken, signOut, refreshProfile, openExternal, t } = props
  const { view, busy } = useGithub(snapshot => snapshot)
  const [showPatForm, setShowPatForm] = useState(false)
  const [tokenInput, setTokenInput] = useState('')

  const host = view?.host ?? 'github.com'
  const status = view?.status ?? 'signed-out'
  const pending = view?.pendingDevice ?? null
  const profile = view?.profile ?? null
  const { copied, onCopy } = useClipboardCopy(pending?.userCode ?? '')

  const onSubmitPat = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!tokenInput.trim()) return
    const next = await signInWithToken(tokenInput.trim())
    if (next?.status === 'signed-in') {
      setTokenInput('')
      setShowPatForm(false)
    }
  }

  return (
    <div className={css.section}>
      <div className={css.header}>
        <div>
          <h2>{t('settingsTitle')}</h2>
          <p className={css.muted}>{t('settingsSubtitle')}</p>
        </div>
        <Tag tone={status === 'signed-in' ? 'success' : status === 'authorizing' ? 'info' : 'neutral'}>
          {status === 'signed-in'
            ? t('statusSignedIn')
            : status === 'authorizing'
              ? t('statusAuthorizing')
              : t('statusSignedOut')}
        </Tag>
      </div>

      <div className={css.card}>
        <div className={css.metaRow}>
          <span>{t('hostLabel')}: <strong>{host}</strong></span>
          {view?.authKind && (
            <span>
              {view.authKind === 'device-flow' ? t('authMethodDevice') : t('authMethodPat')}
            </span>
          )}
        </div>

        {status === 'signed-in' && profile && (
          <>
            <div className={css.profileRow}>
              {profile.avatarUrl
                ? <img className={css.avatar} src={profile.avatarUrl} alt={profile.login} />
                : <span className={css.avatarFallback}><IconBranchOutlineMedium size={18} /></span>}
              <div className={css.identity}>
                <span className={css.identityName}>{profile.name || profile.login}</span>
                <span className={css.muted}>@{profile.login}{profile.email ? ` · ${profile.email}` : ''}</span>
              </div>
              <div className={css.actions}>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => { openExternal(profile.htmlUrl) }}>
                  {t('repoOpenBrowser')}
                </Button>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => { void refreshProfile() }}>
                  {t('refresh')}
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => { void signOut() }}>
                  {t('signOut')}
                </Button>
              </div>
            </div>
            <div className={css.metaRow}>
              <span>{t('scopesLabel')}:</span>
              {view && view.scopes.length > 0
                ? view.scopes.map(scope => <Tag key={scope} tone="neutral">{scope}</Tag>)
                : <span>{t('noScopes')}</span>}
            </div>
          </>
        )}

        {status === 'authorizing' && pending && (
          <div className={css.deviceBox}>
            <p>{t('deviceStepHint')}</p>
            <div className={css.field}>
              <label>{t('deviceCodeLabel')}</label>
              <div className={css.codeRow}>
                <span className={css.deviceCode}>{pending.userCode}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onCopy}
                >
                  {copied ? t('copied') : t('copyCode')}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => { openExternal(pending.verificationUri) }}
                >
                  {t('openGitHub')}
                </Button>
              </div>
            </div>
            <div className={css.actions}>
              <span className={css.muted}>{t('waitingApproval')}</span>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => { void cancelSignIn() }}>
                {t('cancelAuth')}
              </Button>
            </div>
          </div>
        )}

        {status === 'signed-out' && (
          <div className={css.actions}>
            {view?.deviceFlowConfigured !== false && (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  void startDeviceFlow().then((next) => {
                    if (next?.pendingDevice?.verificationUri) {
                      openExternal(next.pendingDevice.verificationUri)
                    }
                  })
                }}
              >
                {t('signInDevice')}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => { setShowPatForm(prev => !prev) }}
            >
              {t('signInPatToggle')}
            </Button>
          </div>
        )}

        {status !== 'signed-in' && showPatForm && (
          <form className={css.field} onSubmit={(event) => { void onSubmitPat(event) }}>
            <label htmlFor="github-pat-input">{t('patLabel')}</label>
            <div className={css.inputWithButton}>
              <Input
                id="github-pat-input"
                type="password"
                className={css.inputGrow ?? ''}
                value={tokenInput}
                placeholder={t('patPlaceholder')}
                disabled={busy}
                onChange={(event) => { setTokenInput(event.target.value) }}
              />
              <Button type="submit" variant="primary" size="sm" disabled={busy || tokenInput.trim().length === 0}>
                {t('patSubmit')}
              </Button>
            </div>
          </form>
        )}

        {view?.error && view.errorMessage && (
          <div className={css.bannerError} role="alert">
            {view.error === 'unknown'
              ? t('errorUnknown', { message: view.errorMessage })
              : t('errorGeneric', { message: view.errorMessage })}
          </div>
        )}
      </div>
    </div>
  )
}
