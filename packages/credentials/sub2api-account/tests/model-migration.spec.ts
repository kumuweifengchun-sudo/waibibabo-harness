/** Catalog refresh preserves durable per-model preferences when reasoning tiers disappear. */
import { expect, it } from 'vitest'
import { migrateModelOverrides } from '../src/model-migration.ts'
import type { Sub2apiGroupId } from '../src/types.ts'
import { accountFixture } from './account-fixture.ts'

const group = '3' as Sub2apiGroupId
const base = 'gemini-4-carbon'
const legacy = base + '-high'
const limits = { contextWindow: 8192, maxInputTokens: 6144, maxOutputTokens: 2048 }

it.each(['antigravity', 'gemini', 'composite'])('retains protocol, transport and budgets after %s replaces a tier', async (platform) => {
  const models = ['gemini-4-argon', legacy]
  const f = await accountFixture({ protocol: 'auto', platform, models })
  await f.account.signInWithPassword('user@example.com', 'password')
  await f.account.setModelProtocol(group, legacy, 'openai-responses')
  await f.account.setModelTransport(group, legacy, 'websocket')
  await f.account.setModelLimitOverride(group, legacy, limits)
  models.splice(1, 1, base)
  const refreshed = await f.account.refresh()
  expect(refreshed.error).toBeNull()
  expect(refreshed.modelLimitOverrides).toEqual({ [base]: limits })
  expect(refreshed.modelProtocols).toContainEqual({ model: base, choice: 'openai-responses', effective: 'openai-responses', transport: 'websocket' })
  expect(await f.context.llm.resolveModelInfo('sub2api-u7-g3', base)).toMatchObject({
    context: { contextWindow: limits.contextWindow }, defaultMaxTokens: limits.maxOutputTokens,
  })
  const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
  await entry.update({ disabled: true })
  await entry.update({ disabled: false })
  const account = f.context.sub2apiAccount
  expect((await account.getState()).modelProtocols).toEqual(refreshed.modelProtocols)
  expect((await account.getState()).modelLimitOverrides).toEqual({ [base]: limits })
  await account.setModelProtocol(group, base, 'auto')
  await account.setModelLimitOverride(group, base, null)
  const reset = await account.refresh()
  expect(reset.modelLimitOverrides).toEqual({})
  expect(reset.modelProtocols.find(value => value.model === base)?.choice).toBe('auto')
})

it('keeps explicit base choices and selects the preferred retired tier before other tiers', () => {
  const catalog = [{ id: base }, { id: 'gemini-4-argon' }, { id: 'claude-existing' }, { id: 'claude-existing-high' }]
  const groups = { '3': { [base + '-low']: 'low-choice', [legacy]: 'high-choice', 'claude-existing-high': 'unchanged', 'gemini-missing-high': 'unavailable' },
    '4': { [legacy]: 'other-group' } }
  const migrated = migrateModelOverrides(groups, '3', catalog, legacy)
  expect(migrated).toEqual({ '3': { [base]: 'high-choice', 'claude-existing-high': 'unchanged', 'gemini-missing-high': 'unavailable' }, '4': groups['4'] })
  expect(migrateModelOverrides(migrated, '3', catalog, legacy)).toBe(migrated)
  expect(migrateModelOverrides({ '3': { [legacy]: 'old', [base]: 'new' } }, '3', catalog, legacy)).toEqual({ '3': { [base]: 'new' } })
  expect(migrateModelOverrides(groups, '5', catalog, legacy)).toBe(groups)
  expect(migrateModelOverrides(undefined, '3', catalog, legacy)).toBeUndefined()
})
