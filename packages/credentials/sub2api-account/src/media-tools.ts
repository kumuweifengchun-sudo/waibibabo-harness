/** Chat-facing image and MiniMax H3 video generation tools backed by the signed-in Sub2API account. */
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, extname, join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { FsError, type FsTarget } from '@deepseek-ai/dsh-fs'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool, ToolArgsError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { imageMime } from './image-mime.ts'
import { isVideoModel, resolutionsForVideo, videoResolutions } from './media-models.ts'
import type {
  ImageReference, ImageReferenceId, ImageRequest, ImageResult, ImageUploadLimits,
  MediaProgress, MediaReceipt, MediaSubmission, MediaTaskKey, PlatformResult, VideoRequest,
} from './platform-types.ts'
import type { AccountFailure, AccountGroup, Sub2apiGroupId } from './types.ts'

const MAX_POLL_TRANSIENT_ERRORS = 5
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp'])
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov'])

function buildMediaSystemPrompt(imageEnabled: boolean, videoEnabled: boolean): string | null {
  if (!imageEnabled && !videoEnabled) return null
  const tools: string[] = ['`list_media_models`']
  const capabilities: string[] = []
  const displayTips: string[] = []
  if (imageEnabled) {
    tools.push('`generate_image`')
    capabilities.push('图片')
    displayTips.push('调用 `generate_image` 成功后，可在回复中使用 `![描述](<relativePath>)` 内联展示图片')
  }
  if (videoEnabled) {
    tools.push('`generate_video`（MiniMax H3）')
    capabilities.push('视频')
    displayTips.push('调用 `generate_video` 成功后，工具卡片会直接内嵌播放，回复中同时给出保存路径链接即可')
  }
  return [
    `你可以使用 ${tools.join('、')} 在对话中直接生成${capabilities.join('和')}，结果会自动保存到当前工作区。`,
    `${displayTips.join('；')}。`,
    '媒体生成会直接消耗平台额度：若任务提交后轮询超时、返回 uncertain 或被取消，切勿自动重复提交同一任务；若返回包含 taskId，应提示用户在侧栏对应面板查看进度。',
  ].join('\n')
}

/** Host-owned account and media gateway operations exposed privately to chat tools. */
export interface MediaToolsAccess {
  /** Whether the desktop account is signed in and ready to authorize media requests. */
  isSignedIn: () => boolean
  /** Whether image generation is enabled in WSS settings. */
  isImageEnabled?: () => boolean
  /** Whether video generation is enabled in WSS settings. */
  isVideoEnabled?: () => boolean
  /** Current account groups with their image/video capability flags. */
  groups: () => readonly AccountGroup[]
  /** Currently selected conversation group, if any. */
  selectedGroup: () => Sub2apiGroupId | null
  /** Reference-image upload limits configured on the Host. */
  imageUploadLimits: () => ImageUploadLimits
  /** Polling interval for async image and video tasks, in milliseconds. */
  mediaPollIntervalMs: () => number
  /** Default relative output directory under the session workspace. */
  mediaOutputDir: () => string
  /** Maximum waiting time while polling a submitted video task, in milliseconds. */
  videoToolTimeoutMs: () => number
  /** Maximum waiting time for an image generation request or async image poll, in milliseconds. */
  imageTimeoutMs: () => number
  /** Maximum byte size permitted when downloading remote generated media. */
  mediaDownloadLimitBytes: () => number
  /** List image-eligible models for an authorized image group. */
  getImageModels: (groupId: Sub2apiGroupId, signal?: AbortSignal) => Promise<PlatformResult<readonly string[]>>
  /** List MiniMax H3 video models for an authorized video group. */
  getVideoModels: (groupId: Sub2apiGroupId, signal?: AbortSignal) => Promise<PlatformResult<readonly string[]>>
  /** Run synchronous image generation or editing without colliding with the panel lock. */
  generateImages: (input: ImageRequest, signal?: AbortSignal) => Promise<PlatformResult<ImageResult>>
  /** Submit an async image or video task and retain its receipt in the shared task list. */
  submitTask: (submission: MediaSubmission, signal?: AbortSignal) => Promise<PlatformResult<MediaReceipt>>
  /** Poll one retained task receipt. */
  pollTask: (key: MediaTaskKey, signal?: AbortSignal) => Promise<PlatformResult<MediaProgress>>
  /** Optional custom fetch used in tests when downloading remote media URLs. */
  fetchMedia?: typeof globalThis.fetch
}

function failureMessage(code: AccountFailure): string {
  switch (code) {
    case 'authorization': return '平台账号未登录或授权已失效，请先在 WSS 中重新登录平台账号。'
    case 'unavailable': return '当前账号没有可用的对应分组权限或线路暂不支持该操作。'
    case 'validation': return '请求参数或参考文件不符合要求，请检查模型、尺寸、分辨率或参考素材。'
    case 'credentials': return '分组密钥申请失败，请刷新平台账号后重试。'
    case 'timeout': return '请求超时。'
    case 'network': return '网络连接失败，请检查模型线路或代理设置。'
    case 'server': return '平台服务暂时不可用，请稍后再试。'
    case 'protocol': return '平台返回了无法识别的响应格式。'
    case 'busy': return '当前存在正在进行的同类请求，请稍后再试。'
    case 'uncertain': return '暂时无法确认本次生成结果（请求超时或连接中断）。请先核对平台使用记录或稍后再试；若为长耗时图片模型，可使用后台异步模式（background: true）。'
    default: return `平台请求失败（${code}）。`
  }
}

