import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { PromptContentPart } from '@deepseek-ai/dsh-api-session-controller/types'
import { compactionRows } from './compaction-preview.ts'
import type { ImageMediaType } from '@deepseek-ai/dsh-attachment/types'
import type {} from '@deepseek-ai/dsh-client-file-upload/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { formatFileMention } from '@deepseek-ai/dsh-file-reference/grammar'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { abbreviateHomePath, relativizeToCwd, workspaceTitleOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { PerformanceUsageMode } from '../../chat-settings.ts'
import type { ChatPresentationPolicy } from '../presentation-policy.ts'
import { NS } from '../locale.ts'
import { AssistantNodeView, type AssistantNodeInjected } from './AssistantNodeView.tsx'
import { sessionFilePath } from '../file-path.ts'
import { CommandNodeView, ManualCompactionNodeView } from './CommandNodeView.tsx'
import {
  CompactionNodeView, ContextMessageNodeView, InheritedHistoryNodeView, RetryNodeView, TurnErrorNodeView,
  TurnMaxTokensNodeView, UnknownNodeView, UserMessageNodeView,
  type EditReferenceCandidate, type UserMessageNodeInjected,
} from './MessageItem.tsx'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** Temporary retention while submitting an edited prompt into a forked Session. */
    chatEdit: unknown
  }
}
import { DefaultReasoningBody, ReasoningContent } from './ReasoningContent.tsx'
import { SystemPromptNodeView } from './SystemPromptRow.tsx'
import { TurnProcessNodeView } from './TurnProcessNodeView.tsx'
import { TurnTailNodeView } from './TurnTailNodeView.tsx'
import { TurnTriggerNodeView } from './TurnTriggerNodeView.tsx'

/** Desktop preload bridge returning the host filesystem path of a picked file. */
interface HostPathBridge {
  pathFor(file: File): string
}

function hostPathBridge(): HostPathBridge | undefined {
  return (globalThis as { __DSH_HOST_PATHS__?: HostPathBridge }).__DSH_HOST_PATHS__
}

function imageMediaTypeOf(value: string): ImageMediaType | undefined {
  switch (value) {
    case 'image/png':
    case 'image/jpeg':
    case 'image/webp':
    case 'image/gif':
      return value
    default:
      return undefined
  }
}

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = reader.result as string
      resolve(url.slice(url.indexOf(',') + 1))
    }
    reader.onerror = () => {
      reject(reader.error ?? new Error('ui-chat: image read failed'))
    }
    reader.readAsDataURL(file)
  })
}

async function archiveQuietly(ctx: Context, targetSessionId: SessionId, stopActivity: boolean): Promise<void> {
  try {
    await ctx.uiWorkspace.archiveSession(targetSessionId, stopActivity ? { stopActivity: true } : undefined)
  } catch (_error: unknown) {
    // Archiving a superseded or unused session is best-effort cleanup after navigation/failure.
  }
}

async function resolveNewAttachmentParts(
  ctx: Context,
  childId: SessionId,
  files: readonly File[],
): Promise<PromptContentPart[]> {
  const uploader = ctx.get('fileUpload')
  const parts: PromptContentPart[] = []
  for (const file of files) {
    const imageType = imageMediaTypeOf(file.type)
    const name = file.name === '' ? undefined : file.name
    if (imageType !== undefined) {
      if (uploader !== undefined) {
        const uploaded = await uploader.uploadImage(childId, file, imageType, name)
        if (!uploaded.ok) throw new Error(uploaded.error.message)
        parts.push({ type: 'file', receiptId: uploaded.value.receiptId })
      } else {
        parts.push({
          type: 'image',
          mediaType: imageType,
          data: await base64Of(file),
          ...(name === undefined ? {} : { name }),
        })
      }
      continue
    }
    if (uploader === undefined) {
      throw new Error('File upload service is unavailable.')
    }
    const uploaded = await uploader.upload(childId, file, name)
    if (!uploaded.ok) throw new Error(uploaded.error.message)
    parts.push({ type: 'file', receiptId: uploaded.value.receiptId })
  }
  return parts
}

