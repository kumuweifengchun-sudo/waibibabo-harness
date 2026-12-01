/** Model budgets resolve across model, group, family, and fallback tiers and survive credential reloads. */
import { expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { resolveModelCapacity } from '../src/model-limits.ts'
import type { Sub2apiGroupId } from '../src/types.ts'
import { accountFixture } from './account-fixture.ts'

const defaults = { contextWindow: 262144, maxInputTokens: 229376, maxOutputTokens: 32768 }

it('matches Gemini 1M, GPT 475K, Claude 256K, and fallback 256K automatically without manual configuration', async () => {
  const f = await accountFixture({
    catalogEndpoint: true,
    protocol: 'auto',
    platform: 'composite',
    models: ['gemini-4-argon', 'gpt-5.1', 'claude-sonnet-4-6', 'relay-model'],
  })
  const view = await f.account.signInWithPassword('user@example.com', 'password')
  expect(view.modelLimits).toEqual(defaults)
  expect(view.modelLimitsCustomized).toBe(false)
  expect(view.effectiveModelLimits).toEqual({
    'gemini-4-argon': { contextWindow: 1048576, maxOutputTokens: 65536, source: 'auto' },
    'gpt-5.1': { contextWindow: 486400, maxOutputTokens: 32768, source: 'auto' },
    'claude-sonnet-4-6': { contextWindow: 262144, maxOutputTokens: 32768, source: 'auto' },
    'relay-model': { contextWindow: 262144, maxOutputTokens: 32768, source: 'auto' },
  })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'gemini-4-argon')).toMatchObject({
    context: { contextWindow: 1048576 }, defaultMaxTokens: 65536,
  })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'gpt-5.1')).toMatchObject({
    context: { contextWindow: 486400 }, defaultMaxTokens: 32768,
  })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'claude-sonnet-4-6')).toMatchObject({
    context: { contextWindow: 262144 }, defaultMaxTokens: 32768,
  })
  for (const model of ['gpt-5.1', 'claude-sonnet-4-6']) {
    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model })
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello.' }],
    })] })) if (chunk.type === 'finish') expect(chunk.reason).not.toMatchObject({ kind: 'error' })
  }
  expect(f.requests.find(request => request.path === '/v1/responses')?.body.max_output_tokens).toBe(32768)
  expect(f.requests.find(request => request.path === '/v1/messages')?.body.max_tokens).toBe(32768)
})

it('normalizes synthetic Codex manifest placeholders while respecting explicit non-placeholder capacities', () => {
  expect(resolveModelCapacity({ id: 'models/gemini-3.8-flash', context_window: 272_000 }, { defaults })).toEqual({
    contextWindow: 1_048_576, maxOutputTokens: 65_536, source: 'auto',
  })
  expect(resolveModelCapacity({ id: 'gemini-2.5-pro', context_window: 524_288, max_output_tokens: 16_384 }, { defaults })).toEqual({
    contextWindow: 524_288, maxOutputTokens: 16_384, source: 'auto',
  })
  expect(resolveModelCapacity({ id: 'anthropic/claude-sonnet-5-5', context_window: 1_000_000 }, { defaults })).toEqual({
    contextWindow: 262_144, maxOutputTokens: 32_768, source: 'auto',
  })
  expect(resolveModelCapacity({ id: 'claude-sonnet-4-5', context_window: 200_000 }, { defaults })).toEqual({
    contextWindow: 200_000, maxOutputTokens: 32_768, source: 'auto',
  })
  expect(resolveModelCapacity({ id: 'claude-sonnet-4-6[1m]' }, { defaults })).toEqual({
    contextWindow: 1_048_576, maxOutputTokens: 64_000, source: 'auto',
  })
  expect(resolveModelCapacity({ id: 'gpt-6-astra', context_window: 1_050_000 }, { defaults })).toEqual({
    contextWindow: 486_400, maxOutputTokens: 32_768, source: 'auto',
  })
  expect(resolveModelCapacity({ id: 'o3-mini', context_window: 400_000 }, { defaults })).toEqual({
    contextWindow: 400_000, maxOutputTokens: 32_768, source: 'auto',
  })
  expect(resolveModelCapacity({ id: 'deepseek-v4-pro', context_window: 1_000_000 }, { defaults })).toEqual({
    contextWindow: 1_000_000, maxOutputTokens: 32_768, source: 'auto',
  })
})

