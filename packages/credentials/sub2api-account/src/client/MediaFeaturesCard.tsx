/** General Settings toggles for WSS image and video generation capabilities. */
import { useId } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountInjected } from './AccountSection.tsx'
import css from './MediaFeaturesCard.module.css'

/** Props supplied by `settings.general.item` for WSS media feature switches. */
export type MediaFeaturesCardProps = PropsRuntime<'settings.general.item'>
  & PropsLocale<'sub2api.account'>
  & InjectFace<Pick<AccountInjected, 'hooks' | 'setMediaFeatures'>>

/** Render switches to enable or disable WSS image and video generation (both enabled by default).
 * @param props - Reactive account snapshot, toggle action, and localized strings.
 * @returns the media-feature settings card.
 */
export function MediaFeaturesCard({ t, useAccount, setMediaFeatures }: MediaFeaturesCardProps) {
  const snapshot = useAccount(value => value)
  const baseId = useId()
  const features = snapshot.view?.mediaFeatures
  const imageEnabled = features?.imageGenerationEnabled ?? true
  const videoEnabled = features?.videoGenerationEnabled ?? true
  const disabled = snapshot.busy || snapshot.view === undefined
  const titleId = `${baseId}-title`
  const imageDescId = `${baseId}-image-desc`
  const videoDescId = `${baseId}-video-desc`

  return (
    <section className={css.card} aria-labelledby={titleId}>
      <h4 id={titleId} className={css.heading}>{t('mediaFeaturesTitle')}</h4>
      <div className={css.list}>
        <div className={css.row}>
          <div className={css.copy}>
            <span className={css.label}>{t('mediaFeaturesImageLabel')}</span>
            <p id={imageDescId} className={css.description}>{t('mediaFeaturesImageDesc')}</p>
          </div>
          <Switch
            checked={imageEnabled}
            disabled={disabled}
            label={t('mediaFeaturesImageLabel')}
            describedBy={imageDescId}
            onChange={(checked) => {
              void setMediaFeatures({ imageGenerationEnabled: checked, videoGenerationEnabled: videoEnabled })
            }}
          />
        </div>
        <div className={css.row}>
          <div className={css.copy}>
            <span className={css.label}>{t('mediaFeaturesVideoLabel')}</span>
            <p id={videoDescId} className={css.description}>{t('mediaFeaturesVideoDesc')}</p>
          </div>
          <Switch
            checked={videoEnabled}
            disabled={disabled}
            label={t('mediaFeaturesVideoLabel')}
            describedBy={videoDescId}
            onChange={(checked) => {
              void setMediaFeatures({ imageGenerationEnabled: imageEnabled, videoGenerationEnabled: checked })
            }}
          />
        </div>
      </div>
    </section>
  )
}
