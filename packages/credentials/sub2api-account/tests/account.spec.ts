/** Account lifecycle through real Loader composition and an isolated HTTP platform. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { GatewayId, Sub2apiGroupId } from '../src/types.ts'
import { authorizationPage } from '../src/authorization-page.ts'
import { accountFixture as fixture } from './account-fixture.ts'

describe('Sub2API account through Loader', () => {
  it('keeps login and models usable when statistics fail and clears the warning on recovery', async () => {
    let unavailable = true
    const f = await fixture({ feature: (request, response) => {
      if (!unavailable || request.url !== '/api/v1/desktop/usage') return false
      response.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 503 }))
      return true
    } })
    expect(await f.account.signInWithPassword('user@example.com', 'password')).toMatchObject({
      status: 'signed-in', profile: { name: 'Platform user' }, models: ['relay-model'], usage: null, usageError: 'server', error: null,
    })
    unavailable = false
    expect(await f.account.refresh()).toMatchObject({ usage: { todayRequests: 5 }, usageError: null, error: null })
  })

  it('selects the first group on login and preserves later choices across refresh and restart', async () => {
    const groups = [{ id: 8, name: 'First group', platform: 'openai' }, { id: 3, name: 'Other group', platform: 'openai' }]
    const f = await fixture({ groups })
    const initial = await f.account.signInWithPassword('user@example.com', 'password')
    expect(initial.selectedGroup).toBe('8')
    expect(f.context.llm.listProviders()[0]?.name).toBe('Waibibabo · First group')
    expect(initial.models).toEqual(['relay-model'])
    await f.account.selectGroup('3' as Sub2apiGroupId)
    expect((await f.account.refresh()).selectedGroup).toBe('3')
    const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
    await entry.update({ disabled: true })
    await entry.update({ disabled: false })
    expect((await f.context.sub2apiAccount.getState()).selectedGroup).toBe('3')
    f.setGroups(groups.slice(0, 1))
    expect((await f.context.sub2apiAccount.refresh()).selectedGroup).toBe('8')
    f.setGroups([])
    expect(await f.context.sub2apiAccount.refresh()).toMatchObject({ status: 'signed-in', selectedGroup: null, models: [] })
    expect(f.context.llm.listProviders()).toEqual([])
  })

  it('escapes a configured product name in authorization result markup', () => {
    const page = authorizationPage('<WSS & "test">', true)
    expect(page).toContain('&lt;WSS &amp; &quot;test&quot;&gt;')
    expect(page).not.toContain('<WSS')
  })

  it('reports local credential storage failure without claiming a completed sign-out', async () => {
    const f = await fixture()
    await f.account.signInWithPassword('user@example.com', 'password')
    const failure = vi.spyOn(f.context.credentials, 'modifyRecord').mockRejectedValueOnce(new Error('file unavailable'))
    try {
      const result = await f.account.signOut()
      expect(result.error).toBe('storage')
      expect(result.status).toBe('signed-in')
      expect(f.requests.filter(request => request.path.endsWith('/oauth/revoke'))).toHaveLength(0)
    } finally { failure.mockRestore() }
  })

  it('shares one token refresh across concurrent requests and restores the rotated grant after reload', async () => {
    const f = await fixture()
    f.expireInitialToken()
    const state = await f.account.signInWithPassword('user@example.com', 'password')
    expect(state.status).toBe('signed-in')
    expect(f.requests.filter(request => request.body.grant_type === 'refresh_token')).toHaveLength(1)
    const stored = await readFile(join(f.home, 'credentials.yaml'), 'utf8')
    expect(stored).toContain('desktop-refresh-2')
    expect(stored).not.toContain('desktop-refresh-1')
    const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
    await entry.update({ disabled: true })
    await entry.update({ disabled: false })
    const restored = await f.context.sub2apiAccount.getState()
    expect(restored.models).toEqual(['relay-model'])
    expect(restored.selectedGroup).toBe('3')
    expect(f.requests.filter(request => request.body.grant_type === 'refresh_token')).toHaveLength(1)
  })

  it('signs in, lists allowed models and sends inference with a separate leased credential', async () => {
    const f = await fixture({ productShortName: 'WSS' })
    const state = await f.account.signInWithPassword('user@example.com', 'password-not-stored')
    expect(state.error).toBeNull()
    expect(state.status).toBe('signed-in')
    expect(state.profile?.balance).toBe(12.5)
    expect(state.usage?.todayCost).toBe(0.25)
    expect(state.models).toEqual(['relay-model'])
    expect(state.selectedGroup).toBe('3')
    expect(f.context.llm.listProviders()).toMatchObject([{ id: 'sub2api-u7-g3', name: 'WSS · Standard' }])
    expect((await f.context.llm.listModels('sub2api-u7-g3')).map(model => model.id)).toEqual(['relay-model'])
    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g3', model: 'relay-model' })
    const chunks = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)
    expect(JSON.stringify(chunks)).toContain('Platform model connected.')
    const inference = f.requests.find(request => request.path === '/v1/chat/completions')
    expect(inference?.authorization).toBe('Bearer short-inference-key')
    expect(f.requests.find(request => request.path === '/api/v1/user/desktop/authorize')?.authorization).toBe('Bearer browser-login')
    expect(f.requests.find(request => request.path === '/api/v1/desktop/profile')?.authorization).toBe('Bearer desktop-access-1')
    const stored = await readFile(join(f.home, 'credentials.yaml'), 'utf8')
    expect(stored).not.toContain('password-not-stored')
    expect(stored).not.toContain('browser-login')
    expect(stored).not.toContain('short-inference-key')
    expect(JSON.stringify(state)).not.toMatch(/desktop-access|desktop-refresh|short-inference-key|browser-login/)
    expect(f.requests.some(request => request.path === '/api/v1/auth/logout')).toBe(true)
  })

  it('uses the platform two-factor challenge before creating desktop authorization', async () => {
    const f = await fixture()
    f.requireTwoFactor()
    const first = await f.account.signInWithPassword('user@example.com', 'password-not-stored')
    expect(first.status).toBe('two-factor')
    expect(JSON.stringify(first)).not.toContain('two-factor-session')
    expect(f.requests.some(request => request.path === '/api/v1/user/desktop/authorize')).toBe(false)
    const finished = await f.account.finishTwoFactor('123456')
    expect(finished.status).toBe('signed-in')
    expect(f.requests.find(request => request.path.endsWith('/login/2fa'))?.body).toEqual({ temp_token: 'two-factor-session', totp_code: '123456' })
  })

  it('ends the sign-in attempt if desktop authorization fails after consuming the two-factor token', async () => {
    const f = await fixture({ feature: (req, res) => {
      if (req.url !== '/api/v1/user/desktop/authorize') return false
      res.writeHead(409, { 'content-type': 'application/json' }).end(JSON.stringify({ reason: 'MCP_GRANT_LIMIT' }))
      return true
    } })
    f.requireTwoFactor()
    expect((await f.account.signInWithPassword('user@example.com', 'password-not-stored')).status).toBe('two-factor')
    const failed = await f.account.finishTwoFactor('123456')
    expect(failed.status).toBe('signed-out')
    expect(failed.error).toBe('conflict')
  })

  it('accepts only the active browser callback and rejects replay after completion', async () => {
    const f = await fixture({ groups: [{ id: 8, name: 'First', platform: 'openai' }, { id: 3, name: 'Second', platform: 'openai' }] })
    const state = await f.account.startSignIn()
    expect(state.authorizationUrl).not.toBeNull()
    const authorization = new URL(state.authorizationUrl!)
    expect(authorization.origin).toBe(f.origin)
    const callback = new URL(authorization.searchParams.get('redirect_uri')!)
    callback.searchParams.set('code', 'one-use-code')
    callback.searchParams.set('state', 'wrong-state')
    const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
    expect((await fetch(callback, { headers })).status).toBe(400)
    expect((await f.account.getState()).status).toBe('signing-in')
    callback.searchParams.set('state', authorization.searchParams.get('state')!)
    const success = await fetch(callback, { headers })
    expect(success.status).toBe(200)
    expect(success.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(success.headers.get('content-security-policy')).toContain("default-src 'none'")
    const page = await success.text()
    expect(page).not.toContain('one-use-code')
    expect(page).not.toContain(authorization.searchParams.get('state'))
    await expect(page + '\n').toMatchFileSnapshot('./expected/authorization-success.html')
    expect(await f.account.getState()).toMatchObject({ status: 'signed-in', selectedGroup: '8', models: ['relay-model'] })
    const exchanges = f.requests.filter(request => request.path.endsWith('/oauth/token'))
    expect(exchanges).toHaveLength(1)
    expect(exchanges[0]?.body.redirect_uri).toBe(authorization.searchParams.get('redirect_uri'))
    expect(createHash('sha256').update(String(exchanges[0]?.body.code_verifier)).digest('base64url'))
      .toBe(authorization.searchParams.get('code_challenge'))
    expect((await fetch(callback, { headers })).status).toBe(404)
  })

  it('cancels an exchanging attempt without admitting its late token response', async () => {
    const f = await fixture()
    f.holdExchange()
    const state = await f.account.startSignIn()
    const authorization = new URL(state.authorizationUrl!)
    const callback = new URL(authorization.searchParams.get('redirect_uri')!)
    callback.searchParams.set('code', 'one-use-code')
    callback.searchParams.set('state', authorization.searchParams.get('state')!)
    const returning = fetch(callback)
    await f.exchangeStarted.promise
    expect((await f.account.cancelSignIn()).status).toBe('signed-out')
    f.releaseExchange.resolve(undefined)
    expect((await returning).status).toBe(400)
    expect((await f.account.getState()).status).toBe('signed-out')
    expect(f.context.llm.listProviders()).toEqual([])
  })

  it('renders a denied authorization as a failure without exchanging a code', async () => {
    const f = await fixture()
    const pending = await f.account.startSignIn()
    const authorize = new URL(pending.authorizationUrl!)
    const callback = new URL(authorize.searchParams.get('redirect_uri')!)
    callback.searchParams.set('state', authorize.searchParams.get('state')!)
    callback.searchParams.set('error', 'access_denied')
    const response = await fetch(callback)
    expect(response.status).toBe(400)
    const page = await response.text()
    expect(page).toContain('授权未完成')
    expect(page).not.toContain('登录成功')
    expect((await f.account.getState()).status).toBe('signed-out')
    expect(f.requests.some(request => request.path.endsWith('/oauth/token'))).toBe(false)
  })

  it('retains a login on transient profile failure and removes it after explicit rejection', async () => {
    const f = await fixture()
    await f.account.signInWithPassword('user@example.com', 'password')
    f.failProfile()
    const failed = await f.account.refresh()
    expect(failed.status).toBe('signed-in')
    expect(failed.profile?.balance).toBe(12.5)
    f.rejectProfile()
    const expired = await f.account.refresh()
    expect(expired.status).toBe('signed-out')
    expect(expired.profile).toBeNull()
    expect(f.context.llm.listProviders()).toEqual([])
    expect(await readFile(join(f.home, 'credentials.yaml'), 'utf8')).not.toContain('desktop-refresh')
  })

  it('clears credentials and withdraws old-account model routes on sign-out', async () => {
    const f = await fixture()
    await f.account.signInWithPassword('user@example.com', 'password')
    const signedOut = await f.account.signOut()
    expect(signedOut.error).toBeNull()
    expect(signedOut.status).toBe('signed-out')
    expect(f.context.llm.listProviders()).toEqual([])
    expect(await readFile(join(f.home, 'credentials.yaml'), 'utf8')).not.toContain('desktop-refresh')
    f.useOtherUser()
    await f.account.signInWithPassword('other@example.com', 'password')
    expect(f.context.llm.listProviders().map(provider => provider.id)).toEqual(['sub2api-u8-g3'])
    const invalid = await f.account.selectGroup('999' as Sub2apiGroupId)
    expect(invalid.error).toBe('authorization')
    expect(invalid.selectedGroup).toBe('3')
    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u8-g3', model: 'relay-model' })
    const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
    await entry.update({ disabled: true })
    expect(f.context.llm.listProviders()).toEqual([])
    const chunks = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [] })) chunks.push(chunk)
    expect(chunks.find(chunk => chunk.type === 'finish')).toMatchObject({ type: 'finish', reason: { kind: 'error' } })
    expect(f.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(0)
  })

  it('browses groups and media catalogs without leasing keys, reuses device_id across logins, and falls back on legacy servers', async () => {
    const groups = [
      { id: 15, name: 'Chat A', platform: 'openai', allow_image_generation: true },
      { id: 41, name: 'Chat B', platform: 'anthropic', allow_image_generation: false },
      { id: 48, name: 'Video', platform: 'minimax', allow_image_generation: true },
    ]
    const f = await fixture({ groups, models: ['gpt-5.1', 'MiniMax-H3'] })
    await f.account.signInWithPassword('user@example.com', 'password')
    await f.account.selectGroup('41' as Sub2apiGroupId)
    expect(await f.account.getImageModels('15' as Sub2apiGroupId)).toMatchObject({ ok: true, data: ['gpt-5.1'] })
    expect(await f.context.sub2apiMedia.videoModels('48' as Sub2apiGroupId)).toMatchObject({ ok: true, data: ['MiniMax-H3'] })
    expect(f.requests.filter(request => request.path === '/api/v1/desktop/key')).toHaveLength(0)

    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g41', model: 'gpt-5.1' })
    for await (const _chunk of prepared.stream({ ...prepared.config, messages: [] })) { /* Drain reply. */ }
    expect(f.requests.filter(request => request.path === '/api/v1/desktop/key').map(r => r.body.group_id)).toEqual([41])

    const firstDeviceId = f.requests.find(request => request.path === '/api/v1/desktop/oauth/register')?.body.device_id
    expect(typeof firstDeviceId).toBe('string')
    f.rejectProfile()
    await f.account.refresh()
    expect(f.requests.some(request => request.path === '/api/v1/desktop/oauth/revoke')).toBe(true)

    const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
    await entry.update({ disabled: true })
    await entry.update({ disabled: false })
    await f.context.sub2apiAccount.startSignIn()
    const registrations = f.requests.filter(request => request.path === '/api/v1/desktop/oauth/register')
    expect(registrations).toHaveLength(2)
    expect(registrations[1]?.body.device_id).toBe(firstDeviceId)

    const legacy = await fixture({ legacyModelsOnly: true, groups: [{ id: 3, name: 'Legacy', platform: 'openai', allow_image_generation: true }] })
    expect((await legacy.account.signInWithPassword('user@example.com', 'password')).models).toEqual(['relay-model'])
    expect(await legacy.account.getImageModels('3' as Sub2apiGroupId)).toMatchObject({ ok: true, data: ['relay-model'] })
    expect(legacy.requests.filter(request => request.path === '/api/v1/desktop/key')).toHaveLength(1)
  })

  it('registers all authorized groups, restores locally without network wait, and auto-syncs via ETag', async () => {
    const groups = [
      { id: 2, name: 'OpenAI 系列', platform: 'openai' },
      { id: 15, name: 'Gemini满血分组', platform: 'gemini' },
      { id: 48, name: 'Video Only', platform: 'minimax', allow_image_generation: true },
    ]
    const f = await fixture({
      productShortName: 'WSS',
      catalogEndpoint: true,
      groups,
      groupModels: { 2: ['gpt-5.1'], 15: ['gemini-4-carbon'], 48: ['MiniMax-H3'] },
    })
    await f.account.signInWithPassword('user@example.com', 'password')
    expect(f.context.llm.listProviders()).toMatchObject([
      { id: 'sub2api-u7-g2', name: 'WSS · OpenAI 系列' },
      { id: 'sub2api-u7-g15', name: 'WSS · Gemini满血分组' },
    ])
    expect((await f.context.llm.listModels('sub2api-u7-g2')).map(m => m.id)).toEqual(['gpt-5.1'])
    expect((await f.context.llm.listModels('sub2api-u7-g15')).map(m => m.id)).toEqual(['gemini-4-carbon'])
    expect(f.requests.filter(request => request.path === '/api/v1/desktop/key')).toHaveLength(0)

    const hidden = await f.account.setGroupVisibility('2' as Sub2apiGroupId, false)
    expect(hidden.hiddenGroups).toEqual(['2'])
    expect(f.context.llm.listProviders().map(provider => provider.id)).toEqual(['sub2api-u7-g15'])
    await f.account.setGroupVisibility('2' as Sub2apiGroupId, true)
    expect(f.context.llm.listProviders().map(provider => provider.id)).toEqual(['sub2api-u7-g2', 'sub2api-u7-g15'])

    const catalogCallsBeforeReload = f.requests.filter(request => request.path === '/api/v1/desktop/catalog').length
    const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
    await entry.update({ disabled: true })
    await entry.update({ disabled: false })

    // getState resolves immediately from the local catalog cache and performs a 304 conditional check in background.
    const restored = await f.context.sub2apiAccount.getState()
    expect(restored.models).toEqual(['gpt-5.1'])
    expect(f.context.llm.listProviders().map(provider => provider.id)).toEqual(['sub2api-u7-g2', 'sub2api-u7-g15'])
    await expect.poll(() => f.requests.filter(request => request.path === '/api/v1/desktop/catalog').length)
      .toBe(catalogCallsBeforeReload + 1)

    // Platform adds a new Claude group; conditional revalidation updates providers automatically.
    f.setGroups([...groups, { id: 39, name: 'Claude kiro系列', platform: 'anthropic' }])
    f.setGroupModels({ 2: ['gpt-5.1'], 15: ['gemini-4-carbon'], 39: ['claude-sonnet-4-6'], 48: ['MiniMax-H3'] })
    await entry.update({ disabled: true })
    await entry.update({ disabled: false })
    await f.context.sub2apiAccount.getState()
    await expect.poll(() => f.context.llm.listProviders().map(provider => provider.id))
      .toEqual(['sub2api-u7-g2', 'sub2api-u7-g15', 'sub2api-u7-g39'])
    expect(f.requests.filter(request => request.path === '/api/v1/desktop/key')).toHaveLength(0)

    // Selecting a manual gatewayOrigin still syncs and restores all groups via /api/v1/desktop/catalog!
    await f.context.sub2apiAccount.setGateway(f.origin as GatewayId, true)
    await f.context.sub2apiAccount.selectGroup('15' as Sub2apiGroupId)
    await entry.update({ disabled: true })
    await entry.update({ disabled: false })
    await f.context.sub2apiAccount.getState()
    expect(f.context.llm.listProviders().map(provider => provider.id))
      .toEqual(['sub2api-u7-g2', 'sub2api-u7-g15', 'sub2api-u7-g39'])
  })

  it('preserves all enabled groups across restart and refresh on multi-gateway servers without /desktop/catalog', async () => {
    const groups = [
      { id: 9, name: 'Grok Heavy系列（满血）', platform: 'grok' },
      { id: 15, name: 'Gemini满血分组', platform: 'gemini' },
      { id: 39, name: 'Claude 备用', platform: 'anthropic' },
    ]
    const modelsByKey: Record<string, string[]> = {
      'key-9': ['grok-4.6', 'grok-4.7'],
      'key-15': ['gemini-3.8-flash', 'gemini-4-carbon'],
      'key-39': ['claude-sonnet-4-6'],
    }
    const f = await fixture({
      productShortName: 'WSS',
      legacyModelsOnly: true,
      groups,
      feature: (req, res, raw) => {
        const path = new URL(req.url ?? '/', 'http://localhost').pathname
        if (path === '/api/v1/desktop/gateways') {
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({
            code: 0,
            data: {
              api_base_url: `http://${req.headers.host}`,
              custom_endpoints: [{ name: '备用线路', endpoint: `http://${req.headers.host}`, description: '' }],
            },
          }))
          return true
        }
        if (path === '/api/v1/desktop/key') {
          const parsed = JSON.parse(raw.toString('utf8')) as { group_id: number }
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({
            code: 0,
            data: {
              id: parsed.group_id,
              group_id: parsed.group_id,
              key: `key-${parsed.group_id}`,
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            },
          }))
          return true
        }
        if (path === '/v1/models') {
          const key = (req.headers.authorization ?? '').replace('Bearer ', '')
          const ids = modelsByKey[key] ?? []
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ data: ids.map(id => ({ id })) }))
          return true
        }
        return false
      },
    })

    await f.account.signInWithPassword('user@example.com', 'password')
    await f.account.setGroupVisibility('39' as Sub2apiGroupId, false)
    await f.account.selectGroup('15' as Sub2apiGroupId)
    expect(f.context.llm.listProviders().map(p => p.id)).toEqual(['sub2api-u7-g9', 'sub2api-u7-g15'])
    expect((await f.context.llm.listModels('sub2api-u7-g9')).map(m => m.id)).toEqual(['grok-4.6', 'grok-4.7'])
    expect((await f.context.llm.listModels('sub2api-u7-g15')).map(m => m.id)).toEqual(['gemini-3.8-flash', 'gemini-4-carbon'])

    // Simulate quitting WSS and reopening with Gemini selected: Grok MUST remain in the model picker!
    const keyCallsBeforeRestart = f.requests.filter(request => request.path === '/api/v1/desktop/key').length
    const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
    await entry.update({ disabled: true })
    await entry.update({ disabled: false })
    const restored = await f.context.sub2apiAccount.getState()
    expect(restored.selectedGroup).toBe('15')
    expect(restored.groups.map(g => [g.id, g.modelCount])).toEqual([['9', 2], ['15', 2], ['39', 1]])
    expect(f.context.llm.listProviders().map(p => p.id)).toEqual(['sub2api-u7-g9', 'sub2api-u7-g15'])
    expect((await f.context.llm.listModels('sub2api-u7-g9')).map(m => m.id)).toEqual(['grok-4.6', 'grok-4.7'])
    expect((await f.context.llm.listModels('sub2api-u7-g15')).map(m => m.id)).toEqual(['gemini-3.8-flash', 'gemini-4-carbon'])
    expect(f.requests.filter(request => request.path === '/api/v1/desktop/key')).toHaveLength(keyCallsBeforeRestart)

    // Manual refresh also preserves both enabled groups (Grok + Gemini) without leasing a new key for hidden group 39.
    const hiddenGroupKeyCalls = () =>
      f.requests.filter(request => request.path === '/api/v1/desktop/key' && request.body.group_id === 39).length
    const hiddenCallsBeforeRefresh = hiddenGroupKeyCalls()
    await f.context.sub2apiAccount.refresh()
    expect(f.context.llm.listProviders().map(p => p.id)).toEqual(['sub2api-u7-g9', 'sub2api-u7-g15'])
    expect(hiddenGroupKeyCalls()).toBe(hiddenCallsBeforeRefresh)
  })

  it('surfaces antigravity_only group 403 client restrictions as CLIENT_RESTRICTED instead of AUTH without retrying', async () => {
    let inferenceCalls = 0
    const f = await fixture({
      protocol: 'auto',
      agentLoop: true,
      groups: [{ id: 18, name: 'Gemini科研分组', platform: 'antigravity', antigravity_only: true }],
      groupModels: { 18: ['gemini-4-neon'] },
      feature: (req, res) => {
        const path = new URL(req.url ?? '/', 'http://localhost').pathname
        if (req.method === 'POST' && path.startsWith('/v1beta/models/')) {
          inferenceCalls++
          res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            error: {
              code: 403,
              message: 'This group only allows official Antigravity clients',
              status: 'PERMISSION_DENIED',
            },
          }))
          return true
        }
        return false
      },
    })

    const signedIn = await f.account.signInWithPassword('user@example.com', 'password')
    expect(signedIn.groups).toEqual([
      expect.objectContaining({ id: '18', name: 'Gemini科研分组', platform: 'antigravity', antigravityOnly: true }),
    ])

    const prepared = await f.context.llm.prepareCall({ provider: 'sub2api-u7-g18', model: 'gemini-4-neon' })
    const chunks = []
    for await (const chunk of prepared.stream({ ...prepared.config, messages: [{ role: 'user', content: [{ type: 'text', text: '1' }] }] })) {
      chunks.push(chunk)
    }
    const finish = chunks.find(chunk => chunk.type === 'finish')
    expect(finish).toMatchObject({
      type: 'finish',
      reason: {
        kind: 'error',
        failure: {
          code: 'CLIENT_RESTRICTED',
          message: expect.stringContaining('当前分组「Gemini科研分组」仅限官方 Antigravity 客户端调用（403）') as string,
        },
      },
    })
    expect(inferenceCalls).toBe(1)
    expect((await f.account.getState()).status).toBe('signed-in')

    // Preserves antigravityOnly across catalog cache reload.
    const entry = [...f.context.loader.entries()].find(value => value.options.id === 'account')!
    await entry.update({ disabled: true })
    await entry.update({ disabled: false })
    expect((await f.context.sub2apiAccount.getState()).groups).toEqual([
      expect.objectContaining({ id: '18', antigravityOnly: true }),
    ])
  })

  it('prefers a non-antigravityOnly group on initial sign-in while preserving an explicit selection', async () => {
    const f = await fixture({
      groups: [
        { id: 18, name: 'Official Antigravity', platform: 'antigravity', antigravity_only: true },
        { id: 21, name: 'OpenAI Main', platform: 'openai' },
      ],
      groupModels: { 18: ['gemini-4-neon'], 21: ['gpt-6.3-astra'] },
    })

    const signedIn = await f.account.signInWithPassword('user@example.com', 'password')
    expect(signedIn.selectedGroup).toBe('21')

    const switched = await f.account.selectGroup('18' as Sub2apiGroupId)
    expect(switched.selectedGroup).toBe('18')
    const refreshed = await f.account.refresh()
    expect(refreshed.selectedGroup).toBe('18')
  })
})
