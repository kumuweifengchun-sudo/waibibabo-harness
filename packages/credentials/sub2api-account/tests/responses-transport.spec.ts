/** Loopback WS/SSE behavior, incremental history, uncertain outcomes and account ownership. */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { once } from 'node:events'
import { afterEach, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { BlockAssembler, createUserMessage, type Message } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'session-title': true
  }
}
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ResponsesTransport } from '../src/responses-transport.ts'
import { Config } from '../src/config.ts'
import { accountFixture } from './account-fixture.ts'

const cleanups: Array<() => Promise<unknown>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })
type Frame = Record<string, unknown> & { input?: unknown[] }

function responseItem(id: string) {
  return { id: `msg_${id}`, type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: 'WS reply', annotations: [], logprobs: [] }] }
}

function complete(socket: WebSocket, id: string) {
  const item = responseItem(id)
  const content = item.content[0]
  socket.send(JSON.stringify({ type: 'response.created', response: { id, status: 'in_progress', output: [] } }))
  socket.send(JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } }))
  socket.send(JSON.stringify({ type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0,
    part: { ...content, text: '' } }))
  socket.send(JSON.stringify({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'WS reply' }))
  socket.send(JSON.stringify({ type: 'response.output_item.done', output_index: 0, item }))
  socket.send(JSON.stringify({ type: 'response.completed', response: { id, status: 'completed', output: [responseItem(id)],
    usage: { input_tokens: 9, output_tokens: 2, total_tokens: 11 } } }))
}

function attach(server: Server, handle: (socket: WebSocket, body: Frame) => void) {
  const sockets: WebSocket[] = []
  const requests: IncomingMessage[] = []
  const frames: Frame[] = []
  const failures: unknown[] = []
  const ws = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request, socket, head) => {
    requests.push(request)
    ws.handleUpgrade(request, socket, head, (connection) => {
      sockets.push(connection)
      connection.on('message', (data) => {
        try {
          const buffer = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
          const body = JSON.parse(buffer.toString('utf8')) as Frame
          frames.push(body)
          handle(connection, body)
        } catch (error) { failures.push(error); connection.terminate() }
      })
    })
  })
  cleanups.push(async () => {
    for (const socket of sockets) socket.terminate()
    await new Promise<void>((resolve) => { ws.close(() => { resolve() }) })
    expect(failures).toEqual([])
  })
  return { sockets, requests, frames }
}

