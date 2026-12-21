/** Reasoning selection reaches each gateway protocol through the registered account adapter. */
import { describe, expect, it } from 'vitest'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Sub2apiGroupId } from '../src/types.ts'
import { accountFixture } from './account-fixture.ts'

describe('platform reasoning capabilities', () => {
  it.each([
    { model: 'gpt-5.1', path: '/v1/responses', payload: { reasoning: { effort: 'high' } } },
    { model: 'openai/gpt-5.1', path: '/v1/responses', payload: { reasoning: { effort: 'high' } } },
    { model: 'claude-sonnet-4-6', path: '/v1/messages', payload: { thinking: { type: 'adaptive' }, output_config: { effort: 'high' } } },
    { model: 'deepseek-v4-flash', path: '/v1/chat/completions', payload: { thinking: { type: 'enabled' }, reasoning_effort: 'high' } },
    { model: 'gemini-2.5-flash', path: '/v1beta/models/gemini-2.5-flash:streamGenerateContent',
      payload: { generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 24576 } } } },
  ])('offers and sends high effort for $model', async ({ model, path, payload }) => {
    const f = await accountFixture({ protocol: 'auto', models: [model] })
    expect((await f.account.signInWithPassword('user@example.com', 'password')).error).toBeNull()
    const info = await f.context.llm.resolveModelInfo('sub2api-u7-g3', model)
    expect(info.reasoning?.efforts.map(effort => effort.id)).toContain('high')
    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model, reasoningEffort: ReasoningEffortId('high') })
    const chunks = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello.' }],
    })] })) chunks.push(chunk)
    expect(chunks.find(chunk => chunk.type === 'finish')).not.toMatchObject({ reason: { kind: 'error' } })
    expect(f.requests.find(request => request.path === path)?.body).toMatchObject(payload)
    if (!path.startsWith('/v1beta/')) expect(f.requests.find(request => request.path === path)?.body.model).toBe(model)
  })

  it('sends off using the native DeepSeek switch and preserves reasoning after a protocol change', async () => {
    const f = await accountFixture({ protocol: 'auto', models: ['deepseek-v4-flash', 'gpt-5.1'] })
    await f.account.signInWithPassword('user@example.com', 'password')
    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model: 'deepseek-v4-flash', reasoningEffort: ReasoningEffortId('off') })
    for await (const _chunk of prepared.stream({ ...prepared.config, messages: [] })) { /* Drain the finite fixture response. */ }
    expect(f.requests.find(request => request.path === '/v1/chat/completions')?.body).toMatchObject({ thinking: { type: 'disabled' } })
    await f.account.setModelProtocol('3' as Sub2apiGroupId, 'gpt-5.1', 'openai-completions')
    expect((await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'gpt-5.1')).reasoning?.efforts.map(effort => effort.id)).toContain('high')
  })

  it('uses advertised gateway levels for an alias and honors explicit capability removal', async () => {
    const f = await accountFixture({ protocol: 'auto', feature: (req, res) => {
      if (req.url !== '/v1/models' && req.url !== '/api/v1/desktop/groups/3/models') return false
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [
        { id: 'custom-reasoning', supportsReasoningEffort: true, reasoningEfforts: [{ value: 'low' }, { value: 'xhigh' }, { value: 'future-level' }] },
        { id: 'gpt-5.1', supportsReasoningEffort: false }, { id: 'unknown-model' }, { id: 'gpt-4o' },
      ] }))
      return true
    } })
    await f.account.signInWithPassword('user@example.com', 'password')
    expect((await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'custom-reasoning')).reasoning?.efforts.map(effort => effort.id)).toEqual(['low', 'xhigh'])
    for (const model of ['gpt-5.1', 'unknown-model', 'gpt-4o']) {
      expect((await f.context.llm.resolveModelInfo('sub2api-u7-g3', model)).reasoning).toBeUndefined()
    }
    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model: 'custom-reasoning', reasoningEffort: ReasoningEffortId('xhigh') })
    for await (const _chunk of prepared.stream({ ...prepared.config, messages: [] })) { /* Drain the finite fixture response. */ }
    expect(f.requests.find(request => request.path === '/v1/responses')?.body).toMatchObject({ reasoning: { effort: 'xhigh' } })
  })

  it('rejects an unavailable level before sending a model request', async () => {
    const f = await accountFixture({ protocol: 'auto', models: ['gpt-5.1'] })
    await f.account.signInWithPassword('user@example.com', 'password')
    await expect(f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model: 'gpt-5.1', reasoningEffort: ReasoningEffortId('minimal') }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' })
    expect(f.requests.some(request => request.path === '/v1/responses')).toBe(false)
  })

  it.each([
    'claude-fable-5-2',
    'claude-mythos-5-2',
    'claude-fable-5-2-20261109',
    'anthropic/claude-fable-5.2',
    'anthropic/claude-opus-5.5',
  ])('sends adaptive thinking and output_config.effort on /v1/messages for %s', async (model) => {
    const f = await accountFixture({ protocol: 'auto', platform: 'anthropic', models: [model], feature: (req, res) => {
      if (req.url !== '/v1/models' && req.url !== '/api/v1/desktop/groups/3/models') return false
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ data: [{
        id: model,
        reasoningEffort: 'high',
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'].map(value => ({ value })),
      }] }))
      return true
    } })
    await f.account.signInWithPassword('user@example.com', 'password')
    const info = await f.context.llm.resolveModelInfo('sub2api-u7-g3', model)
    expect(info.reasoning?.efforts.map(effort => effort.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(info.reasoning?.defaultEffort).toBe('high')
    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model, reasoningEffort: ReasoningEffortId('high'), temperature: 0.5 })
    for await (const _chunk of prepared.stream({ ...prepared.config, messages: [createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello.' }],
    })] })) { /* Drain the finite fixture response. */ }
    const sent = f.requests.find(request => request.path === '/v1/messages')?.body
    expect(sent).toMatchObject({ model, thinking: { type: 'adaptive' }, output_config: { effort: 'high' } })
    expect(sent?.thinking).not.toHaveProperty('budget_tokens')
    expect(sent).not.toHaveProperty('temperature')
  })

  it('infers adaptive thinking for claude-fable-5-2 without advertised efforts and keeps budget thinking for Claude 4.5', async () => {
    const f = await accountFixture({ protocol: 'auto', platform: 'anthropic', models: ['claude-fable-5-2', 'claude-opus-4-5-20251101'] })
    await f.account.signInWithPassword('user@example.com', 'password')
    const fable = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model: 'claude-fable-5-2' })
    for await (const _chunk of fable.stream({ ...fable.config, messages: [createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello.' }],
    })] })) { /* Drain the finite fixture response. */ }
    const legacy = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model: 'claude-opus-4-5-20251101', reasoningEffort: ReasoningEffortId('high') })
    for await (const _chunk of legacy.stream({ ...legacy.config, messages: [createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello.' }],
    })] })) { /* Drain the finite fixture response. */ }
    const messagesRequests = f.requests.filter(request => request.path === '/v1/messages')
    expect(messagesRequests[0]?.body).toMatchObject({ model: 'claude-fable-5-2', thinking: { type: 'adaptive' }, output_config: { effort: 'high' } })
    expect(messagesRequests[1]?.body).toMatchObject({ model: 'claude-opus-4-5-20251101', thinking: { type: 'enabled' } })
    expect(messagesRequests[1]?.body.thinking).toHaveProperty('budget_tokens')
  })

  it('supports gpt-6.3-astra efforts from Codex manifests and retains fallback capabilities when manifest lacks it', async () => {
    const manifestFixture = await accountFixture({ protocol: 'auto', models: ['gpt-6.3-astra'], feature: (req, res) => {
      if (req.url === '/api/v1/desktop/groups/3/models?client_version=0.177.3' || req.url === '/v1/models?client_version=0.177.3') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ models: [{
          slug: 'gpt-6.3-astra',
          input_modalities: ['text', 'image', 'audio'],
          default_reasoning_level: 'low',
          supported_reasoning_levels: [
            { effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' },
            { effort: 'max' }, { effort: 'ultra' }, { effort: 'persistent' },
          ],
        }] }))
        return true
      }
      return false
    } })
    await manifestFixture.account.signInWithPassword('user@example.com', 'password')
    const manifestInfo = await manifestFixture.context.llm.resolveModelInfo('sub2api-u7-g3', 'gpt-6.3-astra')
    expect(manifestInfo.inputModalities).toEqual(['text', 'image'])
    expect(manifestInfo.reasoning?.efforts.map(effort => effort.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(manifestInfo.reasoning?.defaultEffort).toBe('low')
    const maxPrepared = await manifestFixture.context.llm.prepareCall({
      provider: 'sub2api-u7-g3', model: 'gpt-6.3-astra', reasoningEffort: ReasoningEffortId('max'),
    })
    for await (const _chunk of maxPrepared.stream({ ...maxPrepared.config, messages: [createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello.' }],
    })] })) { /* Drain the finite fixture response. */ }
    expect(manifestFixture.requests.find(request => request.path === '/v1/responses')?.body).toMatchObject({
      model: 'gpt-6.3-astra', reasoning: { effort: 'max' },
    })
    await expect(manifestFixture.context.llm.prepareCall({
      provider: 'sub2api-u7-g3', model: 'gpt-6.3-astra', reasoningEffort: ReasoningEffortId('off'),
    })).rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' })

    const fallbackFixture = await accountFixture({ protocol: 'auto', models: ['gpt-6.3-astra', 'gpt-6.3-astra-2026-12-01'] })
    await fallbackFixture.account.signInWithPassword('user@example.com', 'password')
    for (const model of ['gpt-6.3-astra', 'gpt-6.3-astra-2026-12-01']) {
      const info = await fallbackFixture.context.llm.resolveModelInfo('sub2api-u7-g3', model)
      expect(info.inputModalities).toEqual(['text', 'image'])
      expect(info.reasoning?.efforts.map(effort => effort.id)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
      expect(info.reasoning?.defaultEffort).toBe('low')
    }
  })
})