async function listEditTriggers(
  ctx: Context,
  sessionId: SessionId,
  trigger: '@' | '/',
  query: string,
  quoted: boolean,
  signal: AbortSignal,
): Promise<readonly EditReferenceCandidate[]> {
  if (trigger === '/') {
    const skills = ctx.get('remote.skills') as {
      list(
        req: { readonly sessionId: SessionId },
        s: AbortSignal,
      ): Promise<
        { ok: true; value: { readonly skills: readonly { readonly name: string; readonly description: string }[] } } | { ok: false }
      >
    } | undefined
    const commands = ctx.get('remote.commands') as {
      list(
        id: SessionId,
      ): Promise<{ ok: true; value: readonly { readonly name: string; readonly description: string }[] } | { ok: false }>
    } | undefined
    const [skillList, commandList] = await Promise.all([
      skills === undefined
        ? Promise.resolve([])
        : skills.list({ sessionId }, signal).then(res => res.ok ? res.value.skills : []).catch(() => []),
      commands === undefined
        ? Promise.resolve([])
        : commands.list(sessionId).then(res => res.ok ? res.value : []).catch(() => []),
    ])
    if (signal.aborted) return []
    const needle = query.trim().toLowerCase()
    const seen = new Set<string>()
    const matchesQuery = (name: string): boolean => {
      if (needle === '') return true
      const lower = name.toLowerCase()
      if (lower.includes(needle)) return true
      let cursor = 0
      for (const ch of needle) {
        const idx = lower.indexOf(ch, cursor)
        if (idx < 0) return false
        cursor = idx + 1
      }
      return true
    }
    const results: EditReferenceCandidate[] = []
    for (const skill of skillList) {
      if (seen.has(skill.name) || !matchesQuery(skill.name)) continue
      seen.add(skill.name)
      results.push({
        id: `skill:${skill.name}`,
        kind: 'skill',
        label: `/${skill.name}`,
        ...(skill.description === '' ? {} : { description: skill.description }),
        mention: `/${skill.name}`,
        drill: false,
      })
    }
    for (const command of commandList) {
      if (seen.has(command.name) || !matchesQuery(command.name)) continue
      seen.add(command.name)
      results.push({
        id: `command:${command.name}`,
        kind: 'command',
        label: `/${command.name}`,
        ...(command.description === '' ? {} : { description: command.description }),
        mention: `/${command.name}`,
        drill: false,
      })
    }
    return results
  }

  const fileReferences = ctx.get('remote.fileReferences') as {
    list(id: SessionId, q: string, s: AbortSignal): Promise<{ ok: true; value: readonly { kind: 'file' | 'directory'; path: string }[] } | { ok: false }>
  } | undefined
  const sessionReferenceResolver = ctx.get('remote.sessionReferenceResolver') as {
    candidates(id: SessionId, q: string, s: AbortSignal): Promise<{
      ok: true
      value: readonly {
        readonly sessionId: SessionId
        readonly label: string
        readonly displayTitle?: string
        readonly mention: string
        readonly sameWorkspace: boolean
        readonly cwd?: string
      }[]
    } | { ok: false }>
  } | undefined
  const fileLookup = fileReferences === undefined
    ? Promise.resolve([])
    : fileReferences.list(sessionId, query, signal).then(res => res.ok ? res.value : []).catch(() => [])
  const sessionLookup = quoted || sessionReferenceResolver === undefined
    ? Promise.resolve([])
    : sessionReferenceResolver.candidates(sessionId, query, signal).then(res => res.ok ? res.value : []).catch(() => [])
  const [files, sessions] = await Promise.all([fileLookup, sessionLookup])
  if (signal.aborted) return []
  const home = (ctx.get('remote') as { readonly $host?: { readonly home?: string } } | undefined)?.$host?.home
  const results: EditReferenceCandidate[] = []
  for (const item of files) {
    const mention = formatFileMention(item, quoted)
    if (mention === undefined) continue
    const slash = item.path.lastIndexOf('/')
    const name = item.path.slice(slash + 1)
    const parent = slash < 0 ? '' : item.path.slice(0, slash)
    results.push({
      id: `file:${item.kind}:${item.path}`,
      kind: item.kind,
      label: item.kind === 'directory' ? `${name}/` : name,
      ...(parent === '' ? {} : { description: parent }),
      mention,
      drill: item.kind === 'directory',
    })
  }
  for (const item of sessions) {
    const description = item.sameWorkspace || item.cwd === undefined
      ? undefined
      : abbreviateHomePath(item.cwd, home)
    results.push({
      id: `session:${item.sessionId}`,
      kind: 'session',
      label: item.displayTitle ?? item.label,
      ...(description === undefined ? {} : { description }),
      mention: item.mention,
      drill: false,
    })
  }
  return results
}

/**
 * Register this package's business renderers behind the keyed Chat Node seat.
 * Renderers whose output depends on the work-details mode receive the policy
 * through their own registration; the seat and the other renderers do not.
 * @param ctx - owning UI Conversation context.
 * @param performanceUsage - live statistics detail preference.
 * @param presentation - live presentation policy.
 */
