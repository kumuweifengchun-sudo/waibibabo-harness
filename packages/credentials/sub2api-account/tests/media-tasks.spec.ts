/** Grant-scoped media receipts and native H3 and async image calls through the real Host. */
import { expect, it } from 'vitest'
import { accountFixture } from './account-fixture.ts'
import type { Sub2apiGroupId } from '../src/types.ts'
import type { MediaSubmission } from '../src/platform-types.ts'

const video: MediaSubmission = { kind: 'video', input: { groupId: '8' as Sub2apiGroupId, model: 'MiniMax-H3',
  prompt: 'Waves', duration: 5, ratio: '16:9', resolution: '768P', firstFrame: 'https://media.example/frame.png' } }
const picture: MediaSubmission = { kind: 'image', input: { groupId: '3' as Sub2apiGroupId, model: 'gpt-image-2',
  prompt: 'Waves', count: 1, size: '' } }

it.each(['minimax', 'composite'])('uses the advertised video alias in %s without offering it for chat or images', async (platform) => {
  const alias = 'movie-alias'
  const f = await accountFixture({ protocol: 'auto', models: [alias, 'MiniMax-M2'],
    groups: [{ id: 8, name: 'Media', platform, allow_image_generation: true }],
    modelMetadata: { [alias]: { supported_endpoints: ['/v2/video_generation'] } }, feature: (req, res) => {
      if (req.url !== '/v2/video_generation') return false
      res.end(JSON.stringify({ task_id: 'alias-video' }))
      return true
    } })
  const state = await f.account.signInWithPassword('user@example.com', 'password')
  expect(state.models).toEqual(['MiniMax-M2'])
  expect(await f.context.sub2apiMedia.videoModels(video.input.groupId)).toEqual({ ok: true, data: [alias] })
  if (platform === 'composite') expect(await f.account.getImageModels(video.input.groupId)).toEqual({ ok: true, data: ['MiniMax-M2'] })
  expect(await f.context.sub2apiMedia.submit({ kind: 'video', input: { ...video.input, model: alias } })).toMatchObject({ ok: true })
  expect(f.requests.find(request => request.path === '/v2/video_generation')?.body.model).toBe(alias)
})

it('resumes video and image receipts after reload and queries only with the creating group lease', async () => {
  const f = await accountFixture({ protocol: 'auto', models: ['gpt-5.1', 'MiniMax-H3'], groups: [
    { id: 3, name: 'Images', platform: 'openai', allow_image_generation: true },
    { id: 8, name: 'Videos', platform: 'minimax', allow_image_generation: true }], feature: (req, res, bytes) => {
    let data: object
    switch (req.url) {
      case '/api/v1/desktop/key': {
        const body = JSON.parse(bytes.toString()) as { group_id: number }
        data = { code: 0, data: { id: body.group_id, group_id: body.group_id, key: `lease-${body.group_id}`, expires_at: '2099-01-01T00:00:00Z' } }
        break
      }
      case '/v2/video_generation': data = { task_id: 'v.123' }; break
      case '/v2/query/video_generation/v.123': data = { task: { id: 'v.123', status: 'succeeded', content: { url: 'https://cdn.example/movie.mp4' } } }; break
      case '/v1/images/generations/async': data = { task_id: 'imgtask_1', status: 'processing' }; break
      case '/v1/images/tasks/imgtask_1': data = { task_id: 'imgtask_1', status: 'completed', result: { data: [{ url: 'https://cdn.example/image.png' }] } }; break
      default: return false
    }
    res.end(JSON.stringify(data))
    return true
  } })
  await f.account.signInWithPassword('user@example.com', 'password')
  const media = f.context.sub2apiMedia
  expect(await media.videoModels(video.input.groupId)).toMatchObject({ ok: true, data: ['MiniMax-H3'] })
  const v = await media.submit(video)
  const i = await media.submit(picture)
  if (!v.ok || !i.ok) throw new Error('Task submission failed')
  expect(v.data.saved && i.data.saved).toBe(true)
  expect(f.requests.find(req => req.path === '/v2/video_generation')).toMatchObject({ authorization: 'Bearer lease-8',
    body: { model: 'MiniMax-H3', content: [{ type: 'text', text: 'Waves' }, { type: 'image_url', role: 'first_frame' }] } })
  const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
  await entry.update({ disabled: true })
  await entry.update({ disabled: false })
  await f.context.sub2apiAccount.getState()
  const restored = f.context.sub2apiMedia
  expect(await restored.list()).toMatchObject({ ok: true, data: [i.data.task, v.data.task] })
  expect(await restored.poll(v.data.task.key)).toMatchObject({ ok: true, data: { status: 'completed', urls: ['https://cdn.example/movie.mp4'] } })
  expect(await restored.poll(i.data.task.key)).toMatchObject({ ok: true, data: { status: 'completed', urls: ['https://cdn.example/image.png'] } })
  expect(f.requests.find(req => req.path === '/v1/images/tasks/imgtask_1')?.authorization).toBe('Bearer lease-3')
  expect(f.requests.find(req => req.path === '/v2/query/video_generation/v.123')?.authorization).toBe('Bearer lease-8')
  expect(await restored.forget(i.data.task.key)).toMatchObject({ ok: true })
  expect(await restored.poll(i.data.task.key)).toMatchObject({ ok: false, error: 'unavailable' })
  await f.context.sub2apiAccount.signOut()
  await f.context.sub2apiAccount.signInWithPassword('other@example.com', 'password')
  expect(await restored.list()).toMatchObject({ ok: true, data: [] })
  expect(await restored.poll(v.data.task.key)).toMatchObject({ ok: false, error: 'unavailable' })
  expect(f.requests.filter(req => req.path === '/v2/video_generation')).toHaveLength(1)
})

it('keeps disabled async submission separate from the synchronous billing endpoint', async () => {
  const f = await accountFixture({ groups: [{ id: 3, name: 'Images', platform: 'openai', allow_image_generation: true }] })
  await f.account.signInWithPassword('user@example.com', 'password')
  expect(await f.context.sub2apiMedia.submit(picture)).toMatchObject({ ok: false, error: 'unavailable' })
  expect(await f.context.sub2apiMedia.submit(video)).toMatchObject({ ok: false, error: 'unavailable' })
  expect(f.requests.some(req => req.path === '/v1/images/generations' || req.path === '/v2/video_generation')).toBe(false)
})

it('defaults image and video features to enabled and persists toggles across reloads', async () => {
  const f = await accountFixture({ groups: [{ id: 3, name: 'Images', platform: 'openai', allow_image_generation: true }] })
  expect((await f.account.getState()).mediaFeatures).toEqual({ imageGenerationEnabled: true, videoGenerationEnabled: true })

  const updated = await f.account.setMediaFeatures({ imageGenerationEnabled: false, videoGenerationEnabled: true })
  expect(updated.mediaFeatures).toEqual({ imageGenerationEnabled: false, videoGenerationEnabled: true })

  const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
  await entry.update({ disabled: true })
  await entry.update({ disabled: false })
  expect((await f.context.sub2apiAccount.getState()).mediaFeatures).toEqual({ imageGenerationEnabled: false, videoGenerationEnabled: true })
})