function unwrapResult<T>(result: PlatformResult<T>, context: string): T {
  if (result.ok) return result.data
  throw new Error(`${context}：${failureMessage(result.error)}`)
}

function isTransientPollFailure(code: AccountFailure): boolean {
  return code === 'network' || code === 'timeout' || code === 'server'
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[-:]/gu, '').replace(/\.\d+Z$/u, '').replace('T', '-')
}

function sanitizeFilenamePart(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '')
  return cleaned.length > 0 ? cleaned.slice(0, 64) : 'media'
}

function extensionForImageMime(mime: string): string {
  switch (mime) {
    case 'image/jpeg': return '.jpg'
    case 'image/webp': return '.webp'
    default: return '.png'
  }
}

function extensionForVideo(url: string, contentType: string | null): string {
  const normalizedType = contentType?.split(';')[0]?.trim().toLowerCase()
  if (normalizedType === 'video/webm') return '.webm'
  if (normalizedType === 'video/quicktime') return '.mov'
  const urlExt = extname(new URL(url).pathname).toLowerCase()
  if (VIDEO_EXTENSIONS.has(urlExt)) return urlExt
  return '.mp4'
}

function toDisplayRelative(cwd: string | undefined, absolutePath: string): string {
  if (cwd === undefined || cwd.length === 0) return absolutePath
  const rel = relative(cwd, absolutePath)
  if (rel.length === 0 || rel.startsWith('..') || /^[a-zA-Z]:/u.test(rel)) return absolutePath
  return rel.replaceAll('\\', '/')
}

function resolveSandboxPolicy(ctx: Context, exec: ToolExecution): SandboxExecutionPolicy | undefined {
  if (ctx.fs.sandboxMode === undefined) return undefined
  const policyService = ctx.get('sandboxPolicy')
  if (policyService === undefined) return undefined
  return policyService.resolve({ ...exec.agent ? { session: exec.agent.session } : {} })
}

async function ensureWritableBeforeBilling(
  ctx: Context,
  target: FsTarget,
  sandboxPolicy: SandboxExecutionPolicy | undefined,
  signal: AbortSignal,
): Promise<void> {
  if (sandboxPolicy === undefined || sandboxPolicy.mode === 'danger-full-access') return
  if (sandboxPolicy.mode === 'read-only') {
    throw new FsError(`cannot write "${target.displayPath}": file access denied under read-only mode`, 'FS_SANDBOX_DENIED')
  }
  const roots = [
    sandboxPolicy.workspaceRoot,
    ...(sandboxPolicy.additionalWritableRoots ?? []),
    tmpdir(),
  ]
  for (const root of roots) {
    const rootTarget = await ctx.fs.resolve(root, { signal })
    if (ctx.fs.contains(rootTarget, target)) return
  }
  throw new FsError(`cannot write "${target.displayPath}": file access denied under workspace-write mode`, 'FS_SANDBOX_DENIED')
}

async function resolveOutputPlan(
  ctx: Context,
  cwd: string | undefined,
  outputPath: string | undefined,
  defaultDir: string,
  knownExtensions: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<{ mode: 'dir'; dir: string } | { mode: 'file'; path: string }> {
  const raw = outputPath?.trim()
  if (raw === undefined || raw.length === 0) {
    return { mode: 'dir', dir: cwd ? join(cwd, defaultDir) : defaultDir }
  }
  const trailingSlash = raw.endsWith('/') || raw.endsWith('\\')
  const resolved = await ctx.fs.resolve(raw, { ...(cwd && { cwd }), signal })
  const info = await ctx.fs.stat(resolved, signal)
  if (info?.type === 'directory' || trailingSlash) {
    return { mode: 'dir', dir: ctx.fs.processPath(resolved) }
  }
  const ext = extname(raw).toLowerCase()
  if (!knownExtensions.has(ext) && info === undefined) {
    return { mode: 'dir', dir: ctx.fs.processPath(resolved) }
  }
  return { mode: 'file', path: ctx.fs.processPath(resolved) }
}

async function writeUniqueOrExplicitFile(
  ctx: Context,
  plan: { mode: 'dir'; dir: string } | { mode: 'file'; path: string },
  defaultBaseName: string,
  ext: string,
  index: number,
  total: number,
  bytes: Uint8Array,
  sandboxPolicy: SandboxExecutionPolicy | undefined,
  signal: AbortSignal,
): Promise<{ path: string; bytes: number }> {
  if (plan.mode === 'file') {
    let destination = plan.path
    if (total > 1) {
      const currentExt = extname(plan.path)
      const stem = currentExt.length > 0 ? plan.path.slice(0, -currentExt.length) : plan.path
      destination = `${stem}-${index + 1}${currentExt || ext}`
    }
    const target = await ctx.fs.resolve(destination, { signal })
    const outcome = await ctx.fs.writeBytes(target, bytes, undefined, signal, sandboxPolicy)
    return { path: ctx.fs.processPath(target), bytes: outcome.bytes }
  }

  for (let attempt = 0; attempt < 100; attempt++) {
    const suffix = attempt === 0 ? '' : `-${attempt + 1}`
    const candidate = join(plan.dir, `${defaultBaseName}${suffix}${ext}`)
    const target = await ctx.fs.resolve(candidate, { signal })
    try {
      const outcome = await ctx.fs.writeBytes(target, bytes, { kind: 'createIfAbsent' }, signal, sandboxPolicy)
      return { path: ctx.fs.processPath(target), bytes: outcome.bytes }
    } catch (error) {
      if (error instanceof FsError && error.code === 'FS_NOT_OBSERVED') continue
      throw error
    }
  }
  throw new Error(`无法在目录 "${plan.dir}" 中分配不重名的输出文件。`)
}

async function downloadBoundedBytes(
  rawUrl: string,
  maxBytes: number,
  signal: AbortSignal,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
): Promise<{ bytes: Uint8Array; contentType: string | null }> {
  let parsed: URL
  try { parsed = new URL(rawUrl) } catch { throw new Error('媒体下载地址无效。') }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('媒体下载地址不受支持。')
  }
  const response = await fetchFn(parsed.href, { signal })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`下载生成的媒体文件失败（HTTP ${response.status}）。`)
  }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    throw new Error(`生成的媒体文件超过最大下载限制（${maxBytes} 字节）。`)
  }
  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) {
      throw new Error(`生成的媒体文件超过最大下载限制（${maxBytes} 字节）。`)
    }
    return { bytes: buffer, contentType: response.headers.get('content-type') }
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error(`生成的媒体文件超过最大下载限制（${maxBytes} 字节）。`)
      }
      chunks.push(next.value)
    }
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes: output, contentType: response.headers.get('content-type') }
}