async function fixture(handle: (socket: WebSocket, body: Frame) => void = (socket) => { complete(socket, 'resp_one') },
  options: Partial<Config> = {}) {
  const posts: unknown[] = []
  const failures: unknown[] = []
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array))
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      posts.push(body)
      response.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: {"type":"http-fixture"}\n\n')
    })().catch((error: unknown) => { failures.push(error); response.destroy() })
  })
  cleanups.push(async () => {
    await new Promise<void>((resolve) => { server.close(() => { resolve() }); server.closeAllConnections() })
    expect(failures).toEqual([])
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('Fixture did not bind')
  const baseURL = `http://127.0.0.1:${address.port}/v1`
  const transport = new ResponsesTransport(Config({ platformOrigin: baseURL, productName: 'WS fixture', responsesTransport: 'auto', ...options }), new AbortController().signal)
  const ws = attach(server, handle)
  cleanups.push(() => transport.dispose())
  const call = (body: object, session = 'session-one', signal?: AbortSignal, key = 'inference-lease') =>
    transport.fetchFor(baseURL, session)(baseURL + '/responses', { method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5.1', stream: true, store: false, ...body }),
      ...signal === undefined ? {} : { signal } })
  return { ...ws, server, transport, posts, call }
}

it('reconnects an opted-in quota rejection with full history and keeps WebSocket active', async () => {
  const first = { role: 'user', content: 'hello' }
  const f = await fixture((socket, frame) => {
    if (frame.previous_response_id) socket.close(1013, 'wss_account_quota_reconnect')
    else complete(socket, 'resp_one')
  }, { responsesIncrementalHistory: true })
  await (await f.call({ input: [first] })).text()
  const input = [first, responseItem('resp_one'), { role: 'user', content: 'continue' }]
  expect(await (await f.call({ input })).text()).toContain('response.completed')
  expect(f.requests.map(request => request.headers['x-wss-transport-reconnect'])).toEqual(['1', '1'])
  expect(f.frames[1]).toMatchObject({ previous_response_id: 'resp_one', input: [input[2]] })
  expect(f.frames[2]).toMatchObject({ input })
  expect(f.frames[2]).not.toHaveProperty('previous_response_id')
  expect(f.posts).toEqual([])
})

it('reuses the connection and sends complete history by default even after a matching completed response', async () => {
  const f = await fixture((socket, body) => {
    if (body.previous_response_id !== undefined) socket.close(1011, 'upstream websocket proxy failed')
    else complete(socket, 'resp_one')
  })
  const first = { role: 'user', content: 'hello' }
  await (await f.call({ input: [first] })).text()
  const input = [first, responseItem('resp_one'), { role: 'user', content: 'continue' }]
  expect(await (await f.call({ input })).text()).toContain('response.completed')
  expect(f.requests).toHaveLength(1)
  expect(f.frames[1]).toMatchObject({ input })
  expect(f.frames[1]).not.toHaveProperty('previous_response_id')
  expect(f.posts).toEqual([])
})

it('reuses the connection and sends only new input when incremental history is explicitly enabled', async () => {
  const f = await fixture(undefined, { responsesIncrementalHistory: true })
  const first = { role: 'user', content: 'a'.repeat(20000) }
  const next = { role: 'user', content: 'next' }
  await (await f.call({ input: [first] })).text()
  await (await f.call({ input: [first, responseItem('resp_one'), next] })).text()
  expect(f.requests).toHaveLength(1)
  expect(f.requests[0]?.headers.authorization).toBe('Bearer inference-lease')
  expect(f.frames[1]).toMatchObject({ type: 'response.create', previous_response_id: 'resp_one', input: [next], store: false })
  expect(f.frames[0]).not.toHaveProperty('stream')
  expect(JSON.stringify(f.frames[1]).length).toBeLessThan(JSON.stringify(f.frames[0]).length / 10)
  expect(f.posts).toEqual([])
})

it('sends complete input after compaction, changed options, another session or a rotated key', async () => {
  const f = await fixture(undefined, { responsesIncrementalHistory: true })
  await (await f.call({ input: [{ role: 'user', content: 'old' }] })).text()
  await (await f.call({ input: [{ role: 'user', content: 'compacted' }] })).text()
  await (await f.call({ input: [{ role: 'user', content: 'compacted' }, responseItem('resp_one')], model: 'gpt-other' })).text()
  await (await f.call({ input: [] }, 'session-two')).text()
  await (await f.call({ input: [] }, 'session-two', undefined, 'new-lease')).text()
  expect(f.frames.every(body => body.previous_response_id === undefined)).toBe(true)
  expect(f.requests).toHaveLength(3)
})

it('replays full history once when the connection explicitly rejects a missing previous response', async () => {
  const f = await fixture((socket, body) => {
    if (body.previous_response_id) socket.send(JSON.stringify({ type: 'error', status: 400, error: { code: 'previous_response_not_found' } }))
    else complete(socket, 'resp_one')
  }, { responsesIncrementalHistory: true })
  const first = { role: 'user', content: 'hello' }
  await (await f.call({ input: [first] })).text()
  const input = [first, responseItem('resp_one'), { role: 'user', content: 'again' }]
  await (await f.call({ input })).text()
  expect(f.frames).toHaveLength(3)
  expect(f.frames[1]).toHaveProperty('previous_response_id', 'resp_one')
  expect(f.frames[2]).toMatchObject({ input })
  expect(f.frames[2]).not.toHaveProperty('previous_response_id')
  expect(f.posts).toEqual([])
})

it.each([404, 426, 502])('falls back before submission for handshake HTTP %s and caches the failure', async (status) => {
  const f = await fixture()
  f.server.removeAllListeners('upgrade')
  let upgrades = 0
  f.server.on('upgrade', (_request, socket) => {
    upgrades++
    socket.end(`HTTP/1.1 ${status} Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
  })
  const input = [{ role: 'user', content: 'hello' }]
  expect(await (await f.call({ input })).text()).toContain('http-fixture')
  await (await f.call({ input })).text()
  expect(upgrades).toBe(1)
  expect(f.posts).toEqual([{ model: 'gpt-5.1', stream: true, store: false, input }, { model: 'gpt-5.1', stream: true, store: false, input }])
})

it('does not retry an authentication rejection as HTTP', async () => {
  const f = await fixture()
  f.server.removeAllListeners('upgrade')
  f.server.on('upgrade', (_request, socket) => { socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n') })
  expect((await f.call({ input: [] })).status).toBe(401)
  expect(f.posts).toEqual([])
})

it('delegates submitted-request recovery to the agent retry policy', async () => {
  const f = await fixture((socket) => { socket.terminate() })
  await expect((await f.call({ input: [] })).text()).rejects.toMatchObject({ code: 'TRANSPORT' })
  expect(f.frames).toHaveLength(1)
  expect(f.posts).toEqual([])
})

it.each([
  { tools: [{ type: 'mcp', server_label: 'external', server_url: 'https://example.test/mcp' }] },
  { tools: [{ type: 'future_remote_tool' }] },
  { background: true },
  { previous_response_id: 'resp_external' },
])('keeps unknown external outcomes out of normal retries: %j', async (body) => {
  const f = await fixture((socket) => { socket.close(1011, 'upstream websocket proxy failed') })
  await expect((await f.call({ input: [], ...body })).text()).rejects.toMatchObject({ code: 'RESPONSES_OUTCOME_UNKNOWN' })
  expect(f.posts).toEqual([])
})

it('does not classify a WS policy rejection as a transient disconnect', async () => {
  const f = await fixture((socket) => { socket.close(1008, 'request rejected') })
  await expect((await f.call({ input: [] })).text()).rejects.toMatchObject({ code: 'RESPONSES_OUTCOME_UNKNOWN' })
})

it('checks a cached connection before submitting the next request and falls back if it stops responding', async () => {
  const f = await fixture(undefined, { connectionProbeTimeoutMs: 100 })
  const first = { role: 'user', content: 'first' }
  await (await f.call({ input: [first] })).text()
  f.sockets[0]!.pause()
  const input = [first, responseItem('resp_one'), { role: 'user', content: 'next' }]
  expect(await (await f.call({ input }, 'session-one', AbortSignal.timeout(3000))).text()).toContain('http-fixture')
  expect(f.frames).toHaveLength(1)
  expect(f.posts).toEqual([{ model: 'gpt-5.1', stream: true, store: false, input }])
})

it.each(['abort', 'dispose'])('does not submit or fall back when %s interrupts a cached-connection probe', async (operation) => {
  const f = await fixture()
  await (await f.call({ input: [] })).text()
  const abort = new AbortController()
  let probed = false
  let disposed = Promise.resolve()
  f.sockets[0]!.once('ping', () => {
    probed = true
    if (operation === 'abort') abort.abort()
    else disposed = f.transport.dispose()
  })
  await expect(f.call({ input: [] }, 'session-one', abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
  await disposed
  expect(probed).toBe(true)
  expect(f.frames).toHaveLength(1)
  expect(f.posts).toEqual([])
})

it('preserves the close status and uses HTTP for a later request after an uncertain WS interruption', async () => {
  const f = await fixture((socket) => { socket.close(1011, 'upstream websocket proxy failed') })
  await expect((await f.call({ input: [] })).text()).rejects.toThrow('1011: upstream websocket proxy failed')
  expect(f.posts).toEqual([])
  const input = [{ role: 'user', content: 'continue after checking the failed request' }]
  expect(await (await f.call({ input })).text()).toContain('http-fixture')
  expect(f.requests).toHaveLength(1)
  expect(f.frames).toHaveLength(1)
  expect(f.posts).toEqual([{ model: 'gpt-5.1', stream: true, store: false, input }])
})

it('recovers an explicitly rejected connection limit using full HTTP history', async () => {
  let calls = 0
  const f = await fixture((socket) => {
    if (++calls === 1) complete(socket, 'resp_one')
    else socket.send(JSON.stringify({ type: 'error', status: 400, error: { code: 'websocket_connection_limit_reached' } }))
  }, { responsesIncrementalHistory: true })
  const first = { role: 'user', content: 'first' }
  await (await f.call({ input: [first] })).text()
  const input = [first, responseItem('resp_one'), { role: 'user', content: 'next' }]
  expect(await (await f.call({ input })).text()).toContain('http-fixture')
  expect(f.frames[1]).toMatchObject({ previous_response_id: 'resp_one' })
  expect(f.posts).toEqual([{ model: 'gpt-5.1', stream: true, store: false, input }])
})

it('cancels an active stream and closes all connections on disposal', async () => {
  const received = Promise.withResolvers<undefined>()
  const f = await fixture((socket) => { socket.send(JSON.stringify({ type: 'response.created' })); received.resolve(undefined) })
  const abort = new AbortController()
  const body = await f.call({ input: [] }, 'session-one', abort.signal)
  const rejected = expect(body.text()).rejects.toMatchObject({ name: 'AbortError' })
  await received.promise
  abort.abort()
  await rejected
  await f.transport.dispose()
  expect(f.posts).toEqual([])
  await expect(f.call({ input: [] })).rejects.toMatchObject({ name: 'AbortError' })
})

it('keeps concurrent requests on separate sockets and retires routes without interrupting accepted work', async () => {
  const received = Promise.withResolvers<undefined>()
  let count = 0
  const f = await fixture((socket) => {
    socket.send(JSON.stringify({ type: 'response.created' }))
    if (++count === 2) received.resolve(undefined)
  })
  const first = await f.call({ input: [] })
  const second = await f.call({ input: [] })
  const reads = Promise.all([first.text(), second.text()])
  await received.promise
  expect(f.sockets).toHaveLength(2)
  f.transport.clear()
  for (const socket of f.sockets) complete(socket, 'resp_parallel')
  expect(await reads).toHaveLength(2)
  await f.transport.dispose()
  expect(f.posts).toEqual([])
})

it('honors an explicit HTTP setting without opening a socket', async () => {
  const f = await fixture(undefined, { responsesTransport: 'sse' })
  await (await f.call({ input: [] })).text()
  expect(f.requests).toEqual([])
  expect(f.posts).toHaveLength(1)
})

it('uses full HTTP input when the gateway explicitly confirms it has not forwarded the WS request', async () => {
  const f = await fixture((socket) => {
    socket.send(JSON.stringify({ type: 'error', status: 503, error: { code: 'websocket_unavailable', http_fallback: true } }))
  })
  const input = [{ role: 'user', content: 'hello' }]
  expect(await (await f.call({ input })).text()).toContain('http-fixture')
  expect(f.posts).toEqual([{ model: 'gpt-5.1', stream: true, store: false, input }])
  expect(f.requests[0]?.headers['x-wss-transport-fallback']).toBe('sse')
})

it.each(['websocket_unavailable', 'websocket_connection_limit_reached'])('does not accept %s after the server starts a response', async (code) => {
  const f = await fixture((socket) => {
    socket.send(JSON.stringify({ type: 'response.created' }))
    socket.send(JSON.stringify({ type: 'error', error: { code, http_fallback: true } }))
  })
  expect(await (await f.call({ input: [] })).text()).toContain(code)
  expect(f.posts).toEqual([])
})

it('uses leased credentials, decodes Responses through the SDK and preserves continuation through real account composition', async () => {
  const f = await accountFixture({ protocol: 'auto', models: ['gpt-5.1'], responsesTransport: 'auto', responsesIncrementalHistory: true })
  const ws = attach(f.server, (socket) => { complete(socket, 'resp_one') })
  await f.account.signInWithPassword('user@example.com', 'fake-password')
  const run = async (messages: readonly Message[]) => {
    const assembler = new BlockAssembler()
    for await (const chunk of f.context.llm.stream({ provider: 'sub2api-u7-g3', model: 'gpt-5.1',
      sessionId: SessionId('ws-account'), messages: [...messages] })) assembler.push(chunk)
    return assembler
  }
  const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })
  const first = await run([input])
  expect(first.finish, JSON.stringify(first.finish)).toMatchObject({ kind: 'stop' })
  expect(first.usage).toMatchObject({ inputTokens: 9, outputTokens: 2 })
  const assistant = first.message({ provider: 'sub2api-u7-g3', model: 'gpt-5.1',
    ...first.replayState === undefined ? {} : { replayState: first.replayState } })
  const next = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'next' }] })
  expect((await run([input, assistant, next])).finish).toMatchObject({ kind: 'stop' })
  expect(ws.requests).toHaveLength(1)
  expect(ws.frames[1]).toMatchObject({ previous_response_id: 'resp_one', input: [{ role: 'user' }] })
  expect(ws.requests[0]?.headers.authorization).toBe('Bearer short-inference-key')
  expect(f.requests.filter(request => request.path === '/v1/responses')).toEqual([])
  await f.account.signOut()
})

it('preserves a retryable WS interruption through the SDK without retrying inside a direct stream', async () => {
  const f = await accountFixture({ protocol: 'auto', models: ['gpt-5.1'], responsesTransport: 'auto' })
  const ws = attach(f.server, (socket) => { socket.terminate() })
  await f.account.signInWithPassword('user@example.com', 'fake-password')
  const assembler = new BlockAssembler()
  for await (const chunk of f.context.llm.stream({ provider: 'sub2api-u7-g3', model: 'gpt-5.1', messages: [] })) assembler.push(chunk)
  expect(assembler.finish).toMatchObject({ kind: 'error', failure: { code: 'TRANSPORT' } })
  expect(JSON.stringify(assembler.finish)).toContain('计费状态未知')
  expect(ws.frames).toHaveLength(1)
  expect(f.requests.filter(request => request.path === '/v1/responses')).toEqual([])
})

it.each(['recover', 'cancel'] as const)('handles a partial WS tool response after a completed tool: %s', async (outcome) => {
  const f = await accountFixture({ protocol: 'auto', models: ['gpt-5.1'], responsesTransport: 'auto', agentLoop: true })
  f.setReply('WS recovery complete')
  let effects = 0
  f.context.tools.register(defineContentToolFixture({ name: 'record_effect', description: 'Record one effect', parameters: {},
    execute: () => { effects++; return Promise.resolve([{ type: 'text', text: 'effect recorded' }]) } }))
  let interrupted: WebSocket | undefined
  const ws = attach(f.server, (socket) => {
    const item = { type: 'function_call', id: effects === 0 ? 'fc_first' : 'fc_partial',
      call_id: effects === 0 ? 'call_first' : 'call_partial', name: 'record_effect', arguments: '', status: 'in_progress' }
    socket.send(JSON.stringify({ type: 'response.created', response: { id: 'resp_tool', status: 'in_progress', output: [] } }))
    socket.send(JSON.stringify({ type: 'response.output_item.added', output_index: 0, item }))
    if (effects === 0) {
      const completed = { ...item, arguments: '{}', status: 'completed' }
      socket.send(JSON.stringify({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: '{}' }))
      socket.send(JSON.stringify({ type: 'response.output_item.done', output_index: 0, item: completed }))
      socket.send(JSON.stringify({ type: 'response.completed', response: { id: 'resp_tool', status: 'completed', output: [completed],
        usage: { input_tokens: 9, output_tokens: 2, total_tokens: 11 } } }))
    } else {
      interrupted = socket
      socket.send(JSON.stringify({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id, delta: '{' }))
    }
  })
  f.context.on('llm/stream', async function* (_request, next) {
    for await (const chunk of next()) {
      yield chunk
      if (chunk.type === 'tool-call-delta' && chunk.argumentsDelta === '{') interrupted?.close(1011, 'upstream websocket proxy failed')
    }
  })
  await f.account.signInWithPassword('user@example.com', 'fake-password')
  const agent = await f.context.agentLoop.create(SessionId(`ws-retry-${outcome}`), { provider: 'sub2api-u7-g3', model: 'gpt-5.1' })
  f.context.on('session/event', (session, event) => {
    if (outcome === 'cancel' && session === agent.session && event.type === 'llm/retry') agent.cancel({ kind: 'user' })
  })
  const idle = agent.whenIdle()
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Record one effect, then reply.' }] }))
  await idle
  const events = agent.session.snapshotEvents()
  const retries = events.filter(event => event.type === 'llm/retry')
  expect(retries.map(event => ({ retry: event.data.retry, code: event.data.failure.code })))
    .toEqual([{ retry: 1, code: 'TRANSPORT' }])
  expect(retries[0]?.data).toMatchObject({ maxRetries: 5 })
  expect(retries[0]?.data.failure.message).toContain('1011: upstream websocket proxy failed')
  expect(effects).toBe(1)
  expect(ws.frames).toHaveLength(2)
  expect(events.filter(event => event.type === 'tool/result')).toHaveLength(1)
  expect(events.filter(event => event.type === 'assistant/attempt')).toHaveLength(1)
  const http = f.requests.filter(request => request.path === '/v1/responses')
  if (outcome === 'recover') {
    expect(http).toHaveLength(1)
    expect(http[0]?.body.input).toEqual(ws.frames[1]?.input)
    expect(http[0]?.body).not.toHaveProperty('previous_response_id')
    expect(JSON.stringify(agent.session.deriveMessages().at(-1))).toContain('WS recovery complete')
    expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
  } else {
    expect(http).toEqual([])
    expect(events.filter(event => event.type === 'llm/retry-started')).toEqual([])
  }
})

it('falls back when a gateway never completes its WS handshake', async () => {
  const f = await fixture(undefined, { connectionProbeTimeoutMs: 100 })
  f.server.removeAllListeners('upgrade')
  f.server.on('upgrade', (_request, socket) => {
    socket.on('error', () => {})
    socket.on('end', () => { socket.destroy() })
    cleanups.push(async () => { socket.destroy() })
    socket.resume()
  })
  expect(await (await f.call({ input: [] })).text()).toContain('http-fixture')
  expect(f.posts).toHaveLength(1)
})

it('reports malformed WS events without replaying the request', async () => {
  const f = await fixture((socket) => { socket.send('invalid-json') })
  await expect((await f.call({ input: [] })).text()).rejects.toThrow('无法识别的数据')
  expect(f.posts).toEqual([])
})

it('continues with tool results after the SDK omits output status and normalizes argument whitespace', async () => {
  const item = { type: 'function_call', id: 'fc_one', call_id: 'call_one', name: 'read_file', status: 'completed', arguments: '{ "path": "a.txt" }' }
  const f = await fixture((socket) => {
    socket.send(JSON.stringify({ type: 'response.completed', response: { id: 'resp_tool', output: [item] } }))
  }, { responsesIncrementalHistory: true })
  const input = { role: 'user', content: 'read a file' }
  await (await f.call({ input: [input] })).text()
  const { status: _status, ...replay } = item
  const result = { type: 'function_call_output', call_id: item.call_id, output: 'contents' }
  await (await f.call({ input: [input, { ...replay, arguments: '{"path":"a.txt"}' }, result] })).text()
  expect(f.frames[1]).toMatchObject({ previous_response_id: 'resp_tool', input: [result] })
})

it('falls back on handshake HTTP 429 socket-cap rejection while preserving account-quota 429 headers', async () => {
  const f = await fixture()
  f.server.removeAllListeners('upgrade')
  let mode: 'socket-cap' | 'quota' = 'socket-cap'
  f.server.on('upgrade', (_request, socket) => {
    const payload = mode === 'socket-cap'
      ? JSON.stringify({ error: { type: 'rate_limit_error', code: 'websocket_connection_limit_reached', message: 'Too many open WebSocket connections' } })
      : JSON.stringify({ error: { type: 'rate_limit_error', code: 'rate_limit_exceeded', message: 'Account RPM exceeded' } })
    socket.end(`HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nRetry-After: 5\r\nContent-Length: ${Buffer.byteLength(payload)}\r\nConnection: close\r\n\r\n${payload}`)
  })
  const input = [{ role: 'user', content: 'hello' }]
  expect(await (await f.call({ input })).text()).toContain('http-fixture')
  expect(f.posts).toHaveLength(1)

  f.transport.clear()
  mode = 'quota'
  const quota = await f.call({ input })
  expect(quota.status).toBe(429)
  expect(quota.headers.get('retry-after')).toBe('5')
  expect(await quota.json()).toMatchObject({ error: { code: 'rate_limit_exceeded' } })
  expect(f.posts).toHaveLength(1)
})

it('routes session-title auxiliary calls over HTTP with isolated turn metadata without preempting main WS', async () => {
  let seenTurnMetadata: string | string[] | undefined
  const f = await accountFixture({
    protocol: 'auto', models: ['gpt-5.1'], responsesTransport: 'auto',
    feature: (req) => {
      if (req.url === '/v1/responses') seenTurnMetadata = req.headers['x-codex-turn-metadata']
      return false
    },
  })
  const ws = attach(f.server, (socket) => { complete(socket, 'resp_main') })
  await f.account.signInWithPassword('user@example.com', 'fake-password')
  const msg = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })
  const titleAssembler = new BlockAssembler()
  for await (const chunk of f.context.llm.stream({
    provider: 'sub2api-u7-g3', model: 'gpt-5.1', sessionId: SessionId('shared-session'),
    purpose: 'session-title', messages: [msg],
  })) titleAssembler.push(chunk)
  expect(titleAssembler.finish).toMatchObject({ kind: 'stop' })
  expect(ws.requests).toHaveLength(0)
  expect(f.requests.filter(request => request.path === '/v1/responses')).toHaveLength(1)
  expect(seenTurnMetadata).toBe(JSON.stringify({ request_kind: 'session_title' }))
})