it('updates group-wide budgets for the selected group while preserving an already prepared call', async () => {
  const f = await accountFixture({ protocol: 'openai-responses', models: ['gpt-5.1'], responsesTransport: 'sse' })
  await f.account.signInWithPassword('user@example.com', 'password')
  const route = { provider: 'sub2api-u7-g3', model: 'gpt-5.1' }
  const sessionId = SessionId('model-limits-update')
  const first = await f.context.llm.prepareCall(route)
  const dispatch = async (prepared: typeof first) => {
    const finishes: string[] = []
    for await (const chunk of prepared.stream({ ...prepared.config, sessionId, messages: [createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello.' }],
    })] })) if (chunk.type === 'finish') finishes.push(chunk.reason.kind)
    expect(finishes).toEqual(['stop'])
  }
  expect(first.context).toEqual({ contextWindow: 486400 })
  expect(first.config.maxTokens).toBe(32768)
  await dispatch(first)
  const alreadyPrepared = await f.context.llm.prepareCall(route)

  const groupLimits = { contextWindow: 1048576, maxInputTokens: 983040, maxOutputTokens: 65536 }
  expect(await f.account.setGroupLimitOverride('3' as Sub2apiGroupId, groupLimits)).toMatchObject({
    error: null, groupLimitOverride: groupLimits,
  })
  const next = await f.context.llm.prepareCall(route)
  expect(next.context).toEqual({ contextWindow: 1048576 })
  expect(next.config.maxTokens).toBe(65536)
  await dispatch(next)

  expect(alreadyPrepared.context).toEqual({ contextWindow: 486400 })
  expect(alreadyPrepared.config.maxTokens).toBe(32768)
  await dispatch(alreadyPrepared)
  expect(f.requests.filter(request => request.path === '/v1/responses').map(request => request.body.max_output_tokens))
    .toEqual([32768, 65536, 32768])

  expect((await f.account.setGroupLimitOverride('99' as Sub2apiGroupId, groupLimits)).error).toBe('authorization')
  const reset = await f.account.setGroupLimitOverride('3' as Sub2apiGroupId, null)
  expect(reset.groupLimitOverride).toBeUndefined()
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'gpt-5.1')).toMatchObject({
    context: { contextWindow: 486400 }, defaultMaxTokens: 32768,
  })
})

it('uses long-context catalog limits with a manual model override available', async () => {
  const model = 'claude-sonnet-4-6[1m]'
  const f = await accountFixture({ models: [model], protocol: 'auto', platform: 'anthropic',
    modelMetadata: { [model]: { context_window: 1_000_000, max_output_tokens: 64_000, supported_endpoints: ['/v1/messages'] } } })
  const view = await f.account.signInWithPassword('user@example.com', 'password')
  expect(view.modelProtocols).toMatchObject([{ model, effective: 'anthropic-messages' }])
  const info = () => f.context.llm.resolveModelInfo('sub2api-u7-g3', model)
  expect(await info()).toMatchObject({ context: { contextWindow: 1_000_000 }, defaultMaxTokens: 64_000 })
  await f.account.setModelLimitOverride('3' as Sub2apiGroupId, model,
    { contextWindow: 200_000, maxInputTokens: 180_000, maxOutputTokens: 20_000 })
  expect(await info()).toMatchObject({ context: { contextWindow: 200_000 }, defaultMaxTokens: 20_000 })
})

