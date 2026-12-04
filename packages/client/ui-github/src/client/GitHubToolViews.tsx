/** Inline chat tool cards for GitHub clone, push, and release model tools. */
import { StateDot, Tag, TextShimmer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import css from './GitHub.module.css'

/** Combined props for GitHub `tool.call.toolview` slots. */
export type GitHubToolViewProps = PropsRuntime<'tool.call.toolview'> & PropsLocale<'github.ui'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseRawArgs(props: GitHubToolViewProps): Record<string, unknown> {
  if (props.phase === 'preparing') return {}
  const raw = props.phase === 'start' ? props.block.argsRaw : props.block.call?.argsRaw
  if (typeof raw !== 'string' || raw.length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch (_invalidJson) {
    return {}
  }
}

function readErrorText(props: Extract<GitHubToolViewProps, { phase: 'result' }>): string {
  const texts = props.block.content
    .filter((item): item is { type: 'text'; text: string } => item.type === 'text' && typeof item.text === 'string')
    .map(item => item.text.trim())
    .filter(Boolean)
  if (texts.length > 0) return texts.join('\n')
  return props.block.error?.reason ?? props.block.error?.code ?? ''
}

/**
 * Render an inline card for `github_clone_repo`.
 * @param props - toolview runtime props and locale helper.
 * @returns clone status/result card.
 */
export function GitHubCloneToolView(props: GitHubToolViewProps) {
  const { t } = props
  const args = parseRawArgs(props)
  const fallbackRepo = typeof args.owner === 'string' && typeof args.repo === 'string'
    ? `${args.owner}/${args.repo}`
    : 'repository'

  if (props.phase !== 'result') {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="ongoing" />
          <TextShimmer>{t('toolCloning', { repo: fallbackRepo })}</TextShimmer>
        </div>
      </div>
    )
  }

  if (props.block.isError) {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="error" />
          <span>{t('toolFailed')}</span>
        </div>
        <div className={css.muted}>{readErrorText(props)}</div>
      </div>
    )
  }

  const meta = isRecord(props.block.meta) ? props.block.meta : null
  const fullName = typeof meta?.fullName === 'string' ? meta.fullName : fallbackRepo
  const localPath = typeof meta?.localPath === 'string' ? meta.localPath : ''

  return (
    <div className={css.toolCard}>
      <div className={css.toolHeader}>
        <StateDot state="done" />
        <span>{t('toolCloned', { repo: fullName })}</span>
      </div>
      {localPath && <div className={css.muted}>{localPath}</div>}
    </div>
  )
}

/**
 * Render an inline card for `github_push`.
 * @param props - toolview runtime props and locale helper.
 * @returns push status/result card.
 */
export function GitHubPushToolView(props: GitHubToolViewProps) {
  const { t } = props

  if (props.phase !== 'result') {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="ongoing" />
          <TextShimmer>{t('toolPushing')}</TextShimmer>
        </div>
      </div>
    )
  }

  if (props.block.isError) {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="error" />
          <span>{t('toolFailed')}</span>
        </div>
        <div className={css.muted}>{readErrorText(props)}</div>
      </div>
    )
  }

  const meta = isRecord(props.block.meta) ? props.block.meta : null
  const fullName = typeof meta?.fullName === 'string' ? meta.fullName : 'GitHub'
  const branch = typeof meta?.branch === 'string' ? meta.branch : ''
  const summary = typeof meta?.summary === 'string' ? meta.summary : ''

  return (
    <div className={css.toolCard}>
      <div className={css.toolHeader}>
        <StateDot state="done" />
        <span>{t('toolPushed', { branch, repo: fullName })}</span>
      </div>
      {summary && <div className={css.muted}>{summary}</div>}
    </div>
  )
}

/**
 * Render an inline card for `github_create_release`.
 * @param props - toolview runtime props and locale helper.
 * @returns release publish status/result card.
 */
