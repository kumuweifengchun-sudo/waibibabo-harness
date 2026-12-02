/** GitHub grants survive the same file parser used by the next Host startup. */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { LocalCredentialProvider, parseCredentialsDocument } from '@deepseek-ai/dsh-credentials-local'
import { afterEach, expect, it, vi } from 'vitest'
import { GitHubAccount } from '../src/index.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
})

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'github-credentials-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, '.credentials.yaml')
  const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({
    id: 42, login: 'octocat', name: 'Octo Cat',
    avatar_url: 'https://example.invalid/avatar', html_url: 'https://github.com/octocat',
  }))
  const open = async (host = 'github.com') => {
    const ctx = new Context()
    cleanups.push(() => ctx.fiber.dispose())
    await ctx.plugin(LocalCredentialProvider, { path, watch: false })
    const account = new GitHubAccount(ctx, { host }, { fetchImpl })
    await account[Service.init]()
    return { ctx, account, close: () => ctx.fiber.dispose() }
  }
  return { path, fetchImpl, open }
}

it.each(['github.com', 'ghe.example.com:8443'])('restores a %s grant and unrelated account records after restart', async (host) => {
  const f = await fixture()
  const first = await f.open(host)
  const platformKey = credentialKey('sub2api-account', 'desktop')
  const platformGrant = { kind: 'grant' as const, payload: { refreshToken: 'platform-fixture' } }
  await first.ctx.credentials.modifyRecord(platformKey, () => Promise.resolve(platformGrant))
  expect(await first.account.signInWithToken('github-fixture-token')).toMatchObject({ status: 'signed-in' })
  await first.close()

  const stored = parseCredentialsDocument(await readFile(f.path, 'utf8'), f.path)
  expect(stored.records.size).toBe(2)
  const restored = await f.open(host)
  expect(await restored.account.getState()).toMatchObject({ status: 'signed-in', profile: { login: 'octocat' } })
  expect(restored.account.getAccessToken()).toBe('github-fixture-token')
  expect(await restored.ctx.credentials.readRecord(platformKey)).toEqual(platformGrant)
  expect(f.fetchImpl).toHaveBeenCalledTimes(1)
})

it('keeps hosts differing only by a dot and a hyphen in separate records', async () => {
  const f = await fixture()
  const hosts = ['git.hub', 'git-hub']
  for (const host of hosts) {
    const instance = await f.open(host)
    expect(await instance.account.signInWithToken(`fixture-${host}`)).toMatchObject({ status: 'signed-in' })
    await instance.close()
  }
  for (const host of hosts) {
    const instance = await f.open(host)
    expect(instance.account.getAccessToken()).toBe(`fixture-${host}`)
    await instance.close()
  }
})
