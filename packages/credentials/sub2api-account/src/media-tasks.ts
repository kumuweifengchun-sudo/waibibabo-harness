/** Native async image and H3 video gateway requests. */
import { z } from 'zod'
import { AccountError, parse } from './http.ts'
import { imageResult } from './images.ts'
import { resolutionsForVideo } from './media-models.ts'
import type { MediaProgress, MediaTask, VideoRequest } from './platform-types.ts'

const taskId = z.string().regex(/^(?!\.+$)[\w.-]{1,128}$/u)
const mediaURL = z.url().refine((raw) => {
  const url = URL.parse(raw)
  return url !== null && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
})
const videoInput = z.object({
  model: z.string().trim().min(1).max(256), prompt: z.string().trim().min(1).max(32000),
  duration: z.number().int().positive(), resolution: z.string(), ratio: z.string().regex(/^[1-9]\d*:[1-9]\d*$/u),
  firstFrame: mediaURL.optional(), lastFrame: mediaURL.optional(),
  referenceImages: z.array(mediaURL).optional(), referenceVideos: z.array(mediaURL).optional(),
})

/** Schema for persisted task references scoped to a single desktop grant. */
export const storedMediaTask = z.object({
  key: z.uuid(), id: taskId, groupId: z.string().regex(/^[1-9]\d*$/u),
  kind: z.enum(['image', 'video']), model: z.string().min(1), createdAt: z.number().int().nonnegative(),
})

/** Build a native H3 task request.
 * @param input - User-selected video settings.
 * @returns validated JSON with the supplied references.
 */
export function videoRequest(input: VideoRequest): object {
  const parsed = videoInput.safeParse(input)
  if (!parsed.success || !resolutionsForVideo(parsed.data.model).includes(parsed.data.resolution)) throw new AccountError('validation')
  const { model, prompt, duration, resolution, ratio, firstFrame, lastFrame, referenceImages, referenceVideos } = parsed.data
  const image = (url: string, role: string) => ({ type: 'image_url', image_url: { url }, role })
  return { model, duration, resolution, ratio, content: [
    { type: 'text', text: prompt },
    ...(firstFrame ? [image(firstFrame, 'first_frame')] : []), ...(lastFrame ? [image(lastFrame, 'last_frame')] : []),
    ...(referenceImages ?? []).map(url => image(url, 'reference_image')),
    ...(referenceVideos ?? []).map(url => ({ type: 'video_url', video_url: { url }, role: 'reference_video' })),
  ] }
}

/** Read a receipt from the gateway's creation response.
 * @param raw - Gateway response.
 * @returns the validated task ID.
 */
export function submittedTaskId(raw: unknown): string { return parse(z.object({ task_id: taskId }), raw).task_id }

/** Read the status of the task identified by the original receipt.
 * @param task - Stored creation receipt.
 * @param raw - Gateway status response.
 * @returns current status and completed media URLs.
 */
export function mediaProgress(task: MediaTask, raw: unknown): MediaProgress {
  if (task.kind === 'image') {
    const status = parse(z.object({ task_id: taskId, status: z.enum(['processing', 'completed', 'failed']), result: z.unknown().optional() }), raw)
    if (status.task_id !== task.id) throw new AccountError('protocol')
    if (status.status === 'completed') return { status: 'completed', urls: imageResult(status.result).images.map(image => image.source) }
    return { status: status.status === 'processing' ? 'pending' : 'failed' }
  }
  const nested = z.object({ task: z.record(z.string(), z.unknown()) }).safeParse(raw)
  const video = parse(z.object({ id: taskId, status: z.enum(['queued', 'pending', 'processing', 'running', 'succeeded', 'failed', 'cancelled', 'expired']),
    content: z.unknown().optional() }), nested.success ? nested.data.task : raw)
  if (video.id !== task.id) throw new AccountError('protocol')
  switch (video.status) {
    case 'succeeded': return { status: 'completed', urls: [parse(z.object({ url: mediaURL }), video.content).url] }
    case 'failed': case 'expired': return { status: 'failed' }
    case 'cancelled': return { status: 'cancelled' }
    default: return { status: 'pending' }
  }
}