export function GitHubReleaseToolView(props: GitHubToolViewProps) {
  const { t } = props
  const args = parseRawArgs(props)
  const fallbackTag = typeof args.tag_name === 'string' ? args.tag_name : ''

  if (props.phase !== 'result') {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="ongoing" />
          <TextShimmer>{t('toolReleasing', { tag: fallbackTag })}</TextShimmer>
        </div>
      </div>
    )
  }

  if (props.block.isError) {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="error" />
          <span>{t('toolFailed')}</span>
        </div>
        <div className={css.muted}>{readErrorText(props)}</div>
      </div>
    )
  }

  const meta = isRecord(props.block.meta) ? props.block.meta : null
  const fullName = typeof meta?.fullName === 'string' ? meta.fullName : 'GitHub'
  const tagName = typeof meta?.tagName === 'string' ? meta.tagName : fallbackTag
  const htmlUrl = typeof meta?.htmlUrl === 'string' ? meta.htmlUrl : ''
  const draft = meta?.draft === true
  const prerelease = meta?.prerelease === true

  return (
    <div className={css.toolCard}>
      <div className={css.toolHeader}>
        <StateDot state="done" />
        <span>{t('toolReleased', { tag: tagName, repo: fullName })}</span>
        {draft && <Tag tone="warning">{t('releaseDraft')}</Tag>}
        {prerelease && <Tag tone="info">{t('releasePrerelease')}</Tag>}
      </div>
      {htmlUrl && (
        <a className={css.toolLink} href={htmlUrl} target="_blank" rel="noopener noreferrer">
          {htmlUrl}
        </a>
      )}
    </div>
  )
}

/**
 * Render an inline card for `github_dispatch_workflow`.
 * @param props - toolview runtime props and locale helper.
 * @returns workflow dispatch status/result card.
 */
export function GitHubWorkflowDispatchToolView(props: GitHubToolViewProps) {
  const { t } = props
  const args = parseRawArgs(props)
  const fallbackWorkflow = typeof args.workflow_id === 'string' ? args.workflow_id : 'workflow'

  if (props.phase !== 'result') {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="ongoing" />
          <TextShimmer>{t('toolDispatching', { workflow: fallbackWorkflow })}</TextShimmer>
        </div>
      </div>
    )
  }

  if (props.block.isError) {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="error" />
          <span>{t('toolFailed')}</span>
        </div>
        <div className={css.muted}>{readErrorText(props)}</div>
      </div>
    )
  }

  const meta = isRecord(props.block.meta) ? props.block.meta : null
  const fullName = typeof meta?.fullName === 'string' ? meta.fullName : 'GitHub'
  const workflowId = typeof meta?.workflowId === 'string' ? meta.workflowId : fallbackWorkflow
  const ref = typeof meta?.ref === 'string' ? meta.ref : ''

  return (
    <div className={css.toolCard}>
      <div className={css.toolHeader}>
        <StateDot state="done" />
        <span>{t('toolDispatched', { workflow: workflowId, repo: fullName, ref })}</span>
      </div>
    </div>
  )
}

/**
 * Render an inline card for `github_download_artifact`.
 * @param props - toolview runtime props and locale helper.
 * @returns artifact download status/result card.
 */
export function GitHubArtifactDownloadToolView(props: GitHubToolViewProps) {
  const { t } = props

  if (props.phase !== 'result') {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="ongoing" />
          <TextShimmer>{t('toolDownloadingArtifact')}</TextShimmer>
        </div>
      </div>
    )
  }

  if (props.block.isError) {
    return (
      <div className={css.toolCard}>
        <div className={css.toolHeader}>
          <StateDot state="error" />
          <span>{t('toolFailed')}</span>
        </div>
        <div className={css.muted}>{readErrorText(props)}</div>
      </div>
    )
  }

  const meta = isRecord(props.block.meta) ? props.block.meta : null
  const name = typeof meta?.name === 'string' ? meta.name : 'artifact'
  const targetPath = typeof meta?.extractedDir === 'string'
    ? meta.extractedDir
    : (typeof meta?.zipPath === 'string' ? meta.zipPath : '')

  return (
    <div className={css.toolCard}>
      <div className={css.toolHeader}>
        <StateDot state="done" />
        <span>{t('toolDownloadedArtifact', { name })}</span>
      </div>
      {targetPath && <div className={css.muted}>{targetPath}</div>}
    </div>
  )
}