async function resolveImageOutputBytes(
  source: string,
  maxBytes: number,
  signal: AbortSignal,
  fetchFn?: typeof globalThis.fetch,
): Promise<{ bytes: Uint8Array; mime: string }> {
  if (source.startsWith('data:')) {
    const comma = source.indexOf(',')
    if (comma < 0) throw new Error('图片返回数据格式无效。')
    const bytes = new Uint8Array(Buffer.from(source.slice(comma + 1), 'base64'))
    if (bytes.byteLength > maxBytes) throw new Error(`生成的图片超过大小限制（${maxBytes} 字节）。`)
    const mime = imageMime(bytes)
    if (mime === null) throw new Error('生成的图片文件头不受支持。')
    return { bytes, mime }
  }
  const downloaded = await downloadBoundedBytes(source, maxBytes, signal, fetchFn)
  const detected = imageMime(downloaded.bytes)
  const headerMime = downloaded.contentType?.split(';')[0]?.trim().toLowerCase()
  const mime = detected ?? (headerMime === 'image/jpeg' || headerMime === 'image/webp' || headerMime === 'image/png' ? headerMime : 'image/png')
  return { bytes: downloaded.bytes, mime }
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('已取消'))
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('已取消'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function pollUntilTerminal(
  access: MediaToolsAccess,
  taskKey: MediaTaskKey,
  taskId: string,
  kindLabel: string,
  panelLabel: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<readonly string[]> {
  const deadlineAt = Date.now() + timeoutMs
  let transientErrors = 0
  for (;;) {
    if (signal.aborted) {
      throw new Error(`${kindLabel}等待已取消。任务已提交（taskId: ${taskId}），仍在平台执行，切勿重复提交；可在侧栏「${panelLabel}」面板查看进度与下载结果。`)
    }
    const polled = await access.pollTask(taskKey, signal)
    if (!polled.ok) {
      if (signal.aborted) {
        throw new Error(`${kindLabel}等待已取消。任务已提交（taskId: ${taskId}），仍在平台执行，切勿重复提交；可在侧栏「${panelLabel}」面板查看进度与下载结果。`)
      }
      if (isTransientPollFailure(polled.error) && transientErrors < MAX_POLL_TRANSIENT_ERRORS && Date.now() < deadlineAt) {
        transientErrors++
        const waitMs = Math.min(access.mediaPollIntervalMs() * transientErrors, Math.max(0, deadlineAt - Date.now()))
        if (waitMs > 0) await sleepAbortable(waitMs, signal).catch(() => {})
        continue
      }
      throw new Error(`查询${kindLabel}任务（taskId: ${taskId}）失败：${failureMessage(polled.error)} 任务可能仍在平台处理中，切勿重复提交，可在侧栏「${panelLabel}」面板续查。`)
    }
    transientErrors = 0
    if (polled.data.status === 'completed') return polled.data.urls
    if (polled.data.status === 'failed') {
      throw new Error(`${kindLabel}任务（taskId: ${taskId}）生成失败。`)
    }
    if (polled.data.status === 'cancelled') {
      throw new Error(`${kindLabel}任务（taskId: ${taskId}）已取消。`)
    }
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) {
      throw new Error(`${kindLabel}轮询等待超时（taskId: ${taskId}）。任务已提交并可能仍在平台处理中，切勿重复提交；请稍后在侧栏「${panelLabel}」面板查看进度并下载结果。`)
    }
    const waitMs = Math.min(access.mediaPollIntervalMs(), remaining)
    try {
      await sleepAbortable(waitMs, signal)
    } catch {
      throw new Error(`${kindLabel}等待已取消。任务已提交（taskId: ${taskId}），仍在平台执行，切勿重复提交；可在侧栏「${panelLabel}」面板查看进度与下载结果。`)
    }
  }
}

const IMAGE_MODEL_HINT = new RegExp(
  '(?:^|[-_/:])(?:gpt-image|dall-e|flux|imagen|grok-imagine|sdxl|stable-diffusion|midjourney|recraft|ideogram|image)(?:[-_.]|$)',
  'iu',
)

function looksLikeImageModel(id: string): boolean {
  return IMAGE_MODEL_HINT.test(id)
}

function selectGroup(
  groups: readonly AccountGroup[],
  kind: 'image' | 'video',
  requestedGroupId: string | undefined,
  preferredGroupId: Sub2apiGroupId | null,
): AccountGroup {
  const eligible = groups.filter(group => (kind === 'image' ? group.imageGeneration : group.videoGeneration === true))
  if (requestedGroupId !== undefined && requestedGroupId.trim().length > 0) {
    const matched = eligible.find(group => group.id === requestedGroupId.trim())
    if (!matched) {
      throw new ToolArgsError([`分组 "${requestedGroupId}" 不存在或未开通${kind === 'image' ? '生图' : ' MiniMax 视频生成'}权限。请先调用 list_media_models 查看可用分组。`])
    }
    return matched
  }
  if (preferredGroupId !== null) {
    const preferred = eligible.find(group => group.id === preferredGroupId)
    if (preferred) return preferred
  }
  const first = eligible[0]
  if (!first) {
    throw new Error(`当前账号没有已开通${kind === 'image' ? '生图' : ' MiniMax 视频生成'}权限的分组。`)
  }
  return first
}

async function selectImageGroupAndModel(
  access: MediaToolsAccess,
  requestedGroupId: string | undefined,
  requestedModel: string | undefined,
  signal: AbortSignal,
): Promise<{ group: AccountGroup; model: string }> {
  const trimmedModel = requestedModel?.trim() ?? ''
  const eligible = access.groups().filter(group => group.imageGeneration)
  const preferredGroupId = access.selectedGroup()

  if (requestedGroupId !== undefined && requestedGroupId.trim().length > 0) {
    const group = selectGroup(access.groups(), 'image', requestedGroupId, preferredGroupId)
    if (trimmedModel.length > 0) return { group, model: trimmedModel }
    const models = unwrapResult(await access.getImageModels(group.id, signal), '读取生图模型列表失败')
    const picked = models.find(looksLikeImageModel) ?? models[0] ?? ''
    if (picked.length === 0) {
      throw new ToolArgsError([`分组 "${group.name}" 未返回可用图片模型，请显式指定 model 参数。`])
    }
    return { group, model: picked }
  }

  if (eligible.length === 0) {
    throw new Error('当前账号没有已开通生图权限的分组。')
  }

  if (eligible.length === 1) {
    const group = eligible[0]
    if (group === undefined) throw new Error('当前账号没有已开通生图权限的分组。')
    if (trimmedModel.length > 0) return { group, model: trimmedModel }
    const models = unwrapResult(await access.getImageModels(group.id, signal), '读取生图模型列表失败')
    const picked = models.find(looksLikeImageModel) ?? models[0] ?? ''
    if (picked.length === 0) {
      throw new ToolArgsError([`分组 "${group.name}" 未返回可用图片模型，请显式指定 model 参数。`])
    }
    return { group, model: picked }
  }

  const catalogs = await Promise.all(eligible.map(async (group) => {
    const result = await access.getImageModels(group.id, signal)
    const models = result.ok ? result.data : []
    const dedicatedModel = models.find(looksLikeImageModel)
    const exactMatch = trimmedModel.length > 0 && models.includes(trimmedModel)
    const score = exactMatch ? 4 : dedicatedModel !== undefined ? 3 : models.length > 0 ? 2 : 1
    return { group, models, dedicatedModel, score, preferred: group.id === preferredGroupId }
  }))

  catalogs.sort((a, b) => (b.score - a.score) || (Number(b.preferred) - Number(a.preferred)))
  const chosen = catalogs[0]
  if (chosen === undefined) throw new Error('当前账号没有已开通生图权限的分组。')
  const model = trimmedModel.length > 0
    ? trimmedModel
    : chosen.dedicatedModel ?? chosen.models[0] ?? ''
  if (model.length === 0) {
    throw new ToolArgsError([`分组 "${chosen.group.name}" 未返回可用图片模型，请显式指定 model 参数。`])
  }
  return { group: chosen.group, model }
}

async function readReferenceImages(
  ctx: Context,
  paths: readonly string[],
  cwd: string | undefined,
  limits: ImageUploadLimits,
  signal: AbortSignal,
): Promise<ImageReference[]> {
  if (paths.length > limits.maxCount) {
    throw new ToolArgsError([`参考图数量超出限制：当前分组最多支持 ${limits.maxCount} 张。`])
  }
  const references: ImageReference[] = []
  let remaining = limits.maxBytes
  for (const rawPath of paths) {
    const trimmed = rawPath.trim()
    if (trimmed.length === 0) throw new ToolArgsError(['参考图路径不能为空。'])
    const target = await ctx.fs.resolve(trimmed, { ...(cwd && { cwd }), signal })
    const bytes = await ctx.fs.readBytes(target, signal, remaining)
    const mime = imageMime(bytes)
    if (mime === null) {
      throw new ToolArgsError([`参考图 "${trimmed}" 格式不受支持，仅支持 PNG、JPEG 和 WebP。`])
    }
    remaining -= bytes.byteLength
    const rawName = basename(target.displayPath) || 'reference'
    const currentExt = extname(rawName).toLowerCase()
    const ext = extensionForImageMime(mime)
    const name = IMAGE_EXTENSIONS.has(currentExt) ? rawName : `${rawName.slice(0, 240)}${ext}`
    references.push({
      id: brandString<ImageReferenceId>(randomUUID()),
      name,
      mime,
      base64: Buffer.from(bytes).toString('base64'),
    })
  }
  return references
}

/** Handle returned by {@link registerMediaTools} to synchronize tool/prompt exposure with feature toggles. */
export interface MediaToolsHandle {
  /** Re-apply current image/video feature flags to registered tools and system prompt guidance. */
  reconcile: () => void
}

/**
 * Register chat-facing image and MiniMax H3 video generation tools and concise model guidance.
 * @param ctx - Child scope with `tools`, `fs`, and `workingDirectory`.
 * @param access - Private host capability bridge owned by `Sub2apiAccount`.
 * @returns a controller whose `reconcile()` dynamically enables or disables individual tools.
 */
export function registerMediaTools(ctx: Context, access: MediaToolsAccess): MediaToolsHandle {
  const isImageEnabled = (): boolean => access.isImageEnabled?.() ?? true
  const isVideoEnabled = (): boolean => access.isVideoEnabled?.() ?? true

  let promptScopeRef: Context | undefined
  let disposePrompt: (() => void) | undefined
  let lastPromptText: string | null = null
  let disposeListTool: (() => void) | undefined
  let disposeImageTool: (() => void) | undefined
  let disposeVideoTool: (() => void) | undefined

  const syncPrompt = (): void => {
    const nextText = buildMediaSystemPrompt(isImageEnabled(), isVideoEnabled())
    if (nextText === lastPromptText && (nextText === null || disposePrompt !== undefined)) return
    disposePrompt?.()
    disposePrompt = undefined
    lastPromptText = nextText
    if (nextText !== null && promptScopeRef !== undefined) {
      disposePrompt = promptScopeRef.systemPrompt.context({
        name: 'sub2api:media-tools',
        order: promptScopeRef.systemPrompt.getContextOrder('WORKING_DIRECTORY') + 5,
        text: nextText,
        interpolate: false,
      })
    }
  }

  ctx.inject(['systemPrompt'], (promptScope) => {
    promptScopeRef = promptScope
    syncPrompt()
    promptScope.effect(() => () => {
      disposePrompt?.()
      disposePrompt = undefined
      lastPromptText = null
      if (promptScopeRef === promptScope) promptScopeRef = undefined
    }, 'sub2api:media-tools prompt')
  })

  const listTool = defineTool({
    name: 'list_media_models',
    description: 'List authorized image-generation and MiniMax H3 video-generation groups and models for the signed-in WSS account.',
    parameters: {
      kind: {
        type: 'string',
        enum: ['all', 'image', 'video'],
        description: 'Filter media capability: "image", "video", or "all" (default).',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          imageGroups: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                groupId: { type: 'string', required: true },
                name: { type: 'string', required: true },
                platform: { type: 'string', required: true },
                models: { type: 'array', required: true, items: { type: 'string' } },
                maxReferenceImages: { type: 'integer', required: true },
              },
            },
          },
          videoGroups: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                groupId: { type: 'string', required: true },
                name: { type: 'string', required: true },
                platform: { type: 'string', required: true },
                models: {
                  type: 'array',
                  required: true,
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      id: { type: 'string', required: true },
                      resolutions: { type: 'array', required: true, items: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const lines: string[] = []
        if (value.imageGroups.length > 0) {
          lines.push('可用生图分组：')
          for (const group of value.imageGroups) {
            lines.push(`- [${group.groupId}] ${group.name} (${group.platform}): ${group.models.length > 0 ? group.models.join(', ') : '未列出模型（可手动指定模型名）'}`)
          }
        }
        if (value.videoGroups.length > 0) {
          lines.push('可用 MiniMax 视频分组：')
          for (const group of value.videoGroups) {
            const models = group.models.map(item => `${item.id} (${item.resolutions.join('/')})`).join(', ')
            lines.push(`- [${group.groupId}] ${group.name} (${group.platform}): ${models}`)
          }
        }
        if (lines.length === 0) lines.push('当前账号没有可用的生图或 MiniMax 视频生成分组。')
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      if (!access.isSignedIn()) {
        throw new Error(failureMessage('authorization'))
      }
      const kind = args.kind ?? 'all'
      const limits = access.imageUploadLimits()
      const groups = access.groups()
      type VideoGroupEntry = { groupId: string; name: string; platform: string; models: Array<{ id: string; resolutions: string[] }> }
      const imageGroups: Array<{ groupId: string; name: string; platform: string; models: string[]; maxReferenceImages: number }> = []
      const videoGroups: VideoGroupEntry[] = []

      if ((kind === 'all' || kind === 'image') && isImageEnabled()) {
        for (const group of groups.filter(item => item.imageGeneration)) {
          const result = await access.getImageModels(group.id, exec.signal)
          const models = result.ok ? [...result.data] : []
          imageGroups.push({
            groupId: group.id,
            name: group.name,
            platform: group.platform,
            models,
            maxReferenceImages: group.platform === 'grok' ? Math.min(limits.maxCount, 5) : limits.maxCount,
          })
        }
      }
      if ((kind === 'all' || kind === 'video') && isVideoEnabled()) {
        for (const group of groups.filter(item => item.videoGeneration === true)) {
          const result = await access.getVideoModels(group.id, exec.signal)
          const discovered = result.ok && result.data.length > 0 ? [...result.data] : Object.keys(videoResolutions)
          videoGroups.push({
            groupId: group.id,
            name: group.name,
            platform: group.platform,
            models: discovered.map(id => ({ id, resolutions: [...resolutionsForVideo(id)] })),
          })
        }
      }
      return { imageGroups, videoGroups }
    },
  })

  const imageTool = defineTool({
    name: 'generate_image',
    description: 'Generate or edit images using the signed-in WSS account and save the resulting image files to the workspace.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Detailed prompt describing the image to generate or edit.' },
      model: { type: 'string', description: 'Image model ID; omits to pick an available image model in the selected group.' },
      group_id: { type: 'string', description: 'Authorized image group ID from list_media_models; omits to auto-select a dedicated image group.' },
      count: { type: 'integer', description: 'Number of images to generate, from 1 to 10 (default: 1).' },
      size: { type: 'string', description: 'Optional pixel dimensions as WxH (e.g. 1024x1024, 1536x1024, 1024x1536, 1536x864, 864x1536); omit to let the model decide.' },
      reference_images: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional local PNG/JPEG/WebP paths for image-to-image editing. You may pass read-only attachment paths from user-uploaded chat images directly without copying them first.',
      },
      output_path: {
        type: 'string',
        description: 'Optional workspace-relative or absolute directory or file path; defaults to the configured generated directory.',
      },
      background: {
        type: 'boolean',
        description: 'Controls async image task execution on OpenAI/Grok groups: omitted automatically prefers async with sync fallback if unavailable; false forces synchronous generation.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          groupId: { type: 'string', required: true },
          model: { type: 'string', required: true },
          taskId: { type: 'string' },
          files: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                relativePath: { type: 'string', required: true },
                mime: { type: 'string', required: true },
                bytes: { type: 'integer', required: true },
                revisedPrompt: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const lines = [
          `已生成 ${value.files.length} 张图片（模型：${value.model}，分组：${value.groupId}）：`,
          ...value.files.map((file, i) => {
            const revised = file.revisedPrompt ? ` · 优化提示词：${file.revisedPrompt}` : ''
            return `${i + 1}. ${file.relativePath} (${file.mime}, ${file.bytes} bytes)${revised}`
          }),
        ]
        return [{ type: 'text', text: lines.join('\n') }]
      },
      presentationMeta: (_args, value) => ({
        kind: 'sub2api-image',
        groupId: value.groupId,
        model: value.model,
        ...(value.taskId ? { taskId: value.taskId } : {}),
        files: value.files,
      }),
    },
    async execute(args, exec) {
      if (!isImageEnabled()) throw new Error('生图功能已在 WSS 设置中关闭。')
      if (!access.isSignedIn()) throw new Error(failureMessage('authorization'))
      const prompt = args.prompt.trim()
      if (prompt.length === 0) throw new ToolArgsError(['prompt 不能为空。'])
      const count = args.count ?? 1
      if (!Number.isInteger(count) || count < 1 || count > 10) {
        throw new ToolArgsError(['count 必须是 1 到 10 之间的整数。'])
      }
      const size = (args.size ?? '').trim()
      if (size.length > 0 && !/^[1-9]\d*x[1-9]\d*$/u.test(size)) {
        throw new ToolArgsError(['size 必须为 WxH 像素格式（例如 1024x1024），或留空由模型决定。'])
      }

      const { group, model } = await selectImageGroupAndModel(access, args.group_id, args.model, exec.signal)
      if (isVideoModel(model)) {
        throw new ToolArgsError([`模型 "${model}" 是视频模型，请改用 generate_video。`])
      }

      const cwd = exec.agent
        ? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
        : ctx.fs.processPath(await ctx.fs.resolve('.', { signal: exec.signal }))
      const sandboxPolicy = resolveSandboxPolicy(ctx, exec)
      const outputPlan = await resolveOutputPlan(ctx, cwd, args.output_path, access.mediaOutputDir(), IMAGE_EXTENSIONS, exec.signal)
      const probePath = outputPlan.mode === 'file' ? outputPlan.path : join(outputPlan.dir, 'image.png')
      await ensureWritableBeforeBilling(ctx, await ctx.fs.resolve(probePath, { signal: exec.signal }), sandboxPolicy, exec.signal)

      const baseLimits = access.imageUploadLimits()
      const limits: ImageUploadLimits = group.platform === 'grok'
        ? { ...baseLimits, maxCount: Math.min(baseLimits.maxCount, 5) }
        : baseLimits
      const references = args.reference_images && args.reference_images.length > 0
        ? await readReferenceImages(ctx, args.reference_images, cwd, limits, exec.signal)
        : undefined

      const request: ImageRequest = {
        groupId: group.id,
        model,
        prompt,
        count,
        size,
        ...(references ? { references } : {}),
      }

      const maxBytes = access.mediaDownloadLimitBytes()
      const asyncSupported = ['openai', 'grok'].includes(group.platform)
      let taskId: string | undefined
      let sources: Array<{ source: string; revisedPrompt: string | null }>

      if (args.background === true) {
        const receipt = unwrapResult(await access.submitTask({ kind: 'image', input: request }, exec.signal), '提交后台生图任务失败')
        taskId = receipt.task.id
        const urls = await pollUntilTerminal(
          access, receipt.task.key, receipt.task.id, '后台生图', '生图', access.imageTimeoutMs(), exec.signal,
        )
        sources = urls.map(url => ({ source: url, revisedPrompt: null }))
      } else if (args.background === undefined && asyncSupported) {
        const submitted = await access.submitTask({ kind: 'image', input: request }, exec.signal)
        if (submitted.ok) {
          taskId = submitted.data.task.id
          const urls = await pollUntilTerminal(
            access, submitted.data.task.key, submitted.data.task.id, '后台生图', '生图', access.imageTimeoutMs(), exec.signal,
          )
          sources = urls.map(url => ({ source: url, revisedPrompt: null }))
        } else if (submitted.error === 'unavailable') {
          const generated = unwrapResult(await access.generateImages(request, exec.signal), '生图失败')
          sources = generated.images.map(item => ({ source: item.source, revisedPrompt: item.revisedPrompt }))
        } else {
          unwrapResult(submitted, '提交后台生图任务失败')
          sources = []
        }
      } else {
        const generated = unwrapResult(await access.generateImages(request, exec.signal), '生图失败')
        sources = generated.images.map(item => ({ source: item.source, revisedPrompt: item.revisedPrompt }))
      }

      const stamp = timestampSlug()
      const files: Array<{ path: string; relativePath: string; mime: string; bytes: number; revisedPrompt?: string }> = []
      for (let i = 0; i < sources.length; i++) {
        const item = sources[i]
        if (item === undefined) continue
        const { bytes, mime } = await resolveImageOutputBytes(item.source, maxBytes, exec.signal, access.fetchMedia)
        const ext = extensionForImageMime(mime)
        const defaultName = sources.length === 1 ? `img-${stamp}` : `img-${stamp}-${i + 1}`
        const written = await writeUniqueOrExplicitFile(
          ctx, outputPlan, defaultName, ext, i, sources.length, bytes, sandboxPolicy, exec.signal,
        )
        files.push({
          path: written.path,
          relativePath: toDisplayRelative(cwd, written.path),
          mime,
          bytes: written.bytes,
          ...(item.revisedPrompt ? { revisedPrompt: item.revisedPrompt } : {}),
        })
      }

      return {
        groupId: group.id,
        model,
        ...(taskId ? { taskId } : {}),
        files,
      }
    },
  })

  const videoTool = defineTool({
    name: 'generate_video',
    description: 'Generate a video with MiniMax H3 using the signed-in WSS account, wait until completion, and save the MP4 file to the workspace.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Detailed prompt describing the video to generate.' },
      model: { type: 'string', description: 'MiniMax H3 model ID or declared video alias; defaults to the first available video model or MiniMax-H3.' },
      group_id: { type: 'string', description: 'Authorized video group ID from list_media_models; omits to auto-select.' },
      duration: { type: 'integer', description: 'Video duration in seconds, positive integer (default: 5).' },
      resolution: { type: 'string', description: 'Output resolution supported by the model (e.g. 480P, 768P, 2K; default: 768P when supported).' },
      ratio: { type: 'string', description: 'Aspect ratio such as 16:9, 9:16, 1:1, 4:3, or 3:4 (default: 16:9).' },
      first_frame: { type: 'string', description: 'Optional public HTTP(S) image URL for the first frame.' },
      last_frame: { type: 'string', description: 'Optional public HTTP(S) image URL for the last frame.' },
      reference_images: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional public HTTP(S) reference image URLs.',
      },
      reference_videos: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional public HTTP(S) reference video URLs.',
      },
      output_path: {
        type: 'string',
        description: 'Optional workspace-relative or absolute directory or .mp4 file path; defaults to the configured generated directory.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          groupId: { type: 'string', required: true },
          model: { type: 'string', required: true },
          taskId: { type: 'string', required: true },
          status: { type: 'string', enum: ['completed'], required: true },
          path: { type: 'string', required: true },
          relativePath: { type: 'string', required: true },
          bytes: { type: 'integer', required: true },
          duration: { type: 'integer', required: true },
          resolution: { type: 'string', required: true },
          ratio: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `已生成视频并保存到 ${value.relativePath}（模型：${value.model}，${value.resolution} / ${value.ratio} / ${value.duration}s，${value.bytes} bytes，taskId: ${value.taskId}）。`,
      }],
      presentationMeta: (_args, value) => ({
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
      }),
    },
    async execute(args, exec) {
      if (!isVideoEnabled()) throw new Error('视频生成功能已在 WSS 设置中关闭。')
      if (!access.isSignedIn()) throw new Error(failureMessage('authorization'))
      const prompt = args.prompt.trim()
      if (prompt.length === 0) throw new ToolArgsError(['prompt 不能为空。'])
      const duration = args.duration ?? 5
      if (!Number.isInteger(duration) || duration < 1) {
        throw new ToolArgsError(['duration 必须是正整数（秒）。'])
      }
      const ratio = (args.ratio ?? '16:9').trim()
      if (!/^[1-9]\d*:[1-9]\d*$/u.test(ratio)) {
        throw new ToolArgsError(['ratio 必须为宽高比格式（例如 16:9、9:16、1:1）。'])
      }

      const group = selectGroup(access.groups(), 'video', args.group_id, access.selectedGroup())
      let model = args.model?.trim() ?? ''
      if (model.length === 0) {
        const listed = await access.getVideoModels(group.id, exec.signal)
        model = (listed.ok && listed.data[0]) ? listed.data[0] : 'MiniMax-H3'
      }
      const allowedResolutions = resolutionsForVideo(model)
      const resolution = (args.resolution ?? (allowedResolutions.includes('768P') ? '768P' : allowedResolutions[0] ?? '768P')).trim()
      if (!allowedResolutions.includes(resolution)) {
        throw new ToolArgsError([`模型 "${model}" 仅支持以下分辨率：${allowedResolutions.join(', ')}。`])
      }

      const cwd = exec.agent
        ? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
        : ctx.fs.processPath(await ctx.fs.resolve('.', { signal: exec.signal }))
      const sandboxPolicy = resolveSandboxPolicy(ctx, exec)
      const outputPlan = await resolveOutputPlan(ctx, cwd, args.output_path, access.mediaOutputDir(), VIDEO_EXTENSIONS, exec.signal)
      const probePath = outputPlan.mode === 'file' ? outputPlan.path : join(outputPlan.dir, 'video.mp4')
      await ensureWritableBeforeBilling(ctx, await ctx.fs.resolve(probePath, { signal: exec.signal }), sandboxPolicy, exec.signal)

      const request: VideoRequest = {
        groupId: group.id,
        model,
        prompt,
        duration,
        resolution,
        ratio,
        ...(args.first_frame?.trim() ? { firstFrame: args.first_frame.trim() } : {}),
        ...(args.last_frame?.trim() ? { lastFrame: args.last_frame.trim() } : {}),
        ...(args.reference_images && args.reference_images.length > 0
          ? { referenceImages: args.reference_images.map(item => item.trim()).filter(Boolean) }
          : {}),
        ...(args.reference_videos && args.reference_videos.length > 0
          ? { referenceVideos: args.reference_videos.map(item => item.trim()).filter(Boolean) }
          : {}),
      }

      const receipt = unwrapResult(await access.submitTask({ kind: 'video', input: request }, exec.signal), '提交 MiniMax 视频任务失败')
      const urls = await pollUntilTerminal(
        access, receipt.task.key, receipt.task.id, '视频生成', '视频生成', access.videoToolTimeoutMs(), exec.signal,
      )
      const videoUrl = urls[0]
      if (!videoUrl) {
        throw new Error(`视频任务（taskId: ${receipt.task.id}）已完成但未返回下载地址，请在侧栏「视频生成」面板查看。`)
      }

      const downloaded = await downloadBoundedBytes(videoUrl, access.mediaDownloadLimitBytes(), exec.signal, access.fetchMedia)
      const ext = extensionForVideo(videoUrl, downloaded.contentType)
      const defaultName = `video-${timestampSlug()}-${sanitizeFilenamePart(receipt.task.id)}`
      const written = await writeUniqueOrExplicitFile(
        ctx, outputPlan, defaultName, ext, 0, 1, downloaded.bytes, sandboxPolicy, exec.signal,
      )

      return {
        groupId: group.id,
        model,
        taskId: receipt.task.id,
        status: 'completed' as const,
        path: written.path,
        relativePath: toDisplayRelative(cwd, written.path),
        bytes: written.bytes,
        duration,
        resolution,
        ratio,
      }
    },
  })

  const reconcile = (): void => {
    const imageOn = isImageEnabled()
    const videoOn = isVideoEnabled()
    const anyOn = imageOn || videoOn

    if (anyOn && disposeListTool === undefined) {
      disposeListTool = ctx.tools.register(listTool)
    } else if (!anyOn && disposeListTool !== undefined) {
      disposeListTool()
      disposeListTool = undefined
    }

    if (imageOn && disposeImageTool === undefined) {
      disposeImageTool = ctx.tools.register(imageTool)
    } else if (!imageOn && disposeImageTool !== undefined) {
      disposeImageTool()
      disposeImageTool = undefined
    }

    if (videoOn && disposeVideoTool === undefined) {
      disposeVideoTool = ctx.tools.register(videoTool)
    } else if (!videoOn && disposeVideoTool !== undefined) {
      disposeVideoTool()
      disposeVideoTool = undefined
    }

    syncPrompt()
  }

  reconcile()
  ctx.effect(() => () => {
    disposeListTool?.()
    disposeImageTool?.()
    disposeVideoTool?.()
    disposePrompt?.()
    disposeListTool = undefined
    disposeImageTool = undefined
    disposeVideoTool = undefined
    disposePrompt = undefined
    lastPromptText = null
  }, 'sub2api:media-tools lifecycle')

  return { reconcile }
}
