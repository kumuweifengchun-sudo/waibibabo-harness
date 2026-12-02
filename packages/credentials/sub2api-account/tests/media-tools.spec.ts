/** Chat media generation tools: model discovery, image generation/editing, MiniMax H3 video polling, and workspace saving. */
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { registerMediaTools, type MediaToolsAccess } from '../src/media-tools.ts'
import type { ImageOutputId, MediaProgress, MediaTaskKey } from '../src/platform-types.ts'
import type { AccountGroup, Sub2apiGroupId } from '../src/types.ts'

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1, 1, 2, 3, 4])
const PNG_DATA_URL = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`
const MP4_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32])

const GROUPS: readonly AccountGroup[] = [
  { id: '3' as Sub2apiGroupId, name: 'Images', platform: 'openai', imageGeneration: true, videoGeneration: false },
  { id: '8' as Sub2apiGroupId, name: 'MiniMax', platform: 'minimax', imageGeneration: false, videoGeneration: true },
]

describe('sub2api chat media tools', () => {
  let root: string
  const contexts: Context[] = []

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dsh-sub2api-media-tools-')))
  })

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
    await rm(root, { recursive: true, force: true })
  })

  async function setup(options: {
    access?: Partial<MediaToolsAccess>
    sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  } = {}) {
    const ctx = new Context()
    contexts.push(ctx)
    if (options.sandboxMode) {
      ctx.provide('sandboxPolicy', {
        defaultMode: options.sandboxMode,
        resolve: () => ({ mode: options.sandboxMode, workspaceRoot: root }),
      } as never)
      await ctx.plugin(SandboxedFileSystem, { cwd: root }).await()
    } else {
      await ctx.plugin(LocalFileSystem, { cwd: root }).await()
    }
    ctx.provide('workingDirectory', {
      ensure: vi.fn(async () => root),
    } as never)
    await ctx.plugin(SystemPrompt).await()
    await ctx.plugin(ToolsService).await()

    const generateImages = vi.fn<MediaToolsAccess['generateImages']>(async () => ({
      ok: true,
      data: { images: [{ id: brandString<ImageOutputId>('img-1'), source: PNG_DATA_URL, revisedPrompt: 'refined cat' }] },
    }))
    const submitTask = vi.fn<MediaToolsAccess['submitTask']>(async submission => ({
      ok: true,
      data: {
        saved: true,
        task: {
          key: brandString<MediaTaskKey>('task-key-1'),
          id: submission.kind === 'video' ? 'vid-123' : 'img-task-1',
          groupId: submission.input.groupId,
          model: submission.input.model,
          kind: submission.kind,
          createdAt: Date.now(),
        },
      },
    }))
    const pollTask = vi.fn<MediaToolsAccess['pollTask']>(async () => ({
      ok: true,
      data: { status: 'completed', urls: ['https://cdn.example/out.mp4'] },
    }))
    const fetchMedia = vi.fn<typeof globalThis.fetch>(async (input) => {
      const url = String(input)
      if (url.endsWith('.mp4')) return new Response(MP4_BYTES, { status: 200, headers: { 'content-type': 'video/mp4' } })
      return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } })
    })

    const access: MediaToolsAccess = {
      isSignedIn: () => true,
      groups: () => GROUPS,
      selectedGroup: () => '3' as Sub2apiGroupId,
      imageUploadLimits: () => ({ maxCount: 16, maxBytes: 20 * 1024 * 1024 }),
      mediaPollIntervalMs: () => 5,
      mediaOutputDir: () => 'generated',
      videoToolTimeoutMs: () => 5000,
      imageTimeoutMs: () => 5000,
      mediaDownloadLimitBytes: () => 20 * 1024 * 1024,
      getImageModels: vi.fn(async () => ({ ok: true as const, data: ['gpt-image-2', 'flux-2'] })),
      getVideoModels: vi.fn(async () => ({ ok: true as const, data: ['MiniMax-H3', 'MiniMax-H3-Highspeed'] })),
      generateImages,
      submitTask,
      pollTask,
      fetchMedia,
      ...options.access,
    }

    const handle = registerMediaTools(ctx, access)

    const call = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
      executeToolFixture(ctx, {
        callId: brandString<ToolCallId>(`call-${name}`),
        name,
        arguments: args,
        signal: signal ?? new AbortController().signal,
      })

    return {
      ctx,
      handle,
      access,
      call,
      generateImages: access.generateImages,
      submitTask: access.submitTask,
      pollTask: access.pollTask,
      fetchMedia: access.fetchMedia,
    }
  }

  it('lists authorized image and MiniMax H3 video models', async () => {
    const { call } = await setup()
    const result = await call('list_media_models', {})
    expect(result.isError).toBe(false)
    expect(result.value).toEqual({
      imageGroups: [{ groupId: '3', name: 'Images', platform: 'openai', models: ['gpt-image-2', 'flux-2'], maxReferenceImages: 16 }],
      videoGroups: [{
        groupId: '8', name: 'MiniMax', platform: 'minimax',
        models: [
          { id: 'MiniMax-H3', resolutions: ['768P', '2K'] },
          { id: 'MiniMax-H3-Highspeed', resolutions: ['480P', '768P'] },
        ],
      }],
    })
  })

  it('generates images synchronously when background=false, saves to workspace, and exposes presentationMeta', async () => {
    const { call, generateImages, submitTask } = await setup()
    const result = await call('generate_image', { prompt: 'a calm cat', size: '1024x1024', output_path: 'generated/cat.png', background: false })
    expect(result.isError).toBe(false)
    expect(submitTask).not.toHaveBeenCalled()
    expect(generateImages).toHaveBeenCalledWith(expect.objectContaining({
      groupId: '3', model: 'gpt-image-2', prompt: 'a calm cat', count: 1, size: '1024x1024',
    }), expect.any(AbortSignal))
    const savedPath = join(root, 'generated', 'cat.png')
    expect(new Uint8Array(await readFile(savedPath))).toEqual(PNG_BYTES)
    expect(result.meta).toMatchObject({
      kind: 'sub2api-image',
      groupId: '3',
      model: 'gpt-image-2',
      files: [{
        path: savedPath,
        relativePath: 'generated/cat.png',
        mime: 'image/png',
        bytes: PNG_BYTES.byteLength,
        revisedPrompt: 'refined cat',
      }],
    })
  })

  it('prefers async image generation by default on OpenAI groups and safely falls back to sync only on unavailable', async () => {
    const asyncSetup = await setup({
      access: {
        pollTask: vi.fn(async () => ({ ok: true as const, data: { status: 'completed' as const, urls: ['https://cdn.example/async.png'] } })),
      },
    })
    const asyncResult = await asyncSetup.call('generate_image', { prompt: 'async apple', output_path: 'generated/async.png' })
    expect(asyncResult.isError).toBe(false)
    expect(asyncSetup.submitTask).toHaveBeenCalledTimes(1)
    expect(asyncSetup.generateImages).not.toHaveBeenCalled()
    expect(asyncResult.meta).toMatchObject({ taskId: 'img-task-1', model: 'gpt-image-2' })

    const fallbackSetup = await setup({
      access: {
        submitTask: vi.fn(async () => ({ ok: false as const, error: 'unavailable' as const })),
      },
    })
    const fallbackResult = await fallbackSetup.call('generate_image', { prompt: 'sync fallback', output_path: 'generated/fallback.png' })
    expect(fallbackResult.isError).toBe(false)
    expect(fallbackSetup.submitTask).toHaveBeenCalledTimes(1)
    expect(fallbackSetup.generateImages).toHaveBeenCalledTimes(1)
  })

  it('prefers groups with dedicated image models over the active chat group when group_id is omitted', async () => {
    const multiGroups: readonly AccountGroup[] = [
      { id: '18' as Sub2apiGroupId, name: 'Chat Grok', platform: 'grok', imageGeneration: true, videoGeneration: false },
      { id: '15' as Sub2apiGroupId, name: 'Dedicated Images', platform: 'openai', imageGeneration: true, videoGeneration: false },
    ]
    const { call, generateImages } = await setup({
      access: {
        groups: () => multiGroups,
        selectedGroup: () => '18' as Sub2apiGroupId,
        getImageModels: vi.fn(async groupId => ({
          ok: true as const,
          data: groupId === '15' ? ['gpt-image-2.6-sunburst'] : ['grok-4.7'],
        })),
      },
    })
    const result = await call('generate_image', { prompt: 'red apple', background: false })
    expect(result.isError).toBe(false)
    expect(generateImages).toHaveBeenCalledWith(expect.objectContaining({
      groupId: '15',
      model: 'gpt-image-2.6-sunburst',
    }), expect.any(AbortSignal))
  })

  it('dynamically registers and removes image/video tools when feature flags toggle', async () => {
    let imageEnabled = true
    let videoEnabled = true
    const { ctx, handle } = await setup({
      access: {
        isImageEnabled: () => imageEnabled,
        isVideoEnabled: () => videoEnabled,
      },
    })
    expect(ctx.tools.get('list_media_models')).toBeDefined()
    expect(ctx.tools.get('generate_image')).toBeDefined()
    expect(ctx.tools.get('generate_video')).toBeDefined()

    imageEnabled = false
    handle.reconcile()
    expect(ctx.tools.get('list_media_models')).toBeDefined()
    expect(ctx.tools.get('generate_image')).toBeUndefined()
    expect(ctx.tools.get('generate_video')).toBeDefined()

    videoEnabled = false
    handle.reconcile()
    expect(ctx.tools.get('list_media_models')).toBeUndefined()
    expect(ctx.tools.get('generate_image')).toBeUndefined()
    expect(ctx.tools.get('generate_video')).toBeUndefined()

    imageEnabled = true
    videoEnabled = true
    handle.reconcile()
    expect(ctx.tools.get('list_media_models')).toBeDefined()
    expect(ctx.tools.get('generate_image')).toBeDefined()
    expect(ctx.tools.get('generate_video')).toBeDefined()
  })

  it('loads local reference images (including extensionless chat attachment paths) and downloads remote URL outputs', async () => {
    const refPath = join(root, 'f5f6cae9a26a2aa83934b83141524b15')
    await writeFile(refPath, PNG_BYTES)
    const { call, generateImages, fetchMedia } = await setup({
      access: {
        generateImages: vi.fn(async () => ({
          ok: true as const,
          data: { images: [{ id: brandString<ImageOutputId>('img-2'), source: 'https://cdn.example/edited.png', revisedPrompt: null }] },
        })),
      },
    })
    const result = await call('generate_image', { prompt: 'make it snowy', reference_images: [refPath], background: false })
    expect(result.isError).toBe(false)
    expect(generateImages).toHaveBeenCalledWith(expect.objectContaining({
      references: [expect.objectContaining({ name: 'f5f6cae9a26a2aa83934b83141524b15.png', mime: 'image/png' })],
    }), expect.any(AbortSignal))
    expect(fetchMedia).toHaveBeenCalledWith('https://cdn.example/edited.png', expect.any(Object))
    const value = result.value as { files: Array<{ path: string; relativePath: string }> }
    expect(value.files[0]?.relativePath.startsWith('generated/img-')).toBe(true)
    expect(new Uint8Array(await readFile(value.files[0]!.path))).toEqual(PNG_BYTES)
  })

  it('refuses read-only sandbox before making any billable image or video request', async () => {
    const { call, generateImages, submitTask } = await setup({ sandboxMode: 'read-only' })
    const imgResult = await call('generate_image', { prompt: 'blocked image' })
    expect(imgResult.isError).toBe(true)
    expect(generateImages).not.toHaveBeenCalled()

    const vidResult = await call('generate_video', { prompt: 'blocked video' })
    expect(vidResult.isError).toBe(true)
    expect(submitTask).not.toHaveBeenCalled()
  })

  it('submits a MiniMax H3 video task, polls through pending + transient errors, and saves the MP4 locally', async () => {
    const responses: Array<{ ok: true; data: MediaProgress } | { ok: false; error: 'network' }> = [
      { ok: true, data: { status: 'pending' } },
      { ok: false, error: 'network' },
      { ok: true, data: { status: 'completed', urls: ['https://cdn.example/waves.mp4'] } },
    ]
    let polls = 0
    const { call, submitTask, pollTask } = await setup({
      access: {
        pollTask: vi.fn(async () => responses[Math.min(polls++, responses.length - 1)]!),
      },
    })

    const result = await call('generate_video', {
      prompt: 'Ocean waves at sunset',
      duration: 6,
      resolution: '768P',
      ratio: '16:9',
      output_path: 'generated/waves.mp4',
    })

    expect(result.isError).toBe(false)
    expect(submitTask).toHaveBeenCalledTimes(1)
    expect(pollTask).toHaveBeenCalledTimes(3)
    const savedPath = join(root, 'generated', 'waves.mp4')
    expect(new Uint8Array(await readFile(savedPath))).toEqual(MP4_BYTES)
    expect(result.meta).toEqual({
      kind: 'sub2api-video',
      groupId: '8',
      model: 'MiniMax-H3',
      taskId: 'vid-123',
      path: savedPath,
      relativePath: 'generated/waves.mp4',
      bytes: MP4_BYTES.byteLength,
      duration: 6,
      resolution: '768P',
      ratio: '16:9',
    })
  })

  it('reports the submitted taskId without resubmitting when video polling times out', async () => {
    const { call, submitTask } = await setup({
      access: {
        videoToolTimeoutMs: () => 25,
        mediaPollIntervalMs: () => 10,
        pollTask: vi.fn(async () => ({ ok: true as const, data: { status: 'pending' as const } })),
      },
    })
    const result = await call('generate_video', { prompt: 'Slow render' })
    expect(result.isError).toBe(true)
    expect(submitTask).toHaveBeenCalledTimes(1)
    const text = result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
    expect(text).toContain('vid-123')
    expect(text).toContain('切勿重复提交')
  })

  it('rejects unsupported resolution for MiniMax-H3-Highspeed before submitting', async () => {
    const { call, submitTask } = await setup()
    const result = await call('generate_video', {
      prompt: 'City lights',
      model: 'MiniMax-H3-Highspeed',
      resolution: '2K',
    })
    expect(result.isError).toBe(true)
    expect(submitTask).not.toHaveBeenCalled()
  })
})
