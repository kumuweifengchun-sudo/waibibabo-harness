/** Recoverable media receipts and polling scoped to their visible panel. */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MediaProgress, MediaTask } from '../platform-types.ts'
import type { AccountFailure } from '../types.ts'
import type { ImageSaveState } from './platform-state.ts'
import { PlatformNotice, type PlatformProps } from './PlatformCommon.tsx'
import styles from './ImagePanel.module.css'
import css from './Platform.module.css'

/** Render the requested media history.
 * @param props - Media kind and account-bound operations.
 * @returns retained tasks for this panel.
 */
export function MediaTasks({ kind, media, usePlatform, useAccount, t, hideEmpty }: PlatformProps & { kind: MediaTask['kind']; hideEmpty?: boolean }) {
  const state = usePlatform(value => value)
  const interval = useAccount(value => value.view?.mediaPollIntervalMs)
  const [limit, setLimit] = useState(10)
  useEffect(() => { void media?.load() }, [media])
  if (!media) return null
  const tasks = state.mediaTasks.filter(task => task.kind === kind)
  if (hideEmpty && !tasks.length && !state.errors.mediaTasks) return null
  return <section className={styles.taskList} aria-label={t('mediaTasks')}>
    <header className={styles.sectionHead}><h3>{t('mediaTasks')}</h3>
      <Button size="sm" variant="ghost" disabled={state.loading.mediaTasks} onClick={() => { void media.load() }}>{t('mediaRefresh')}</Button>
    </header>
    <PlatformNotice loading={state.loading.mediaTasks} error={state.errors.mediaTasks} t={t} />
    {!tasks.length && !state.loading.mediaTasks && !state.errors.mediaTasks && <p className={css.muted}>{t('mediaNoTasks')}</p>}
    {tasks.slice(0, limit).map(task => <TaskRow key={task.key} task={task} interval={interval} media={media} t={t}
      saved={!state.unsavedTasks.includes(task.key)} updating={state.loading.mediaTasks} />)}
    {tasks.length > limit && <Button variant="outline" onClick={() => { setLimit(limit + 10) }}>{t('mediaMore')}</Button>}
  </section>
}

function TaskRow({ task, media, interval, saved, updating, t }: Pick<PlatformProps, 't'> & {
  task: MediaTask
  media: NonNullable<PlatformProps['media']>
  interval: number | undefined
  saved: boolean
  updating: boolean
}) {
  const [progress, setProgress] = useState<MediaProgress>({ status: 'pending' })
  const [error, setError] = useState<AccountFailure | null>(null)
  const [attempt, retry] = useState(0)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function poll() {
      const result = await media.poll(task.key, controller.signal)
      if (controller.signal.aborted) return
      if (!result.ok) { setError(result.error); return }
      setError(null)
      setProgress(result.data)
      if (result.data.status === 'pending' && interval !== undefined) timer = setTimeout(() => { void poll() }, interval)
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [media, interval, task.key, attempt])
  const status = { pending: 'mediaPending', completed: 'mediaCompleted', failed: 'mediaFailed', cancelled: 'mediaCancelled' } as const
  return <article className={styles.task}>
    <header className={styles.sectionHead}><strong>{task.model}</strong><span role="status">{t(status[progress.status])}</span></header>
    <small className={css.metadata}>{new Date(task.createdAt).toLocaleString()} · {task.id}</small>
    {!saved && <p role="alert">{t('mediaUnsaved')}</p>}
    {confirm && progress.status === 'pending' && <p>{t('mediaForgetPending')}</p>}
    <PlatformNotice loading={false} error={error} t={t} />
    {progress.status === 'completed' && progress.urls.map((url, i) =>
      <MediaOutput key={`${i}-${url}`} task={task} index={i} url={url} media={media} t={t} />)}
    <div className={styles.imageActions}>
      {(error || progress.status === 'pending') && <Button variant="outline" size="sm" onClick={() => { retry(value => value + 1) }}>{t('mediaCheck')}</Button>}
      <Button variant="ghost" size="sm" disabled={updating} onClick={() => {
        if (confirm) void media.forget(task.key)
        else setConfirm(true)
      }}>{t(confirm ? 'mediaConfirmForget' : 'mediaForget')}</Button>
      {confirm && <Button variant="ghost" size="sm" onClick={() => { setConfirm(false) }}>{t('cancel')}</Button>}
    </div>
  </article>
}

function MediaOutput({ task, url, index, media, t }: Pick<PlatformProps, 't'> & {
  task: MediaTask
  url: string
  index: number
  media: NonNullable<PlatformProps['media']>
}) {
  const [save, setSave] = useState<ImageSaveState>()
  const downloadStatus = { saved: 'mediaSaved', requested: 'imageDownloadRequested', failed: 'mediaDownloadFailed', cancelled: 'imageDownloadCancelled' } as const
  const extension = /\.(png|jpe?g|webp)$/iu.exec(new URL(url).pathname)?.[1] ?? 'png'
  const name = task.kind === 'video' ? task.id + '.mp4' : `${task.id}-${index + 1}.${extension}`
  const download = async () => {
    setSave({ status: 'saving' })
    setSave(await media.download(url, name, task.kind))
  }
  return <div className={styles.mediaOutput}>
    {task.kind === 'video' ? <video controls preload="none" src={url} aria-label={task.model} />
      : <img src={url} alt={t('imagePreview', { index: String(index + 1) })} loading="lazy" referrerPolicy="no-referrer" />}
    <div className={styles.imageActions}>
      <Button size="sm" variant="outline" disabled={save?.status === 'saving'} onClick={() => { void download() }}>
        {t(save?.status === 'saving' ? 'imageDownloading' : 'mediaDownload')}</Button>
      {save && save.status !== 'saving' && <span role="status">{save.path ?? t(downloadStatus[save.status])}</span>}
    </div>
  </div>
}
