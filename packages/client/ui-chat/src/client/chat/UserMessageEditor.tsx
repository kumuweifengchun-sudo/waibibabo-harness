/**
 * Composer-styled inline editor for durable user messages: supports editing text,
 * retaining or removing prior attachments, adding new images/files via picker,
 * clipboard paste, or drag-and-drop, and `@` file/session reference completion.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEvent, ClipboardEvent, CSSProperties, DragEvent, KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { AttachmentId, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { activeAtToken } from '@deepseek-ai/dsh-file-reference/grammar'
import {
  fileExtension, fileSizeText, FileTypeIcon, IconChevronRightOutlineRegular, IconCloseFillRegular,
  IconCodeOutlineRegular, IconPaperclipOutlineRegular, IconSkillOutlineRegular, MenuSurface,
  ReferenceIconRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ChatNodeOwnerProps, ChatViewSlotProps } from '../contract/slots.ts'
import css from './UserMessageEditor.module.css'

/** One retained attachment already stored on the edited message. */
export interface EditableAttachmentItem {
  readonly attachmentId: AttachmentId
  readonly label: string
  readonly bytes: number
  readonly image?: ImageAttachmentRef
}

/** One candidate surfaced by the inline `@` / `/` completion menu. */
export interface EditReferenceCandidate {
  readonly id: string
  readonly kind: 'file' | 'directory' | 'session' | 'skill' | 'command'
  readonly label: string
  readonly description?: string
  readonly mention: string
  readonly drill: boolean
}

/** Newly added file draft owned by this editor until submit or cancel. */
interface AddedDraftAttachment {
  readonly id: string
  readonly file: File
  readonly isImage: boolean
  readonly previewUrl?: string
}

/** Active `@` or `/` completion token in the textarea. */
interface ActiveTriggerToken {
  readonly trigger: '@' | '/'
  readonly start: number
  readonly end: number
  readonly query: string
  readonly quoted: boolean
}

export interface EditedUserMessageInput {
  readonly text: string
  readonly retainedAttachmentIds: readonly AttachmentId[]
  readonly addedFiles?: readonly File[]
}

export interface UserMessageEditorProps {
  readonly initialText: string
  readonly initialAttachments: readonly EditableAttachmentItem[]
  readonly loadImage: ChatNodeOwnerProps['loadImage']
  readonly uploadAllowed: boolean
  readonly t: ChatViewSlotProps['t']
  readonly onCancel: () => void
  readonly onSubmit: (input: EditedUserMessageInput) => Promise<string | null>
  readonly searchReferences?: (
    trigger: '@' | '/',
    query: string,
    quoted: boolean,
    signal: AbortSignal,
  ) => Promise<readonly EditReferenceCandidate[]>
  readonly resolveFileMention?: (file: File, isDirectory: boolean) => { mention: string; label: string } | undefined
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

function isSupportedImageFile(file: File): boolean {
  return IMAGE_TYPES.has(file.type)
}

function revokePreview(url: string | undefined): void {
  if (url !== undefined && url.startsWith('blob:')) URL.revokeObjectURL(url)
}

function extractTransferFiles(transfer: DataTransfer): { files: File[]; directories: Set<File> } {
  const files: File[] = []
  const directories = new Set<File>()
  for (const item of transfer.items) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file === null) continue
    files.push(file)
    if (typeof item.webkitGetAsEntry === 'function' && item.webkitGetAsEntry()?.isDirectory === true) {
      directories.add(file)
    }
  }
  if (files.length === 0 && transfer.files.length > 0) {
    files.push(...transfer.files)
  }
  return { files, directories }
}

const WORD_CHAR = /[\p{L}\p{N}_]/u
const WHITESPACE = /\s/u

function slashBoundaryOk(text: string, index: number): boolean {
  if (index === 0) return true
  const prev = text.charAt(index - 1)
  if (WHITESPACE.test(prev)) return true
  if (WORD_CHAR.test(prev)) return false
  if (prev === '/') return false
  if (prev === ':' && index >= 2 && !WHITESPACE.test(text.charAt(index - 2))) return false
  return true
}

