/** Gateway capability discovery and Gemini preflight through the signed-in model adapter. */
import { expect, it } from 'vitest'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { antigravityBase } from '../src/model-capabilities.ts'
import type { Sub2apiGroupId } from '../src/types.ts'
import { accountFixture } from './account-fixture.ts'

const group = '3' as Sub2apiGroupId
const provider = 'sub2api-u7-g3'
const message = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

it('intersects the Codex catalog with ordinary group IDs and applies Kimi defaults on the wire', async () => {
  const model = 'k3.1-pro-highspeed'
  const f = await accountFixture({ protocol: 'auto', models: [model, 'MiniMax-H3', 'movie-alias', 'my-vision'], platform: 'composite',
    modelMetadata: { 'movie-alias': { supported_endpoints: ['/v2/video_generation'] } },
    feature: (req, res) => {
      if (!req.url?.includes('/models?client_version=')) return false
      res.end(JSON.stringify({ models: [
        { slug: model, input_modalities: ['text'], supported_reasoning_levels: ['low', 'high', 'max'].map(effort => ({ effort })), default_reasoning_level: 'high' },
        { slug: 'my-vision', input_modalities: ['text', 'image'] }, { slug: 'private-model' },
      ] }))
      return true
    } })
  expect((await f.account.signInWithPassword('user@example.com', 'password')).models).toEqual([model, 'my-vision'])
  expect(f.requests.some(req => req.path === '/api/v1/desktop/key')).toBe(false)
  const info = await f.context.llm.resolveModelInfo(provider, model)
  expect(info.reasoning?.efforts.map(item => item.id)).toEqual(['low', 'high', 'max'])
  expect(info.reasoning?.defaultEffort).toBe('high')
  expect(info.inputModalities).toEqual(['text'])
  expect((await f.context.llm.resolveModelInfo(provider, 'my-vision')).inputModalities).toContain('image')
  const prepared = await f.context.llm.prepareCall({ provider, model })
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [message('hi')] })) {
    if (chunk.type === 'finish') expect(chunk.reason.kind).toBe('stop')
  }
  expect(f.requests.find(req => req.path === '/v1/chat/completions')?.body).toMatchObject({ model, reasoning_effort: 'high' })
  expect(f.requests.find(req => req.query.includes('client_version'))?.authorization).toBe('Bearer desktop-access-1')
})

it.each(['antigravity', 'gemini', 'composite'])('offers sendable Gemini levels and counts long native requests in %s', async (platform) => {
  const model = 'gemini-4-carbon'
  let total = 2
  const f = await accountFixture({ protocol: 'auto', platform, models: [model], feature: (req, res) => {
    if (!req.url?.endsWith(':countTokens')) return false
    res.end(JSON.stringify({ totalTokens: total }))
    return true
  } })
  await f.account.signInWithPassword('user@example.com', 'password')
  await f.account.setModelLimitOverride(group, model, { contextWindow: 1024, maxInputTokens: 900, maxOutputTokens: 124 })
  const info = await f.context.llm.resolveModelInfo(provider, model)
  expect(info.reasoning?.efforts.map(item => item.id)).toEqual(['low', 'medium', 'high'])
  expect(info.inputModalities).toEqual(['text', 'image'])
  const run = async (text: string) => {
    const prepared = await f.context.llm.prepareCall({ provider, model, reasoningEffort: ReasoningEffortId('low') })
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [message(text)] })) {
      if (chunk.type === 'finish') return chunk.reason
    }
  }
  expect(await run('short')).toEqual({ kind: 'stop' })
  const counts = () => f.requests.filter(req => req.path.endsWith(':countTokens'))
  expect(counts()).toHaveLength(0)
  expect(await run('a'.repeat(2900))).toEqual({ kind: 'stop' })
  expect(counts()).toHaveLength(1)
  expect(counts()[0]?.body).toMatchObject({ generateContentRequest: { model: 'models/' + model,
    contents: [{ parts: [{ text: 'a'.repeat(2900) }] }] } })
  expect(counts()[0]?.authorization).toBe('Bearer short-inference-key')
  total = 901
  expect(await run('a'.repeat(2900))).toMatchObject({ kind: 'error', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } })
  expect(f.requests.filter(req => req.path.endsWith(':streamGenerateContent'))).toHaveLength(2)
  expect(f.requests.find(req => req.path.endsWith(':streamGenerateContent'))?.body.generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: 'LOW' } })
})

it('matches legacy tiers only to an exact authorized managed family', () => {
  const catalog = [{ id: 'first' }, { id: 'gemini-4-carbon' }, { id: 'my-model' }]
  expect(antigravityBase('gemini-4-carbon-tiered-low', catalog)).toBe('gemini-4-carbon')
  expect(antigravityBase('gemini-4-hydrogen-high', catalog)).toBeUndefined()
  expect(antigravityBase('my-model-high', catalog)).toBeUndefined()
})

