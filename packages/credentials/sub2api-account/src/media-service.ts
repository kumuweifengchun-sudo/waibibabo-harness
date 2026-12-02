/** Desktop-grant-owned submission and recovery of asynchronous media tasks. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { AccountError, type PlatformClient } from './http.ts'
import { imageRequest } from './images.ts'
import { isVideoModel } from './media-models.ts'
import { mediaProgress, submittedTaskId, videoRequest } from './media-tasks.ts'
import type { AccountGroup, Sub2apiGroupId } from './types.ts'
import type { ImageUploadLimits, MediaProgress, MediaReceipt, MediaSubmission, MediaTask, MediaTaskKey, PlatformResult } from './platform-types.ts'

interface MediaAccess {
  owner: () => string | undefined
  group: (id: Sub2apiGroupId) => AccountGroup | undefined
  run: <T>(operation: () => Promise<T>, mutation?: boolean) => Promise<PlatformResult<T>>
  gateway: (group: Sub2apiGroupId, owner: string) => Promise<{ client: PlatformClient; token: string }>
  videoModels: (group: Sub2apiGroupId, signal?: AbortSignal) => Promise<readonly string[]>
  receipts: (owner: string, change?: (tasks: MediaTask[]) => MediaTask[]) => Promise<MediaTask[]>
  uploadLimits: ImageUploadLimits
  timeoutMs: number
  responseBytes: number
}

/** Only receipts issued under the current grant can be queried, including after a Host restart. */
export class Sub2apiMedia extends TypertRemoteService {
  private readonly submitting = new Set<string>()
  private readonly unsaved = new Map<MediaTaskKey, { owner: string; task: MediaTask }>()
  private receiptOwner: string | undefined

  /** Bind the media service to its account instance.
   * @param ctx - Owning account plugin context.
   * @param access - Grant-scoped gateway and receipt access.
   */
  constructor(ctx: Context, private readonly access: MediaAccess) { super(ctx, 'sub2apiMedia') }

  private owner(): string {
    const owner = this.access.owner()
    if (owner !== this.receiptOwner) { this.unsaved.clear(); this.receiptOwner = owner }
    if (!owner) throw new AccountError('authorization')
    return owner
  }

  /** List H3 models for the selected video group.
   * @param group - Video-enabled group.
   * @param signal - Client cancellation.
   * @returns known H3 models in the group's catalog.
   */
  @Remote
  videoModels(group: Sub2apiGroupId, signal?: AbortSignal): Promise<PlatformResult<readonly string[]>> {
    return this.access.run(async () => {
      if (!this.access.group(group)?.videoGeneration) throw new AccountError('unavailable')
      return this.access.videoModels(group, signal)
    })
  }

  /** Submit an image or video task once and retain its receipt under the current grant.
   * @param input - Media type and generation settings.
   * @returns the accepted task and its local persistence state.
   */
  @Remote
  submit(input: MediaSubmission): Promise<PlatformResult<MediaReceipt>> {
    return this.access.run(async () => {
      const owner = this.owner()
      const flight = owner + '/' + input.kind
      if (this.submitting.has(flight)) throw new AccountError('busy')
      this.submitting.add(flight)
      try {
        return await this.submitTask(owner, input)
      } finally { this.submitting.delete(flight) }
    }, true)
  }

  /** Submit an image or video task on behalf of an agent tool without contending with the UI panel lock.
   * @param input - Media type and generation settings.
   * @param signal - Cooperative cancellation for the submission request.
   * @returns the accepted task and its local persistence state.
   */
  submitForTool(input: MediaSubmission, signal?: AbortSignal): Promise<PlatformResult<MediaReceipt>> {
    return this.access.run(async () => this.submitTask(this.owner(), input, signal), true)
  }

  private async submitTask(owner: string, input: MediaSubmission, signal?: AbortSignal): Promise<MediaReceipt> {
    const { groupId, model } = input.input
    const group = this.access.group(groupId)
    if (!group || (input.kind === 'video' ? !group.videoGeneration
      : !group.imageGeneration || !['grok', 'openai'].includes(group.platform) || isVideoModel(model))) throw new AccountError('unavailable')
    const uploadLimits = group.platform === 'grok'
      ? { ...this.access.uploadLimits, maxCount: Math.min(this.access.uploadLimits.maxCount, 5) }
      : this.access.uploadLimits
    const request = input.kind === 'video' ? { path: '/v2/video_generation', body: videoRequest(input.input) }
      : imageRequest(input.input, uploadLimits)
    const { client, token } = await this.access.gateway(groupId, owner)
    const raw = await client.request(input.kind === 'image' ? request.path + '/async' : request.path,
      { token, body: request.body, timeoutMs: this.access.timeoutMs, ...(signal && { signal }) })
    const task: MediaTask = { key: randomUUID() as MediaTaskKey, id: submittedTaskId(raw), groupId, model: model.trim(),
      kind: input.kind, createdAt: Date.now() }
    if (this.owner() !== owner) throw new AccountError('authorization')
    try {
      await this.access.receipts(owner, tasks => [task, ...tasks])
    } catch (error) {
      if (!(error instanceof AccountError) || error.code !== 'storage') throw error
      this.unsaved.set(task.key, { owner, task })
      return { task, saved: false }
    }
    return { task, saved: true }
  }

  /** Read task history without querying a gateway.
   * @returns receipts retained under the current desktop grant.
   */
  @Remote
  list(): Promise<PlatformResult<readonly MediaTask[]>> {
    return this.access.run(async () => {
      const owner = this.owner()
      return [...[...this.unsaved.values()].filter(item => item.owner === owner).map(item => item.task),
        ...await this.access.receipts(owner)]
    })
  }

  /** Query a retained task with its original group lease.
   * @param key - Local receipt from this grant.
   * @param signal - Client cancellation.
   * @returns current gateway status and completed media URLs.
   */
  @Remote
  poll(key: MediaTaskKey, signal?: AbortSignal): Promise<PlatformResult<MediaProgress>> {
    return this.access.run(async () => {
      const owner = this.owner()
      const pending = this.unsaved.get(key)
      const task = pending?.owner === owner ? pending.task : (await this.access.receipts(owner)).find(item => item.key === key)
      if (!task || !this.access.group(task.groupId)) throw new AccountError('unavailable')
      const { client, token } = await this.access.gateway(task.groupId, owner)
      const path = task.kind === 'video' ? '/v2/query/video_generation/' : '/v1/images/tasks/'
      const response = await client.request(path + task.id, { token, maxBytes: this.access.responseBytes, ...(signal && { signal }) })
      return mediaProgress(task, response)
    })
  }

  /** Remove the local receipt. The gateway task continues independently.
   * @param key - Local receipt to forget.
   * @returns a success result after removal.
   */
  @Remote
  forget(key: MediaTaskKey): Promise<PlatformResult<null>> {
    return this.access.run(async () => {
      const owner = this.owner()
      await this.access.receipts(owner, tasks => tasks.filter(task => task.key !== key))
      if (this.unsaved.get(key)?.owner === owner) this.unsaved.delete(key)
      return null
    })
  }
}