export function registerChatNodeRenderers(
  ctx: Context,
  performanceUsage: ObservableSnapshot<PerformanceUsageMode>,
  presentation: ObservableSnapshot<ChatPresentationPolicy>,
): void {
  const injectCompaction = compactionRows(ctx)
  ctx.effect(() => ctx.slots.registerFactory({
    name: 'conversation.chat.reasoning.content',
    scope: 'root',
    locale: NS,
  }, ReasoningContent))
  ctx.slots.inject('conversation.chat.reasoning.body', () => ctx.slots.register({
    name: 'conversation.chat.reasoning.body',
    priority: 100,
  }, DefaultReasoningBody))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: 'user', locale: NS,
    children: { 'conversation.chat.user.before': { kind: 'chain', scope: 'session' } },
    inject: (sessionId): UserMessageNodeInjected => ({
      editMessage: async (seq, input) => {
        let childId: SessionId | undefined
        try {
          childId = await ctx.sessions.fork({ sessionId, beforeMessageSeq: seq })
          const uploadedParts = input.addedFiles !== undefined && input.addedFiles.length > 0
            ? await resolveNewAttachmentParts(ctx, childId, input.addedFiles)
            : []
          const content: PromptContentPart[] = [
            ...input.retainedAttachmentIds.map(attachmentId => ({
              type: 'retained' as const, sourceSessionId: sessionId, messageSeq: seq, attachmentId,
            })),
            ...uploadedParts,
            ...(input.text.trim() === '' ? [] : [{ type: 'text' as const, text: input.text }]),
          ]
          const result = await ctx.sessions.using(childId, { source: 'chatEdit' }, reference =>
            reference.binding.session.prompt(content, 'queue'))
          if (!result.ok) {
            void archiveQuietly(ctx, childId, true)
            return result.error.message
          }
          ctx.uiWorkspace.openSession(childId)
          void archiveQuietly(ctx, sessionId, true)
          return null
        } catch (error) {
          if (childId !== undefined) void archiveQuietly(ctx, childId, true)
          return error instanceof Error ? error.message : String(error)
        }
      },
      searchEditReferences: (trigger, query, quoted, signal) => listEditTriggers(ctx, sessionId, trigger, query, quoted, signal),
      resolveEditFileMention: (file, isDirectory) => {
        const bridge = hostPathBridge()
        const path = bridge?.pathFor(file) ?? ''
        if (path === '') return undefined
        if (!isDirectory && imageMediaTypeOf(file.type) !== undefined) return undefined
        const cwd = ctx.sessions.list.getSnapshot().byId[sessionId]?.cwd
        const relative = relativizeToCwd(path, cwd)
        const mention = formatFileMention({ path: isDirectory ? `${relative}/` : relative, kind: 'file' }, false)
        if (mention === undefined) return undefined
        const label = workspaceTitleOf(path) || file.name
        return { mention, label: isDirectory ? `${label}/` : label }
      },
    }),
  }, UserMessageNodeView))
  // Steering rows share the renderer without owning the message-source seat.
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node', key: 'steering', locale: NS,
    inject: () => ({ renderSlotChain: () => null }),
  }, UserMessageNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'context', locale: NS }, ContextMessageNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'turn-trigger', locale: NS }, TurnTriggerNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'system-prompt', locale: NS }, SystemPromptNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'assistant-step',
    locale: NS,
    children: {
      'conversation.chat.reasoning.body': { kind: 'single', scope: 'session' },
      'conversation.chat.message.images': { kind: 'single', scope: 'session' },
    },
    inject: (sessionId): AssistantNodeInjected => ({
      hooks: { presentation },
      resolveFilePath: sessionFilePath(ctx, sessionId),
      fileMentions: (owner, getFileTriggerProps) => ctx.get('chatFileMentions')?.forClosing(owner, sessionId, getFileTriggerProps),
    }),
  }, AssistantNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'command',
    locale: NS,
    children: { 'conversation.chat.commandview': { kind: 'keyed', scope: 'session' } },
  }, CommandNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'manual-compaction', locale: NS, inject: injectCompaction }, ManualCompactionNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'compaction', locale: NS, inject: injectCompaction }, CompactionNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'inherited-history', locale: NS }, InheritedHistoryNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'model-retry', locale: NS }, RetryNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'turn-error', locale: NS }, TurnErrorNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'turn-max-tokens', locale: NS }, TurnMaxTokensNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'turn-process', locale: NS }, TurnProcessNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: 'turn-tail',
    locale: NS,
    inject: () => ({ hooks: { performanceUsage } }),
    children: {
      'conversation.chat.turnTail': { kind: 'list', scope: 'session' },
      'conversation.chat.assistant-actions': { kind: 'list', scope: 'session' },
    },
  }, TurnTailNodeView))
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'unknown', locale: NS }, UnknownNodeView))
}