it('reports a truncated Chat-to-Responses stream as an output limit', async () => {
  const model = 'gpt-5.1'
  const f = await accountFixture({ protocol: 'auto', models: [model], feature: (req, res) => {
    if (req.url !== '/v1/responses') return false
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: ' + JSON.stringify({ type: 'response.incomplete', response: {
      id: 'resp-truncated', model, status: 'incomplete', output: [], incomplete_details: { reason: 'max_output_tokens' },
      usage: { input_tokens: 4, output_tokens: 2, total_tokens: 6 },
    } }) + '\n\n')
    return true
  } })
  await f.account.signInWithPassword('user@example.com', 'password')
  const prepared = await f.context.llm.prepareCall({ provider, model })
  const chunks = []
  for await (const chunk of prepared.stream({ ...prepared.config, messages: [message('hi')] })) chunks.push(chunk)
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'max-tokens' } })
})

it('preserves image input for Gemini, Claude, Grok, and MiniMax-M3 chat models despite Codex text-only placeholders', async () => {
  const models = [
    'gemini-4-carbon', 'google/gemini-3.1-pro-high', 'claude-sonnet-4-6', 'gemini-2.5-pro-preview-tts',
    'grok-4.6', 'grok-4.7-fast', 'grok-composer-2.5-fast', 'grok-2-vision-1212', 'grok-3-mini', 'grok-5-video',
    'MiniMax-M3', 'MiniMax-M2.7',
  ]
  const f = await accountFixture({ protocol: 'auto', platform: 'composite', models, feature: (req, res) => {
    if (!req.url?.includes('/models?client_version=')) return false
    res.end(JSON.stringify({ models: models.map(slug => ({ slug, input_modalities: ['text'] })) }))
    return true
  } })
  await f.account.signInWithPassword('user@example.com', 'password')
  for (const vision of [
    'gemini-4-carbon', 'google/gemini-3.1-pro-high', 'claude-sonnet-4-6',
    'grok-4.6', 'grok-4.7-fast', 'grok-composer-2.5-fast', 'grok-2-vision-1212', 'MiniMax-M3',
  ]) {
    expect((await f.context.llm.resolveModelInfo(provider, vision)).inputModalities, vision).toEqual(['text', 'image'])
  }
  for (const textOnly of ['gemini-2.5-pro-preview-tts', 'grok-3-mini', 'grok-5-video', 'MiniMax-M2.7']) {
    expect((await f.context.llm.resolveModelInfo(provider, textOnly)).inputModalities, textOnly).toEqual(['text'])
  }
})

it('resolves bundled xAI, Moonshot, and Z.AI metadata when gateway manifests omit capabilities', async () => {
  const f = await accountFixture({ protocol: 'auto', platform: 'composite', models: ['grok-4.6', 'kimi-k3', 'glm-5.3-flash', 'glm-5.3'] })
  await f.account.signInWithPassword('user@example.com', 'password')
  expect((await f.context.llm.resolveModelInfo(provider, 'grok-4.6')).inputModalities).toEqual(['text', 'image'])
  expect((await f.context.llm.resolveModelInfo(provider, 'kimi-k3')).inputModalities).toEqual(['text', 'image'])
  expect((await f.context.llm.resolveModelInfo(provider, 'glm-5.3-flash')).inputModalities).toEqual(['text', 'image'])
  expect((await f.context.llm.resolveModelInfo(provider, 'glm-5.3')).inputModalities).toEqual(['text'])
})

it('retains Gemini 4 Neon and bundled Google reasoning levels when Codex manifests emit none placeholders', async () => {
  const models = ['gemini-4-neon', 'gemini-3.8-flash', 'gpt-5.1', 'gpt-4o', 'unknown-model']
  const f = await accountFixture({ protocol: 'auto', platform: 'antigravity', models, feature: (req, res) => {
    if (!req.url?.includes('/models?client_version=')) return false
    res.end(JSON.stringify({ models: models.map(slug => ({
      slug, input_modalities: ['text'], default_reasoning_level: 'none', supported_reasoning_levels: [{ effort: 'none' }],
    })) }))
    return true
  } })
  await f.account.signInWithPassword('user@example.com', 'password')
  const neon = await f.context.llm.resolveModelInfo(provider, 'gemini-4-neon')
  expect(neon.reasoning).toMatchObject({ defaultEffort: 'high', efforts: [
    { id: 'low' }, { id: 'medium' }, { id: 'high' },
  ] })
  await f.account.setModelProtocol(group, 'gemini-4-neon', 'openai-responses')
  expect((await f.context.llm.resolveModelInfo(provider, 'gemini-4-neon')).reasoning?.efforts.map(item => item.id))
    .toEqual(['low', 'medium', 'high', 'xhigh'])
  expect((await f.context.llm.resolveModelInfo(provider, 'gemini-3.8-flash')).reasoning?.efforts.map(item => item.id))
    .toContain('high')
  for (const nonReasoning of ['gpt-5.1', 'gpt-4o', 'unknown-model']) {
    expect((await f.context.llm.resolveModelInfo(provider, nonReasoning)).reasoning, nonReasoning).toBeUndefined()
  }
})