function detectTriggerToken(text: string, caret: number): ActiveTriggerToken | null {
  const active = activeAtToken(text, caret)
  if (active !== undefined) {
    return {
      trigger: '@',
      start: caret - active.prefix.length,
      end: caret,
      query: active.query,
      quoted: active.quoted,
    }
  }
  for (let i = caret - 1; i >= 0; i--) {
    const ch = text.charAt(i)
    if (WHITESPACE.test(ch)) return null
    if (ch !== '/') continue
    if (!slashBoundaryOk(text, i)) continue
    return {
      trigger: '/',
      start: i,
      end: caret,
      query: text.slice(i + 1, caret),
      quoted: false,
    }
  }
  return null
}

function insertTextAtSpan(
  value: string,
  start: number,
  end: number,
  inserted: string,
): { readonly text: string; readonly caret: number } {
  const before = value.slice(0, start)
  const after = value.slice(end)
  const text = `${before}${inserted}${after}`
  return { text, caret: before.length + inserted.length }
}

function RetainedImagePreview({
  item, loadImage,
}: {
  item: EditableAttachmentItem
  loadImage: ChatNodeOwnerProps['loadImage']
}) {
  const initial = item.image === undefined ? undefined : loadImage.peek?.(item.image)
  const [url, setUrl] = useState<string | undefined>(initial)

  useEffect(() => {
    if (item.image === undefined) return
    const peeked = loadImage.peek?.(item.image)
    if (peeked !== undefined) {
      setUrl(peeked)
      return
    }
    let active = true
    void loadImage(item.image).then((resolved) => {
      if (active) setUrl(resolved)
    }).catch(() => {
      // Missing preview falls back cleanly to the file glyph.
    })
    return () => { active = false }
  }, [item.image, loadImage])

  if (url !== undefined) return <img src={url} alt={item.label} className={css.thumbImg} />
  return <FileTypeIcon path={item.label} className={css.thumbFallbackIcon} />
}

/**
 * Composer-like inline editor rendered in place of an edited user message bubble.
 * Mirrors the bottom InputBar card material, attachment rail, `@` reference menu,
 * and circular send affordance while keeping explicit cancel and rollback notice.
 * @param props - initial message content, callbacks, and capability hooks.
 * @returns the inline editor card.
 */