it('prioritizes model overrides over group overrides and family defaults across reloads', async () => {
  const f = await accountFixture({
    catalogEndpoint: true,
    groups: [
      { id: 3, name: 'GPT Group', platform: 'openai' },
      { id: 4, name: 'Claude Group', platform: 'anthropic' },
    ],
    groupModels: { 3: ['gpt-5.1', 'gpt-5.4'], 4: ['claude-sonnet-4-6'] },
    protocol: 'auto',
  })
  await f.account.signInWithPassword('user@example.com', 'password')
  const own = { contextWindow: 131072, maxInputTokens: 98304, maxOutputTokens: 32768 }
  const groupCap = { contextWindow: 1048576, maxInputTokens: 983040, maxOutputTokens: 65536 }
  expect((await f.account.setModelLimitOverride('3' as Sub2apiGroupId, 'gpt-5.1', own)).error).toBeNull()
  await f.account.setGroupLimitOverride('3' as Sub2apiGroupId, groupCap)
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'gpt-5.1')).toMatchObject({
    context: { contextWindow: own.contextWindow }, defaultMaxTokens: own.maxOutputTokens,
  })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'gpt-5.4')).toMatchObject({
    context: { contextWindow: groupCap.contextWindow }, defaultMaxTokens: groupCap.maxOutputTokens,
  })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g4', 'claude-sonnet-4-6')).toMatchObject({
    context: { contextWindow: 262144 }, defaultMaxTokens: 32768,
  })
  const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
  await entry.update({ disabled: true })
  await entry.update({ disabled: false })
  const account = f.context.sub2apiAccount
  expect(await account.getState()).toMatchObject({
    groupLimitOverride: groupCap, modelLimitOverrides: { 'gpt-5.1': own },
  })
  expect((await account.setModelLimitOverride('4' as Sub2apiGroupId, 'gpt-5.1', groupCap)).error).toBe('busy')
  expect((await account.setModelLimitOverride('3' as Sub2apiGroupId, 'gpt-5.1', null)).modelLimitOverrides).toEqual({})
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'gpt-5.1')).toMatchObject({
    context: { contextWindow: groupCap.contextWindow }, defaultMaxTokens: groupCap.maxOutputTokens,
  })
})

it('applies custom global fallback only to unknown models and supports resetting to defaults', async () => {
  const f = await accountFixture({ models: ['relay-model', 'claude-sonnet-4-6'], protocol: 'auto' })
  await f.account.signInWithPassword('user@example.com', 'password')
  const limits = { contextWindow: 1048576, maxInputTokens: 983040, maxOutputTokens: 65536 }
  const saved = await f.account.setModelLimits(limits)
  expect(saved).toMatchObject({ modelLimits: limits, modelLimitsCustomized: true })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'relay-model')).toMatchObject({
    context: { contextWindow: 1048576 }, defaultMaxTokens: 65536,
  })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'claude-sonnet-4-6')).toMatchObject({
    context: { contextWindow: 262144 }, defaultMaxTokens: 32768,
  })
  const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
  await entry.update({ disabled: true })
  await entry.update({ disabled: false })
  expect(await f.context.sub2apiAccount.getState()).toMatchObject({ modelLimits: limits, modelLimitsCustomized: true })
  const reset = await f.context.sub2apiAccount.setModelLimits(null)
  expect(reset).toMatchObject({ modelLimits: defaults, modelLimitsCustomized: false })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'relay-model')).toMatchObject({
    context: { contextWindow: 262144 }, defaultMaxTokens: 32768,
  })
})

it('keeps the last allocation after an invalid edit and applies a smaller input budget', async () => {
  const f = await accountFixture()
  const before = await f.account.signInWithPassword('user@example.com', 'password')
  const invalid = await f.account.setModelLimits({ contextWindow: 262144, maxInputTokens: 262144, maxOutputTokens: 32768 })
  expect(invalid.error).toBe('model-limits')
  expect(invalid.modelLimits).toEqual(before.modelLimits)
  const changed = await f.account.setModelLimits({ contextWindow: 262144, maxInputTokens: 131072, maxOutputTokens: 32768 })
  expect(changed.error).toBeNull()
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', 'relay-model')).toMatchObject({
    context: { contextWindow: 163840 }, defaultMaxTokens: 32768,
  })
})
