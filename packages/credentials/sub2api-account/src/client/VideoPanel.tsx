/** MiniMax H3 submission and resumable video tasks. */
import { useEffect, useId, useState } from 'react'
import { Button, IconPlayOutlineMedium, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { resolutionsForVideo, videoResolutions } from '../media-models.ts'
import type { AccountFailure, Sub2apiGroupId } from '../types.ts'
import { PlatformHelp, PlatformLogin, PlatformNotice, type PlatformProps } from './PlatformCommon.tsx'
import { MediaTasks } from './MediaTasks.tsx'
import styles from './ImagePanel.module.css'
import css from './Platform.module.css'

/** Render the video navigation icon.
 * @param props - Sidebar icon sizing.
 * @returns the video workspace icon.
 */
export function VideoPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>) { return <IconPlayOutlineMedium size={size} /> }

/** Open video generation for the current account.
 * @param props - Authorized platform state.
 * @returns the video form and task history or the login entry.
 */
export function VideoPanel(props: PlatformProps) {
  const account = props.useAccount(value => value.view)
  if (account?.mediaFeatures?.videoGenerationEnabled === false) {
    return <div className={css.page}><section className={styles.page}><p className={css.muted}>{props.t('mediaFeatureVideoDisabled')}</p></section></div>
  }
  return account?.status === 'signed-in' ? <VideoWorkspace key={account.profile?.id} {...props} /> : <PlatformLogin {...props} />
}

function VideoWorkspace(props: PlatformProps) {
  const { t, media } = props
  const groups = props.useAccount(value => value.view?.groups)?.filter(group => group.videoGeneration) ?? []
  const [selected, select] = useState<Sub2apiGroupId>()
  const group = groups.find(item => item.id === selected) ?? groups[0]
  return <div className={css.page}><section className={styles.page}>
    <header className={styles.pageHead}><h2><IconPlayOutlineMedium size={24} />{t('videoTitle')}</h2></header>
    <div className={styles.workspace}><div className={styles.composer}>
      <h3>{t('videoSettings')}</h3>
      <label className={styles.field}>{t('videoGroup')}<select value={group?.id ?? ''} disabled={!groups.length}
        onChange={(event) => { select(event.target.value as Sub2apiGroupId) }}>
        {groups.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      {group && media ? <VideoForm key={group.id} {...props} groupId={group.id} media={media} /> : <p className={css.muted}>{t('videoNoGroups')}</p>}
    </div><div className={styles.results}><MediaTasks {...props} kind="video" /></div></div>
  </section></div>
}

function VideoForm({ groupId, media, usePlatform, t }: PlatformProps & { groupId: Sub2apiGroupId; media: NonNullable<PlatformProps['media']> }) {
  const { loading, errors } = usePlatform(value => value)
  const [model, setModel] = useState<string>()
  const [models, setModels] = useState<readonly string[]>([])
  const [catalogError, setCatalogError] = useState<AccountFailure | null>(null)
  const [prompt, setPrompt] = useState('')
  const [duration, setDuration] = useState(5)
  const [resolution, setResolution] = useState('768P')
  const [ratio, setRatio] = useState('16:9')
  const [firstFrame, first] = useState('')
  const [lastFrame, last] = useState('')
  const [images, setImages] = useState('')
  const [videos, setVideos] = useState('')
  const suggestions = useId()
  const selectedModel = model ?? models[0] ?? 'MiniMax-H3'
  const resolutions = resolutionsForVideo(selectedModel)
  const selectedResolution = resolutions.includes(resolution) ? resolution : '768P'
  const busy = loading.video
  useEffect(() => {
    const controller = new AbortController()
    void media.videoModels(groupId, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      if (result.ok) setModels(result.data)
      else setCatalogError(result.error)
    })
    return () => { controller.abort() }
  }, [media, groupId])
  return <form className={styles.videoForm} onSubmit={(event) => {
    event.preventDefault()
    const lines = (value: string) => value.split(/\s+/u).filter(Boolean)
    void media.submit({ kind: 'video', input: { groupId, model: selectedModel.trim(), prompt, duration, resolution: selectedResolution, ratio,
      ...(firstFrame.trim() && { firstFrame: firstFrame.trim() }), ...(lastFrame.trim() && { lastFrame: lastFrame.trim() }),
      referenceImages: lines(images), referenceVideos: lines(videos) } })
  }}>
    <label className={styles.field}>{t('videoModel')}<input list={suggestions} required value={selectedModel}
      disabled={busy} onChange={(event) => { setModel(event.target.value) }} /></label>
    <datalist id={suggestions}>
      {(models.length ? models : Object.keys(videoResolutions)).map(id => <option key={id} value={id} />)}
    </datalist>
    <PlatformNotice loading={false} error={catalogError} t={t} />
    <label className={styles.field}>{t('videoPrompt')}<textarea required rows={4} maxLength={32000} value={prompt} disabled={busy}
      onChange={(event) => { setPrompt(event.target.value) }} /></label>
    <div className={styles.dimensions}>
      <label className={styles.field}>{t('videoDuration')}<Input className={styles.input ?? ''} required type="number" min={1} step={1}
        value={duration} disabled={busy} onChange={(event) => { setDuration(Number(event.target.value)) }} /></label>
      <label className={styles.field}>{t('videoResolution')}<select value={selectedResolution} disabled={busy} onChange={(event) => { setResolution(event.target.value) }}>
        {resolutions.map(value => <option key={value}>{value}</option>)}</select></label>
    </div>
    <label className={styles.field}>{t('videoRatio')}<select value={ratio} disabled={busy} onChange={(event) => { setRatio(event.target.value) }}>
      {['16:9', '9:16', '1:1', '4:3', '3:4'].map(value => <option key={value}>{value}</option>)}</select></label>
    <details><summary>{t('videoReferences')}</summary><div className={styles.videoForm}>
      <label className={styles.field}>{t('videoFirstFrame')}<Input type="url" value={firstFrame} disabled={busy} onChange={(event) => { first(event.target.value) }} /></label>
      <label className={styles.field}>{t('videoLastFrame')}<Input type="url" value={lastFrame} disabled={busy} onChange={(event) => { last(event.target.value) }} /></label>
      <label className={styles.field}>{t('videoReferenceImages')}<textarea value={images} disabled={busy} rows={2} onChange={(event) => { setImages(event.target.value) }} /></label>
      <label className={styles.field}>{t('videoReferenceVideos')}<textarea value={videos} disabled={busy} rows={2} onChange={(event) => { setVideos(event.target.value) }} /></label>
    </div></details>
    <div className={styles.imageActions}><Button variant="primary" type="submit" disabled={busy || !prompt.trim() || duration < 1 || !selectedModel.trim()}>
      {t(busy ? 'mediaSubmitting' : 'videoGenerate')}</Button><PlatformHelp t={t} topic={t('videoGenerate')} text={t('videoBillingHelp')} /></div>
    <PlatformNotice loading={false} error={errors.video} t={t} />
  </form>
}
