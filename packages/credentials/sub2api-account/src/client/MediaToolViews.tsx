/** Inline chat tool cards for generated images and MiniMax H3 videos. */
import { useCallback, useState } from 'react'
import { fileMediaUrl } from '@deepseek-ai/dsh-util-workspace-path'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  Button, IconPlayOutlineMedium, IconSparkleRegular, ImageLightbox, StateDot, TextShimmer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './MediaToolViews.module.css'

/** Host file download action injected into media tool cards. */
export interface MediaToolInjected {
  downloadMedia: (url: string, name: string, mediaType?: string) => Promise<void>
}

/** Combined props for the `generate_image` and `generate_video` toolview slots. */
export type MediaToolViewProps = PropsRuntime<'tool.call.toolview'>
  & PropsLocale<'sub2api.account'>
  & InjectFace<MediaToolInjected>

interface ImageMetaFile {
  path: string
  relativePath: string
  mime: string
  bytes: number
  revisedPrompt?: string
}

interface ImageToolMeta {
  kind: 'sub2api-image'
  groupId: string
  model: string
  taskId?: string
  files: ImageMetaFile[]
}

interface VideoToolMeta {
  kind: 'sub2api-video'
  groupId: string
  model: string
  taskId: string
  path: string
  relativePath: string
  bytes: number
  duration: number
  resolution: string
  ratio: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRawArgs(props: MediaToolViewProps): Record<string, unknown> {
  if (props.phase === 'preparing') return {}
  const raw = props.phase === 'start' ? props.block.argsRaw : props.block.call?.argsRaw
  if (typeof raw !== 'string' || raw.length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function readErrorText(props: Extract<MediaToolViewProps, { phase: 'result' }>): string {
  const texts = props.block.content
    .filter((item): item is { type: 'text'; text: string } => item.type === 'text' && typeof item.text === 'string')
    .map(item => item.text.trim())
    .filter(Boolean)
  if (texts.length > 0) return texts.join('\n')
  return props.block.error?.reason ?? props.block.error?.code ?? ''
}

function parseImageMeta(value: unknown): ImageToolMeta | null {
  if (!isRecord(value) || value.kind !== 'sub2api-image') return null
  if (typeof value.groupId !== 'string' || typeof value.model !== 'string' || !Array.isArray(value.files)) return null
  const files: ImageMetaFile[] = []
  for (const item of value.files) {
    if (!isRecord(item) || typeof item.path !== 'string' || typeof item.relativePath !== 'string'
      || typeof item.mime !== 'string' || typeof item.bytes !== 'number') return null
    files.push({
      path: item.path,
      relativePath: item.relativePath,
      mime: item.mime,
      bytes: item.bytes,
      ...(typeof item.revisedPrompt === 'string' && item.revisedPrompt.length > 0 ? { revisedPrompt: item.revisedPrompt } : {}),
    })
  }
  return {
    kind: 'sub2api-image',
    groupId: value.groupId,
    model: value.model,
    ...(typeof value.taskId === 'string' ? { taskId: value.taskId } : {}),
    files,
  }
}

function parseVideoMeta(value: unknown): VideoToolMeta | null {
  if (!isRecord(value) || value.kind !== 'sub2api-video') return null
  if (typeof value.groupId !== 'string' || typeof value.model !== 'string' || typeof value.taskId !== 'string'
    || typeof value.path !== 'string' || typeof value.relativePath !== 'string'
    || typeof value.bytes !== 'number' || typeof value.duration !== 'number'
    || typeof value.resolution !== 'string' || typeof value.ratio !== 'string') return null
  return {
    kind: 'sub2api-video',
    groupId: value.groupId,
    model: value.model,
    taskId: value.taskId,
    path: value.path,
    relativePath: value.relativePath,
    bytes: value.bytes,
    duration: value.duration,
    resolution: value.resolution,
    ratio: value.ratio,
  }
}

function mediaUrlForPath(path: string): string | undefined {
  if (typeof document === 'undefined') return undefined
  return fileMediaUrl(document.baseURI, path)
}

function fileNameOf(path: string, fallback: string): string {
  const leaf = path.split(/[\\/]/u).at(-1)
  return leaf && leaf.length > 0 ? leaf : fallback
}

function ImageResultItem({ file, index, openFile, downloadMedia, t }: {
  file: ImageMetaFile
  index: number
  openFile: MediaToolViewProps['openFile']
  downloadMedia: MediaToolInjected['downloadMedia']
  t: MediaToolViewProps['t']
}) {
  const [failed, setFailed] = useState(false)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const closeLightbox = useCallback(() => { setLightboxOpen(false) }, [])
  const url = mediaUrlForPath(file.path)
  const alt = t('imagePreview', { index: String(index + 1) })

  return (
    <figure className={css.imageItem}>
      {url && !failed ? (
        <button
          type="button"
          className={css.imageButton}
          aria-label={t('imageEnlarge', { index: String(index + 1) })}
          onClick={() => { setLightboxOpen(true) }}
        >
          <img
            src={url}
            alt={alt}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => { setFailed(true) }}
          />
        </button>
      ) : (
        <p className={css.notice}>{t('toolMediaFileMissing')}</p>
      )}
      <figcaption className={css.footer}>
        <span className={css.meta}>{file.relativePath}</span>
        <div className={css.actions}>
          <Button size="sm" variant="ghost" onClick={() => { openFile(file.path) }}>
            {t('toolMediaOpenFile')}
          </Button>
          {url && !failed && (
            <Button size="sm" variant="outline" onClick={() => { void downloadMedia(url, fileNameOf(file.path, 'image.png'), file.mime) }}>
              {t('mediaDownload')}
            </Button>
          )}
        </div>
      </figcaption>
      {file.revisedPrompt && (
        <details className={css.revised}>
          <summary>{t('imageRevisedPrompt')}</summary>
          <p>{file.revisedPrompt}</p>
        </details>
      )}
      {lightboxOpen && url && (
        <ImageLightbox
          src={url}
          alt={alt}
          labels={{ dialog: t('imageFullPreview'), close: t('close') }}
          onClose={closeLightbox}
        />
      )}
    </figure>
  )
}

/** Inline chat card for `generate_image` tool calls.
 * @param props - Tool call stage, persisted metadata, file opener and locale bindings.
 * @returns image generation status or saved image gallery.
 */
export function GenerateImageToolView(props: MediaToolViewProps) {
  const { t, openFile, downloadMedia } = props
  const args = parseRawArgs(props)
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
  const argModel = typeof args.model === 'string' ? args.model.trim() : ''

  if (props.phase !== 'result') {
    return (
      <section className={css.card} aria-label={t('toolImageTitle')}>
        <header className={css.header}>
          <span className={css.titleGroup}>
            <span className={css.icon}><IconSparkleRegular size={14} /></span>
            <TextShimmer active><span className={css.title}>{t('toolImageRunning')}</span></TextShimmer>
          </span>
          {argModel && <span className={css.meta}>{argModel}</span>}
        </header>
        {prompt && <p className={css.prompt}>{prompt}</p>}
      </section>
    )
  }

  if (props.block.isError) {
    const detail = readErrorText(props)
    return (
      <section className={css.card} aria-label={t('toolImageTitle')}>
        <header className={css.header}>
          <span className={css.titleGroup}>
            <StateDot state="error" />
            <span className={css.title}>{t('toolImageFailed')}</span>
          </span>
          {argModel && <span className={css.meta}>{argModel}</span>}
        </header>
        {detail && <p className={css.error}>{detail}</p>}
      </section>
    )
  }

  const meta = parseImageMeta(props.block.meta)
  if (!meta) {
    const fallback = readErrorText(props)
    return (
      <section className={css.card} aria-label={t('toolImageTitle')}>
        <header className={css.header}>
          <span className={css.titleGroup}>
            <span className={css.icon}><IconSparkleRegular size={14} /></span>
            <span className={css.title}>{t('toolImageTitle')}</span>
          </span>
        </header>
        {fallback && <p className={css.notice}>{fallback}</p>}
      </section>
    )
  }

  return (
    <section className={css.card} aria-label={t('toolImageTitle')}>
      <header className={css.header}>
        <span className={css.titleGroup}>
          <span className={css.icon}><IconSparkleRegular size={14} /></span>
          <span className={css.title}>{t('toolImageDone', { count: String(meta.files.length) })}</span>
        </span>
        <span className={css.meta}>{meta.model}</span>
      </header>
      <div className={css.gallery}>
        {meta.files.map((file, index) => (
          <ImageResultItem
            key={`${file.path}-${index}`}
            file={file}
            index={index}
            openFile={openFile}
            downloadMedia={downloadMedia}
            t={t}
          />
        ))}
      </div>
    </section>
  )
}

/** Inline chat card for `generate_video` tool calls with an embedded HTML5 player.
 * @param props - Tool call stage, persisted metadata, file opener and locale bindings.
 * @returns video generation status or playable MP4 preview.
 */
export function GenerateVideoToolView(props: MediaToolViewProps) {
  const { t, openFile, downloadMedia } = props
  const [videoFailed, setVideoFailed] = useState(false)
  const args = parseRawArgs(props)
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
  const argModel = typeof args.model === 'string' ? args.model.trim() : ''

  if (props.phase !== 'result') {
    return (
      <section className={css.card} aria-label={t('toolVideoTitle')}>
        <header className={css.header}>
          <span className={css.titleGroup}>
            <span className={css.icon}><IconPlayOutlineMedium size={14} /></span>
            <TextShimmer active><span className={css.title}>{t('toolVideoRunning')}</span></TextShimmer>
          </span>
          {argModel && <span className={css.meta}>{argModel}</span>}
        </header>
        {prompt && <p className={css.prompt}>{prompt}</p>}
      </section>
    )
  }

  if (props.block.isError) {
    const detail = readErrorText(props)
    return (
      <section className={css.card} aria-label={t('toolVideoTitle')}>
        <header className={css.header}>
          <span className={css.titleGroup}>
            <StateDot state="error" />
            <span className={css.title}>{t('toolVideoFailed')}</span>
          </span>
          {argModel && <span className={css.meta}>{argModel}</span>}
        </header>
        {detail && <p className={css.error}>{detail}</p>}
      </section>
    )
  }

  const meta = parseVideoMeta(props.block.meta)
  if (!meta) {
    const fallback = readErrorText(props)
    return (
      <section className={css.card} aria-label={t('toolVideoTitle')}>
        <header className={css.header}>
          <span className={css.titleGroup}>
            <span className={css.icon}><IconPlayOutlineMedium size={14} /></span>
            <span className={css.title}>{t('toolVideoTitle')}</span>
          </span>
        </header>
        {fallback && <p className={css.notice}>{fallback}</p>}
      </section>
    )
  }

  const videoUrl = mediaUrlForPath(meta.path)
  const specs = t('toolMediaSpecs', {
    resolution: meta.resolution,
    ratio: meta.ratio,
    duration: String(meta.duration),
  })

  return (
    <section className={css.card} aria-label={t('toolVideoTitle')}>
      <header className={css.header}>
        <span className={css.titleGroup}>
          <span className={css.icon}><IconPlayOutlineMedium size={14} /></span>
          <span className={css.title}>{t('toolVideoDone')}</span>
        </span>
        <span className={css.meta}>{meta.model} · {specs}</span>
      </header>
      <div className={css.videoFrame}>
        {videoUrl && !videoFailed ? (
          <video
            className={css.video}
            controls
            preload="metadata"
            src={videoUrl}
            aria-label={meta.model}
            onError={() => { setVideoFailed(true) }}
          />
        ) : (
          <p className={css.notice}>{t('toolMediaFileMissing')}</p>
        )}
        <div className={css.footer}>
          <span className={css.meta}>{meta.relativePath} · {t('toolMediaTaskId', { id: meta.taskId })}</span>
          <div className={css.actions}>
            <Button size="sm" variant="ghost" onClick={() => { openFile(meta.path) }}>
              {t('toolMediaOpenFile')}
            </Button>
            {videoUrl && !videoFailed && (
              <Button size="sm" variant="outline" onClick={() => { void downloadMedia(videoUrl, fileNameOf(meta.path, `${meta.taskId}.mp4`), 'video/mp4') }}>
                {t('mediaDownload')}
              </Button>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
