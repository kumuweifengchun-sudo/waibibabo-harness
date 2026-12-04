/** Turn changes use a compact single-file card or a header with a folded file list. */
import { useEffect, useId, useRef, useState } from 'react'
import { resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import {
  FileTypeIcon, HoverCard, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular,
  IconRefreshOutlineRegular, Tooltip, formatCompactNumber, formatGroupedNumber,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { changesDiffUrl, changesRevertUrl, type ChangesSummary } from '../changes.ts'
import type { ChangesRevertPhase } from './changes-revert.ts'
import type { DeliverablesInjected } from './Deliverables.tsx'
import { FileDiff } from './FileDiff.tsx'
import diffCss from './FileDiff.module.css'
import { basename } from './turn-deliverables.ts'
import type { NS } from './locales.ts'
import css from './ChangedFiles.module.css'

type PreviewProps = Pick<InjectFace<DeliverablesInjected>, 'useChangesDiff' | 'loadChangesDiff'>
  & Pick<SessionStandardProps, 'sessionId'>

type RevertProps = {
  useChangesRevert?: InjectFace<DeliverablesInjected>['useChangesRevert'] | undefined
  revertChanges?: InjectFace<DeliverablesInjected>['revertChanges'] | undefined
}

const EMPTY_REVERT_STATE: Record<string, ChangesRevertPhase | undefined> = {}

/** Rows shown before the fold; the design's summary height for a closing message. */
const COLLAPSED_ROWS = 4

/** Added and deleted line counts in the card's colors. */
function Counts({ added, deleted, t }: { added: number; deleted: number } & PropsLocale<typeof NS>) {
  return <>
    <span className={css.added} title={added >= 1_000 ? t('changes.added', { count: formatGroupedNumber(added) }) : undefined}>
      {t('changes.added', { count: formatCompactNumber(added) })}
    </span>
    <span className={css.deleted} title={deleted >= 1_000 ? t('changes.deleted', { count: formatGroupedNumber(deleted) }) : undefined}>
      {t('changes.deleted', { count: formatCompactNumber(deleted) })}
    </span>
  </>
}

/**
 * Render one turn's changed files. The header opens the turn's review in the
 * right Sidebar on its first file. A single file uses only the header; it and
 * multi-file rows preview their comparison after a 500ms hover.
 * @param props - the recorded summary, the review opener, and localized copy.
 * @returns the card.
 */
export function ChangedFiles({
  changes, openReview, t, sessionId, useChangesDiff, loadChangesDiff, useChangesRevert, revertChanges,
}: {
  /** The served summary with the sequence of the event that announced it. */
  changes: Pick<ChangesSummary, 'cwd' | 'files' | 'total' | 'added' | 'deleted'> & { seq: number }
  /** Open the turn's review on the file at an original summary index. */
  openReview: (index: number) => void
} & PropsLocale<typeof NS> & PreviewProps & RevertProps) {
  const cardRef = useRef<HTMLDivElement>(null)
  const pathDescriptionId = useId()
  const [expanded, setExpanded] = useState(false)
  const revertStates = useChangesRevert?.(value => value) ?? EMPTY_REVERT_STATE
  const singleFile = changes.total === 1 ? changes.files[0] : undefined
  const foldable = changes.files.length > COLLAPSED_ROWS
  const rows = foldable && !expanded ? changes.files.slice(0, COLLAPSED_ROWS) : changes.files
  const turnRevertPhase = singleFile === undefined
    ? revertStates[changesRevertUrl(sessionId, changes.seq)]
    : revertStates[changesRevertUrl(sessionId, changes.seq, 0)] ?? revertStates[changesRevertUrl(sessionId, changes.seq)]
  const allRowsReverted = changes.files.length > 0 && changes.files.every((_, at) =>
    revertStates[changesRevertUrl(sessionId, changes.seq, at)] === 'reverted')
  const headerReverted = turnRevertPhase === 'reverted' || allRowsReverted
  const headerReverting = turnRevertPhase === 'reverting'
  const headerRevertFailed = turnRevertPhase === 'error'
  const headerButton = <button type="button" className={css.headerMain}
    aria-label={singleFile === undefined ? t('changes.openReview') : t('changes.viewDiff', { name: singleFile.display })}
    aria-describedby={singleFile === undefined ? undefined : pathDescriptionId}
    onClick={() => { openReview(0) }}>
    <span className={css.tile}>
      {singleFile === undefined ? <FileTypeIcon kind="code" size={20} /> : <FileTypeIcon path={singleFile.path} size={20} />}
    </span>
    <span className={css.titles}>
      <span className={css.title}>{singleFile === undefined
        ? t('changes.title', { count: String(changes.total) })
        : t('changes.singleTitle', { name: basename(singleFile.path) })}</span>
      <span className={css.stat}>
        <span className={css.statCounts}>{singleFile?.binary === true ? t('changes.binary')
          : singleFile?.oversized === true ? t('changes.oversized')
            : <Counts t={t} added={changes.added} deleted={changes.deleted} />}</span>
        <span className={css.previewHint}>{t('presented.preview')}</span>
      </span>
    </span>
  </button>
  const headerRevertControl = revertChanges === undefined ? null : (
    <Tooltip
      label={headerReverted
        ? t('changes.reverted')
        : headerRevertFailed
          ? t('changes.revertFailed')
          : singleFile === undefined ? t('changes.revertAll') : t('changes.revertFile', { name: singleFile.display })}
      side="top"
      delayMs={400}
      portal
    >
      <button
        type="button"
        className={css.revertAllButton}
        data-revert-state={headerReverted ? 'reverted' : headerRevertFailed ? 'error' : headerReverting ? 'reverting' : 'idle'}
        aria-label={singleFile === undefined ? t('changes.revertAll') : t('changes.revertFile', { name: singleFile.display })}
        disabled={headerReverting || headerReverted}
        onClick={() => {
          if (singleFile === undefined) void revertChanges(sessionId, changes.seq, undefined, changes.files.length)
          else void revertChanges(sessionId, changes.seq, 0)
        }}
      >
        {headerReverted
          ? <IconCheckOutlineRegular size={13} />
          : <IconRefreshOutlineRegular size={13} />}
        <span>{headerReverted
          ? t('changes.reverted')
          : headerReverting
            ? t('changes.reverting')
            : headerRevertFailed
              ? t('changes.revertRetry')
              : singleFile === undefined ? t('changes.revertAllShort') : t('changes.revertShort')}</span>
      </button>
    </Tooltip>
  )
  return <div ref={cardRef} className={css.card} data-changed-files data-single={singleFile !== undefined || undefined}>
    <div className={css.header}>
      {singleFile === undefined ? headerButton : <>
        <HoverCard variant="preview" widthAnchorRef={cardRef} openDelayMs={500} anchor={headerButton}
          content={<ChangedFilePreview sessionId={sessionId} seq={changes.seq} index={0}
            display={resolveWorkspacePath(changes.cwd, singleFile.path)} useChangesDiff={useChangesDiff}
            loadChangesDiff={loadChangesDiff} t={t} />} />
        <span id={pathDescriptionId} hidden>{resolveWorkspacePath(changes.cwd, singleFile.path)}</span>
      </>}
      {headerRevertControl}
    </div>
    {singleFile === undefined && <ul className={css.list}>
      {rows.map((file, index) => {
        const fileRevertPhase = revertStates[changesRevertUrl(sessionId, changes.seq, index)]
          ?? (turnRevertPhase === 'reverted' ? 'reverted' : undefined)
        const fileReverted = fileRevertPhase === 'reverted'
        const fileReverting = fileRevertPhase === 'reverting' || headerReverting
        const fileFailed = fileRevertPhase === 'error'
        return (
          <li key={file.display} className={css.rowItem}>
            <HoverCard variant="preview" widthAnchorRef={cardRef} openDelayMs={500}
              content={<ChangedFilePreview sessionId={sessionId} seq={changes.seq} index={index}
                display={resolveWorkspacePath(changes.cwd, file.path)}
                useChangesDiff={useChangesDiff} loadChangesDiff={loadChangesDiff} t={t} />}
              anchor={<button type="button" className={css.row}
                aria-label={t('changes.viewDiff', { name: file.display })}
                aria-describedby={`${pathDescriptionId}-${index}`}
                onClick={() => { openReview(index) }}>
                <span className={css.path}>{file.display}</span>
                <span className={css.counts}>
                  {file.binary === true ? t('changes.binary')
                    : file.oversized === true ? t('changes.oversized')
                      : <Counts t={t} added={file.added} deleted={file.deleted} />}
                </span>
              </button>} />
            {revertChanges !== undefined && (
              <Tooltip
                label={fileReverted
                  ? t('changes.reverted')
                  : fileFailed
                    ? t('changes.revertFailed')
                    : t('changes.revertFile', { name: file.display })}
                side="top"
                delayMs={400}
                portal
              >
                <button
                  type="button"
                  className={css.rowRevert}
                  data-revert-state={fileReverted ? 'reverted' : fileFailed ? 'error' : fileReverting ? 'reverting' : 'idle'}
                  aria-label={t('changes.revertFile', { name: file.display })}
                  disabled={fileReverting || fileReverted || file.oversized === true}
                  onClick={() => { void revertChanges(sessionId, changes.seq, index) }}
                >
                  {fileReverted
                    ? <IconCheckOutlineRegular size={12} />
                    : <IconRefreshOutlineRegular size={12} />}
                </button>
              </Tooltip>
            )}
            <span id={`${pathDescriptionId}-${index}`} hidden>{resolveWorkspacePath(changes.cwd, file.path)}</span>
          </li>
        )
      })}
    </ul>}
    {foldable && <button type="button" className={css.toggle}
      aria-expanded={expanded}
      aria-label={t(expanded ? 'changes.collapseAria' : 'changes.expandAria', { count: String(changes.files.length) })}
      onClick={() => { setExpanded(value => !value) }}>
      <span>{t(expanded ? 'changes.collapse' : 'changes.all', { count: String(changes.files.length) })}</span>
      {expanded ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
    </button>}
  </div>
}

/** Mounted only while its hover card is open, so passing over a row does not read a comparison. */
function ChangedFilePreview({ sessionId, seq, index, display, useChangesDiff, loadChangesDiff, t }: PreviewProps & {
  seq: number
  index: number
  display: string
} & PropsLocale<typeof NS>) {
  const state = useChangesDiff(value => value[changesDiffUrl(sessionId, seq, index)])
  useEffect(() => {
    if (state === undefined) void loadChangesDiff(sessionId, seq, index)
  }, [state, sessionId, seq, index, loadChangesDiff])
  return <div className={`${diffCss.root} ${css.preview}`} data-changes-hover-preview>
    <div className={diffCss.header}><span className={css.previewPath} data-changes-preview-path>{display}</span></div>
    <FileDiff state={state} split={false} wrap={false} t={t} retry={() => { void loadChangesDiff(sessionId, seq, index) }} />
  </div>
}
