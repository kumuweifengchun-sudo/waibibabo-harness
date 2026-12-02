// @vitest-environment jsdom
/** Inline chat media tool views for generated images and MiniMax H3 videos. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GenerateImageToolView, GenerateVideoToolView, type MediaToolViewProps } from '../src/client/MediaToolViews.tsx'
import { MediaFeaturesCard, type MediaFeaturesCardProps } from '../src/client/MediaFeaturesCard.tsx'
import { zh, type AccountKey } from '../src/client/locales.ts'

function translate(key: AccountKey, params?: Record<string, string | number>): string {
  let text = zh[key]
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.replaceAll(`{${name}}`, String(value))
    }
  }
  return text
}

function baseProps(toolName: string): Omit<MediaToolViewProps, 'phase' | 'block'> {
  const props: Partial<Omit<MediaToolViewProps, 'phase' | 'block'>> = {
    useDisclosure: () => ({ open: false, setOpen: vi.fn(), toggle: vi.fn() }) as never,
    callId: 'call-1',
    toolName,
    cwd: '/workspace',
    openFile: vi.fn(),
    loadImage: vi.fn(async () => 'blob:mock'),
    downloadMedia: vi.fn(async () => {}),
    t: translate as MediaToolViewProps['t'],
  }
  return props as Omit<MediaToolViewProps, 'phase' | 'block'>
}

describe('MediaToolViews', () => {
  afterEach(() => {
    cleanup()
  })

  it('renders running state and completed image gallery with lightbox and actions', () => {
    const runningProps: MediaToolViewProps = {
      ...baseProps('generate_image'),
      phase: 'start',
      block: {
        phase: 'start',
        callId: 'call-1',
        name: 'generate_image',
        args: {} as never,
        argsRaw: JSON.stringify({ prompt: 'a sunset over snow', model: 'gpt-image-2' }),
        turn: 1,
        step: 1,
        time: Date.now(),
        subCalls: [],
      },
    }

    const { rerender } = render(<GenerateImageToolView {...runningProps} />)
    expect(screen.getAllByText('正在生成图片…').length).toBeGreaterThan(0)
    expect(screen.getByText('a sunset over snow')).toBeTruthy()

    const openFile = vi.fn()
    const downloadMedia = vi.fn(async () => {})
    const settledProps: MediaToolViewProps = {
      ...baseProps('generate_image'),
      openFile,
      downloadMedia,
      phase: 'result',
      block: {
        kind: 'tool-result',
        seq: 1,
        time: Date.now(),
        callId: 'call-1',
        name: 'generate_image',
        args: {} as never,
        call: { name: 'generate_image', argsRaw: JSON.stringify({ prompt: 'a sunset over snow' }) },
        callTime: Date.now(),
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        meta: {
          kind: 'sub2api-image',
          groupId: '3',
          model: 'gpt-image-2',
          files: [{
            path: '/workspace/generated/cat.png',
            relativePath: 'generated/cat.png',
            mime: 'image/png',
            bytes: 128,
            revisedPrompt: 'vivid sunset cat',
          }],
        },
        subCalls: [],
      },
    }

    rerender(<GenerateImageToolView {...settledProps} />)
    expect(screen.getByText('已生成 1 张图片')).toBeTruthy()
    const img = screen.getByRole('img')
    expect(img.getAttribute('src')).toContain('/api/file?path=%2Fworkspace%2Fgenerated%2Fcat.png')

    fireEvent.click(screen.getByRole('button', { name: '打开文件' }))
    expect(openFile).toHaveBeenCalledWith('/workspace/generated/cat.png')

    fireEvent.click(screen.getByRole('button', { name: '下载文件' }))
    expect(downloadMedia).toHaveBeenCalledWith(expect.stringContaining('/api/file?path=%2Fworkspace%2Fgenerated%2Fcat.png'), 'cat.png', 'image/png')

    fireEvent.click(screen.getByRole('button', { name: '放大第 1 张图片' }))
    expect(screen.getByRole('dialog', { name: '图片预览' })).toBeTruthy()
  })

  it('renders an inline HTML5 video player for completed MiniMax H3 video results and displays errors clearly', () => {
    const openFile = vi.fn()
    const downloadMedia = vi.fn(async () => {})
    const settledProps: MediaToolViewProps = {
      ...baseProps('generate_video'),
      openFile,
      downloadMedia,
      phase: 'result',
      block: {
        kind: 'tool-result',
        seq: 2,
        time: Date.now(),
        callId: 'call-2',
        name: 'generate_video',
        args: {} as never,
        call: { name: 'generate_video', argsRaw: JSON.stringify({ prompt: 'ocean waves' }) },
        callTime: Date.now(),
        content: [{ type: 'text', text: 'ok' }],
        isError: false,
        meta: {
          kind: 'sub2api-video',
          groupId: '8',
          model: 'MiniMax-H3',
          taskId: 'vid-123',
          path: '/workspace/generated/waves.mp4',
          relativePath: 'generated/waves.mp4',
          bytes: 2048,
          duration: 5,
          resolution: '768P',
          ratio: '16:9',
        },
        subCalls: [],
      },
    }

    const { container, rerender } = render(<GenerateVideoToolView {...settledProps} />)
    expect(screen.getByText('已生成视频')).toBeTruthy()
    const video = container.querySelector('video')
    expect(video).toBeTruthy()
    expect(video?.getAttribute('controls')).not.toBeNull()
    expect(video?.getAttribute('src')).toContain('/api/file?path=%2Fworkspace%2Fgenerated%2Fwaves.mp4')

    fireEvent.click(screen.getByRole('button', { name: '打开文件' }))
    expect(openFile).toHaveBeenCalledWith('/workspace/generated/waves.mp4')

    const errorProps: MediaToolViewProps = {
      ...baseProps('generate_video'),
      phase: 'result',
      block: {
        kind: 'tool-result',
        seq: 3,
        time: Date.now(),
        callId: 'call-3',
        name: 'generate_video',
        args: {} as never,
        call: null,
        callTime: null,
        content: [{ type: 'text', text: '视频生成轮询等待超时（taskId: vid-999）' }],
        isError: true,
        subCalls: [],
      },
    }

    rerender(<GenerateVideoToolView {...errorProps} />)
    expect(screen.getByText('视频生成失败')).toBeTruthy()
    expect(screen.getByText('视频生成轮询等待超时（taskId: vid-999）')).toBeTruthy()
  })

  it('renders MediaFeaturesCard switches enabled by default and persists toggles via setMediaFeatures', () => {
    const setMediaFeatures = vi.fn(async () => {})
    const state = {
      view: {
        mediaFeatures: { imageGenerationEnabled: true, videoGenerationEnabled: true },
      },
      busy: false,
      failed: false,
      loginVisible: false,
      usageVisible: false,
    }
    const props: Partial<MediaFeaturesCardProps> = {
      t: translate as MediaFeaturesCardProps['t'],
      useAccount: ((selector: (value: typeof state) => unknown) => selector(state)) as MediaFeaturesCardProps['useAccount'],
      setMediaFeatures,
    }

    render(<MediaFeaturesCard {...(props as MediaFeaturesCardProps)} />)
    const imageSwitch = screen.getByRole('switch', { name: '生图功能' })
    const videoSwitch = screen.getByRole('switch', { name: '视频生成功能' })
    expect(imageSwitch.getAttribute('aria-checked')).toBe('true')
    expect(videoSwitch.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(imageSwitch)
    expect(setMediaFeatures).toHaveBeenCalledWith({ imageGenerationEnabled: false, videoGenerationEnabled: true })

    fireEvent.click(videoSwitch)
    expect(setMediaFeatures).toHaveBeenCalledWith({ imageGenerationEnabled: true, videoGenerationEnabled: false })
  })
})