export function UserMessageEditor({
  initialText, initialAttachments, loadImage, uploadAllowed, t,
  onCancel, onSubmit, searchReferences, resolveFileMention,
}: UserMessageEditorProps) {
  const [draft, setDraft] = useState(initialText)
  const [retained, setRetained] = useState<readonly EditableAttachmentItem[]>(initialAttachments)
  const [added, setAdded] = useState<readonly AddedDraftAttachment[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const [refToken, setRefToken] = useState<ActiveTriggerToken | null>(null)
  const [refCandidates, setRefCandidates] = useState<readonly EditReferenceCandidate[]>([])
  const [refLoading, setRefLoading] = useState(false)
  const [refIndex, setRefIndex] = useState(0)
  const [menuStyle, setMenuStyle] = useState<CSSProperties | null>(null)

  const submittingRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const addedRef = useRef<readonly AddedDraftAttachment[]>([])
  const draftSeqRef = useRef(0)
  const dragDepthRef = useRef(0)
  const pendingCaretRef = useRef<number | null>(null)
  const dismissedSpanRef = useRef<string | null>(null)

  addedRef.current = added

  useEffect(() => () => {
    for (const item of addedRef.current) revokePreview(item.previewUrl)
  }, [])

  // Auto-fit textarea height up to the CSS max-height cap, matching the composer scroll feel.
  useLayoutEffect(() => {
    const node = textareaRef.current
    if (node === null) return
    const fit = (): void => {
      node.style.height = 'auto'
      node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`
    }
    fit()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [draft])

  // Restore caret after programmatic mention insertion.
  useLayoutEffect(() => {
    const nextCaret = pendingCaretRef.current
    const node = textareaRef.current
    if (nextCaret === null || node === null) return
    pendingCaretRef.current = null
    node.focus()
    node.setSelectionRange(nextCaret, nextCaret)
  }, [draft])

  // Focus textarea at end on mount.
  useEffect(() => {
    const node = textareaRef.current
    if (node === null) return
    node.focus()
    const end = node.value.length
    node.setSelectionRange(end, end)
  }, [])

  // Query `@` / `/` candidates whenever an active trigger token is tracked.
  useEffect(() => {
    if (refToken === null || searchReferences === undefined) {
      setRefCandidates([])
      setRefLoading(false)
      return
    }
    const controller = new AbortController()
    setRefLoading(true)
    void searchReferences(refToken.trigger, refToken.query, refToken.quoted, controller.signal).then((items) => {
      if (controller.signal.aborted) return
      setRefCandidates(items)
      setRefIndex(0)
      setRefLoading(false)
    }).catch(() => {
      if (controller.signal.aborted) return
      setRefCandidates([])
      setRefLoading(false)
    })
    return () => { controller.abort() }
  }, [refToken?.trigger, refToken?.query, refToken?.quoted, searchReferences])

  // Position the portal menu relative to the editor card so clipped transcript containers never hide it.
  useLayoutEffect(() => {
    if (refToken === null) {
      setMenuStyle(null)
      return
    }
    const updatePosition = (): void => {
      const card = cardRef.current
      if (card === null) return
      const rect = card.getBoundingClientRect()
      const gap = 6
      const margin = 12
      const spaceAbove = rect.top - margin - gap
      const spaceBelow = window.innerHeight - rect.bottom - margin - gap
      const openBelow = spaceAbove < 160 && spaceBelow > spaceAbove
      const maxHeight = Math.max(120, Math.min(280, Math.floor(openBelow ? spaceBelow : spaceAbove)))
      setMenuStyle({
        position: 'fixed',
        left: `${Math.round(rect.left)}px`,
        width: `${Math.round(rect.width)}px`,
        ...(openBelow
          ? { top: `${Math.round(rect.bottom + gap)}px` }
          : { bottom: `${Math.round(window.innerHeight - rect.top + gap)}px` }),
        maxHeight: `${maxHeight}px`,
        zIndex: 1000,
      })
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [refToken, draft, retained.length, added.length, refCandidates.length])

  // Close the reference popover on outside pointer clicks.
  useEffect(() => {
    if (refToken === null) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!(event.target instanceof Node)) return
      if (cardRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return
      setRefToken(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => { document.removeEventListener('pointerdown', onPointerDown, true) }
  }, [refToken])

  const updateTriggerTracking = useCallback((value: string, caret: number): void => {
    if (searchReferences === undefined) return
    const token = detectTriggerToken(value, caret)
    if (token === null) {
      dismissedSpanRef.current = null
      setRefToken(null)
      return
    }
    const tokenKey = `${token.trigger}:${String(token.start)}:${String(token.end)}:${token.query}:${String(token.quoted)}`
    if (dismissedSpanRef.current === tokenKey) {
      setRefToken(null)
      return
    }
    dismissedSpanRef.current = null
    setRefToken(token)
  }, [searchReferences])

  const insertTextAtCaret = useCallback((textToInsert: string): void => {
    const node = textareaRef.current
    const start = node?.selectionStart ?? draft.length
    const end = node?.selectionEnd ?? draft.length
    const needsLeadingSpace = start > 0 && !/\s/u.test(draft.charAt(start - 1))
    const prefix = needsLeadingSpace ? ' ' : ''
    const suffix = end < draft.length && !/\s/u.test(draft.charAt(end)) ? ' ' : ''
    const next = insertTextAtSpan(draft, start, end, `${prefix}${textToInsert}${suffix}`)
    pendingCaretRef.current = next.caret
    setDraft(next.text)
    updateTriggerTracking(next.text, next.caret)
  }, [draft, updateTriggerTracking])

  const intakeFiles = useCallback((files: readonly File[], directories?: ReadonlySet<File>): void => {
    if (submittingRef.current || !uploadAllowed || files.length === 0) return
    const newDrafts: AddedDraftAttachment[] = []
    const mentions: string[] = []
    for (const file of files) {
      const isDir = directories?.has(file) === true
      const resolved = resolveFileMention?.(file, isDir)
      if (resolved !== undefined) {
        mentions.push(resolved.mention)
        continue
      }
      if (isDir) continue
      const isImage = isSupportedImageFile(file)
      draftSeqRef.current += 1
      newDrafts.push({
        id: `edit-added-${String(draftSeqRef.current)}`,
        file,
        isImage,
        ...(isImage && typeof URL.createObjectURL === 'function' ? { previewUrl: URL.createObjectURL(file) } : {}),
      })
    }
    if (mentions.length > 0) {
      insertTextAtCaret(mentions.join(' '))
    }
    if (newDrafts.length > 0) {
      setError(null)
      setAdded(current => [...current, ...newDrafts])
    }
  }, [uploadAllowed, resolveFileMention, insertTextAtCaret])

  const removeAdded = (id: string): void => {
    setAdded((current) => {
      const target = current.find(item => item.id === id)
      revokePreview(target?.previewUrl)
      return current.filter(item => item.id !== id)
    })
  }

  const applyReferenceCandidate = useCallback((candidate: EditReferenceCandidate, drill: boolean): void => {
    if (refToken === null) return
    const shouldDrill = drill && candidate.drill
    const inserted = shouldDrill ? candidate.mention : `${candidate.mention} `
    const next = insertTextAtSpan(draft, refToken.start, refToken.end, inserted)
    pendingCaretRef.current = next.caret
    setDraft(next.text)
    if (shouldDrill) {
      updateTriggerTracking(next.text, next.caret)
    } else {
      dismissedSpanRef.current = null
      setRefToken(null)
    }
  }, [draft, refToken, updateTriggerTracking])

  const handleCancel = (): void => {
    if (submittingRef.current) return
    onCancel()
  }

  const handleSubmit = async (): Promise<void> => {
    if (submittingRef.current) return
    if (draft.trim() === '' && retained.length === 0 && added.length === 0) return
    submittingRef.current = true
    setSubmitting(true)
    setError(null)
    setRefToken(null)
    try {
      const failure = await onSubmit({
        text: draft,
        retainedAttachmentIds: retained.map(item => item.attachmentId),
        ...(added.length === 0 ? {} : { addedFiles: added.map(item => item.file) }),
      })
      if (failure !== null) {
        setError(failure)
      }
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const onTextChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    const value = event.currentTarget.value
    const caret = event.currentTarget.selectionStart ?? value.length
    setDraft(value)
    updateTriggerTracking(value, caret)
  }

  const onTextSelect = (): void => {
    const node = textareaRef.current
    if (node === null) return
    updateTriggerTracking(node.value, node.selectionStart ?? node.value.length)
  }

  const onTextKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const composing = event.nativeEvent.isComposing || Reflect.get(event.nativeEvent, 'keyCode') === 229
    if (composing) return
    const menuOpen = refToken !== null && (refLoading || refCandidates.length > 0)
    if (menuOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        if (refCandidates.length > 0) setRefIndex(i => (i + 1) % refCandidates.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        if (refCandidates.length > 0) setRefIndex(i => (i - 1 + refCandidates.length) % refCandidates.length)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        dismissedSpanRef.current = `${refToken.trigger}:${String(refToken.start)}:${String(refToken.end)}:${refToken.query}:${String(refToken.quoted)}`
        setRefToken(null)
        return
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && refCandidates.length > 0) {
        const picked = refCandidates[refIndex] ?? refCandidates[0]
        if (picked !== undefined) {
          event.preventDefault()
          applyReferenceCandidate(picked, event.key === 'Tab')
          return
        }
      }
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      handleCancel()
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      void handleSubmit()
    }
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    if (!uploadAllowed || event.clipboardData === null) return
    const { files, directories } = extractTransferFiles(event.clipboardData)
    if (files.length === 0) return
    event.preventDefault()
    intakeFiles(files, directories)
  }

  const onDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    if (!uploadAllowed || !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dragDepthRef.current += 1
    setDragActive(true)
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!uploadAllowed || !event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const onDragLeave = (event: DragEvent<HTMLDivElement>): void => {
    if (!uploadAllowed) return
    event.preventDefault()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragActive(false)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (!uploadAllowed) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDragActive(false)
    const { files, directories } = extractTransferFiles(event.dataTransfer)
    if (files.length > 0) intakeFiles(files, directories)
  }

  const onPickFiles = (event: ChangeEvent<HTMLInputElement>): void => {
    const picked = event.target.files === null ? [] : [...event.target.files]
    event.target.value = ''
    if (picked.length > 0) intakeFiles(picked)
  }

  const onInsertTrigger = (trigger: '@' | '/'): void => {
    if (submitting || searchReferences === undefined) return
    const node = textareaRef.current
    const start = node?.selectionStart ?? draft.length
    const end = node?.selectionEnd ?? draft.length
    const needsSpace = start > 0 && !/\s/u.test(draft.charAt(start - 1))
    const next = insertTextAtSpan(draft, start, end, needsSpace ? ` ${trigger}` : trigger)
    pendingCaretRef.current = next.caret
    dismissedSpanRef.current = null
    setDraft(next.text)
    updateTriggerTracking(next.text, next.caret)
  }

  const hasAttachments = retained.length > 0 || added.length > 0
  const canSubmit = !submitting && (draft.trim() !== '' || hasAttachments)
  const showRefMenu = refToken !== null && (refLoading || refCandidates.length > 0)
  const triggerSections = useMemo(() => {
    const files: Array<{ item: EditReferenceCandidate; flatIndex: number }> = []
    const sessions: Array<{ item: EditReferenceCandidate; flatIndex: number }> = []
    const skills: Array<{ item: EditReferenceCandidate; flatIndex: number }> = []
    const commands: Array<{ item: EditReferenceCandidate; flatIndex: number }> = []
    refCandidates.forEach((item, flatIndex) => {
      if (item.kind === 'session') sessions.push({ item, flatIndex })
      else if (item.kind === 'skill') skills.push({ item, flatIndex })
      else if (item.kind === 'command') commands.push({ item, flatIndex })
      else files.push({ item, flatIndex })
    })
    return { files, sessions, skills, commands }
  }, [refCandidates])

  const renderCandidateMenu = () => {
    if (!showRefMenu) return null
    const menu = (
      <MenuSurface
        ref={menuRef}
        className={css.refMenu}
        style={menuStyle ?? undefined}
        role="listbox"
        aria-label={t('message.edit.mention')}
      >
        <div className={css.refViewport}>
          {refLoading && refCandidates.length === 0 && (
            <div className={css.refLoading}>{t('message.edit.mentionLoading')}</div>
          )}
          {triggerSections.files.length > 0 && (
            <>
              <div className={css.refSection}>{t('message.edit.mentionFiles')}</div>
              {triggerSections.files.map(({ item, flatIndex }) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={flatIndex === refIndex}
                  className={flatIndex === refIndex ? `${css.refOption} ${css.refOptionActive}` : css.refOption}
                  onMouseEnter={() => { setRefIndex(flatIndex) }}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    applyReferenceCandidate(item, false)
                  }}
                >
                  <span className={css.refIcon} aria-hidden>
                    <ReferenceIconRegular kind={item.kind === 'directory' ? 'folder' : 'file'} />
                  </span>
                  <span className={css.refLabel}>{item.label}</span>
                  {item.description !== undefined && (
                    <span className={css.refDescription}>{item.description}</span>
                  )}
                  {item.drill && (
                    <span
                      className={css.refDrill}
                      aria-hidden
                      onMouseDown={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        applyReferenceCandidate(item, true)
                      }}
                    >
                      <IconChevronRightOutlineRegular size={12} />
                    </span>
                  )}
                </button>
              ))}
            </>
          )}
          {triggerSections.sessions.length > 0 && (
            <>
              <div className={css.refSection}>{t('message.edit.mentionSessions')}</div>
              {triggerSections.sessions.map(({ item, flatIndex }) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={flatIndex === refIndex}
                  className={flatIndex === refIndex ? `${css.refOption} ${css.refOptionActive}` : css.refOption}
                  onMouseEnter={() => { setRefIndex(flatIndex) }}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    applyReferenceCandidate(item, false)
                  }}
                >
                  <span className={css.refIcon} aria-hidden>
                    <ReferenceIconRegular kind="session" />
                  </span>
                  <span className={css.refLabel}>{item.label}</span>
                  {item.description !== undefined && (
                    <span className={css.refDescription}>{item.description}</span>
                  )}
                </button>
              ))}
            </>
          )}
          {triggerSections.skills.length > 0 && (
            <>
              <div className={css.refSection}>{t('message.edit.mentionSkills')}</div>
              {triggerSections.skills.map(({ item, flatIndex }) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={flatIndex === refIndex}
                  className={flatIndex === refIndex ? `${css.refOption} ${css.refOptionActive}` : css.refOption}
                  onMouseEnter={() => { setRefIndex(flatIndex) }}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    applyReferenceCandidate(item, false)
                  }}
                >
                  <span className={css.refIcon} aria-hidden>
                    <IconSkillOutlineRegular size={14} />
                  </span>
                  <span className={css.refLabel}>{item.label}</span>
                  {item.description !== undefined && (
                    <span className={css.refDescription}>{item.description}</span>
                  )}
                </button>
              ))}
            </>
          )}
          {triggerSections.commands.length > 0 && (
            <>
              <div className={css.refSection}>{t('message.edit.mentionCommands')}</div>
              {triggerSections.commands.map(({ item, flatIndex }) => (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={flatIndex === refIndex}
                  className={flatIndex === refIndex ? `${css.refOption} ${css.refOptionActive}` : css.refOption}
                  onMouseEnter={() => { setRefIndex(flatIndex) }}
                  onMouseDown={(event) => {
                    event.preventDefault()
                    applyReferenceCandidate(item, false)
                  }}
                >
                  <span className={css.refIcon} aria-hidden>
                    <IconCodeOutlineRegular size={14} />
                  </span>
                  <span className={css.refLabel}>{item.label}</span>
                  {item.description !== undefined && (
                    <span className={css.refDescription}>{item.description}</span>
                  )}
                </button>
              ))}
            </>
          )}
        </div>
      </MenuSurface>
    )
    return typeof document === 'undefined' ? menu : createPortal(menu, document.body)
  }

  return (
    <div className={css.wrapper} data-editing-user-message="">
      <div
        ref={cardRef}
        className={dragActive ? `${css.card} ${css.cardDragging}` : css.card}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {renderCandidateMenu()}

        {hasAttachments && (
          <div className={css.attachmentRail} role="group" aria-label={t('message.edit.attachments')}>
            {retained.map(item => (
              item.image !== undefined
                ? (
                  <div key={item.attachmentId} className={css.imageCard} title={item.label}>
                    <div className={css.thumbFrame}>
                      <RetainedImagePreview item={item} loadImage={loadImage} />
                    </div>
                    <button
                      type="button"
                      className={css.removeBadge}
                      aria-label={t('message.edit.removeAttachment', { name: item.label })}
                      disabled={submitting}
                      onClick={() => {
                        setRetained(current => current.filter(entry => entry.attachmentId !== item.attachmentId))
                      }}
                    >
                      <IconCloseFillRegular size={12} />
                    </button>
                  </div>
                )
                : (
                  <div key={item.attachmentId} className={css.fileCard} title={item.label}>
                    <span className={css.fileIcon} aria-hidden>
                      <FileTypeIcon path={item.label} />
                    </span>
                    <span className={css.fileBody}>
                      <span className={css.fileName}>{item.label}</span>
                      <span className={css.fileMeta}>
                        {[fileExtension(item.label).toUpperCase().slice(0, 8), fileSizeText(item.bytes)]
                          .filter(Boolean).join(' ')}
                      </span>
                    </span>
                    <button
                      type="button"
                      className={css.fileRemove}
                      aria-label={t('message.edit.removeAttachment', { name: item.label })}
                      disabled={submitting}
                      onClick={() => {
                        setRetained(current => current.filter(entry => entry.attachmentId !== item.attachmentId))
                      }}
                    >
                      <IconCloseFillRegular size={12} />
                    </button>
                  </div>
                )
            ))}

            {added.map(item => (
              item.isImage
                ? (
                  <div key={item.id} className={css.imageCard} title={item.file.name || t('message.edit.image')}>
                    <div className={css.thumbFrame}>
                      {item.previewUrl !== undefined
                        ? <img src={item.previewUrl} alt={item.file.name || t('message.edit.image')} className={css.thumbImg} />
                        : <FileTypeIcon path={item.file.name || 'image.png'} className={css.thumbFallbackIcon} />}
                    </div>
                    <button
                      type="button"
                      className={css.removeBadge}
                      aria-label={t('message.edit.removeAttachment', { name: item.file.name || t('message.edit.image') })}
                      disabled={submitting}
                      onClick={() => { removeAdded(item.id) }}
                    >
                      <IconCloseFillRegular size={12} />
                    </button>
                  </div>
                )
                : (
                  <div key={item.id} className={css.fileCard} title={item.file.name}>
                    <span className={css.fileIcon} aria-hidden>
                      <FileTypeIcon path={item.file.name} />
                    </span>
                    <span className={css.fileBody}>
                      <span className={css.fileName}>{item.file.name}</span>
                      <span className={css.fileMeta}>
                        {[fileExtension(item.file.name).toUpperCase().slice(0, 8), fileSizeText(item.file.size)]
                          .filter(Boolean).join(' ')}
                      </span>
                    </span>
                    <button
                      type="button"
                      className={css.fileRemove}
                      aria-label={t('message.edit.removeAttachment', { name: item.file.name })}
                      disabled={submitting}
                      onClick={() => { removeAdded(item.id) }}
                    >
                      <IconCloseFillRegular size={12} />
                    </button>
                  </div>
                )
            ))}
          </div>
        )}

        <div className={css.scroll}>
          <textarea
            ref={textareaRef}
            rows={1}
            className={css.textarea}
            aria-label={t('message.edit.input')}
            placeholder={t('message.edit.placeholder')}
            value={draft}
            disabled={submitting}
            onChange={onTextChange}
            onSelect={onTextSelect}
            onKeyDown={onTextKeyDown}
            onPaste={onPaste}
          />
        </div>

        {error !== null && <p role="alert" className={css.error}>{error}</p>}

        <div className={css.toolbar}>
          <div className={css.tools}>
            {uploadAllowed && (
              <>
                <Tooltip label={t('message.edit.attach')} side="top" delayMs={400} portal>
                  <button
                    type="button"
                    className={css.toolButton}
                    aria-label={t('message.edit.attach')}
                    disabled={submitting}
                    onMouseDown={(event) => { event.preventDefault() }}
                    onClick={() => { fileInputRef.current?.click() }}
                  >
                    <IconPaperclipOutlineRegular size={15} />
                  </button>
                </Tooltip>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  hidden
                  disabled={submitting}
                  onChange={onPickFiles}
                />
              </>
            )}
            {searchReferences !== undefined && (
              <>
                <Tooltip label={t('message.edit.mention')} side="top" delayMs={400} portal>
                  <button
                    type="button"
                    className={css.toolButton}
                    aria-label={t('message.edit.mention')}
                    disabled={submitting}
                    onMouseDown={(event) => { event.preventDefault() }}
                    onClick={() => { onInsertTrigger('@') }}
                  >
                    <span className={css.atGlyph} aria-hidden>@</span>
                  </button>
                </Tooltip>
                <Tooltip label={t('message.edit.slash')} side="top" delayMs={400} portal>
                  <button
                    type="button"
                    className={css.toolButton}
                    aria-label={t('message.edit.slash')}
                    disabled={submitting}
                    onMouseDown={(event) => { event.preventDefault() }}
                    onClick={() => { onInsertTrigger('/') }}
                  >
                    <span className={css.atGlyph} aria-hidden>/</span>
                  </button>
                </Tooltip>
              </>
            )}
          </div>

          <div className={css.actions}>
            <button
              type="button"
              className={css.cancelButton}
              disabled={submitting}
              onClick={handleCancel}
            >
              {t('message.edit.cancel')}
            </button>
            <Tooltip label={t(submitting ? 'message.edit.sending' : 'message.edit.send')} side="top" delayMs={400} disabled={!canSubmit} portal>
              <button
                type="button"
                className={css.sendButton}
                aria-label={t(submitting ? 'message.edit.sending' : 'message.edit.send')}
                aria-busy={submitting}
                data-sending={submitting ? '' : undefined}
                disabled={!canSubmit}
                onClick={() => { void handleSubmit() }}
              >
                {submitting
                  ? (
                    <svg className={css.sendingSpinner} viewBox="0 0 16 16" width="15" height="15" aria-hidden>
                      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="2" />
                      <path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                  )
                  : (
                    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden>
                      <path d="M8.3125 0.980183C8.66767 1.0531 8.97902 1.20418 9.2627 1.43233C9.48724 1.61297 9.73029 1.85793 9.97949 2.10714L14.707 6.83468L13.293 8.24874L9 3.95577V15.0417H7V3.95577L2.70703 8.24874L1.29297 6.83468L6.02051 2.10714C6.26971 1.85793 6.51277 1.61297 6.7373 1.43233C6.97662 1.23986 7.28445 1.04402 7.6875 0.980183C7.8973 0.947006 8.1031 0.95516 8.3125 0.980183Z" fill="currentColor" />
                    </svg>
                  )}
              </button>
            </Tooltip>
          </div>
        </div>
      </div>

      <div className={css.hint}>{t('message.edit.filesUnchanged')}</div>
    </div>
  )
}
