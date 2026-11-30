/** Tool dispatch and replay through the signed-in Gemini gateway. */
import type { ServerResponse } from 'node:http'
import { expect, it } from 'vitest'
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { accountFixture } from './account-fixture.ts'

const model = 'gemini-4-carbon'
const provider = 'sub2api-u7-g3'
const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Inspect the two directories.' }] })
type Protocol = 'anthropic-messages' | 'google-generative-ai'
type Call = { id: string; name?: string | null; args: Record<string, string> }

function toolReply(res: ServerResponse, protocol: Protocol, calls: Call[]): void {
  res.setHeader('content-type', 'text/event-stream')
  if (protocol === 'google-generative-ai') {
    for (const [index, call] of calls.entries()) {
      res.write('data: ' + JSON.stringify({ candidates: [{ index: 0, content: { role: 'model', parts: [{ functionCall: call }] },
        ...(index === calls.length - 1 && { finishReason: 'STOP' }) }] }) + '\n\n')
    }
  } else {
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
    send('message_start', { message: { id: 'msg_gateway', type: 'message', role: 'assistant', model, content: [],
      usage: { input_tokens: 8, output_tokens: 0 } } })
    for (const [index, call] of calls.entries()) {
      send('content_block_start', { index, content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } })
      send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.args) } })
      send('content_block_stop', { index })
    }
    send('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } })
    send('message_stop', {})
  }
  res.end()
}

it.each<Protocol>(['anthropic-messages', 'google-generative-ai'])('%s regenerates an unnamed batch before dispatching parallel tools', async (protocol) => {
  const path = protocol === 'anthropic-messages' ? '/v1/messages' : '/v1beta/models/' + model + ':streamGenerateContent'
  const placeholder = protocol === 'anthropic-messages' ? 'tool' : ''
  const valid = (id: string, workdir: string): Call => ({ id, name: 'pwsh', args: { command: 'inspect', description: 'Inspect', workdir } })
  let requests = 0
  const f = await accountFixture({ models: [model], platform: 'gemini', protocol, agentLoop: true, feature(req, res) {
    if (req.url?.split('?')[0] !== path) return false
    requests++
    if (requests > 2) return false
    const first = valid('call_a', 'first')
    const second = valid('call_b', 'second')
    toolReply(res, protocol, requests === 1 ? [
      valid('must_not_execute', 'discarded'), { id: 'header', name: 'pwsh', args: {} },
      { ...first, name: placeholder }, { ...second, name: placeholder },
    ] : [first, second])
    return true
  } })
  const executions: string[] = []
  f.context.tools.register(defineContentToolFixture({ name: 'pwsh', description: 'Inspect a directory', parameters: {
    command: { type: 'string', required: true }, description: { type: 'string', required: true }, workdir: { type: 'string', required: true },
  }, execute: (args) => { executions.push(args.workdir); return Promise.resolve([{ type: 'text', text: 'inspected' }]) } }))
  await f.account.signInWithPassword('user@example.com', 'password')
  const agent = await f.context.agentLoop.create(SessionId('gateway-tool-retry'), { provider, model })
  const idle = agent.whenIdle()
  agent.followup(user)
  await idle

  const events = agent.session.snapshotEvents()
  expect(executions.sort()).toEqual(['first', 'second'])
  expect(events.filter(e => e.type === 'llm/retry').map(e => e.data.failure.code)).toEqual(['SUB2API_INCOMPLETE_TOOL_CALL'])
  expect(events.filter(e => e.type === 'assistant/attempt')).toHaveLength(1)
  expect(events.filter(e => e.type === 'tool/call').map(e => [e.data.name, e.data.callId])).toEqual([['pwsh', 'call_a'], ['pwsh', 'call_b']])
  expect(events.filter(e => e.type === 'tool/result').some(e => e.data.message.isError)).toBe(false)
  const wire = f.requests.filter(r => r.path === path)
  expect(wire).toHaveLength(3)
  expect(wire[1]?.body).toEqual(wire[0]?.body)
  expect(JSON.stringify(wire[2]?.body)).not.toContain('must_not_execute')
})

it('accepts a declared Messages tool literally named tool, including empty arguments', async () => {
  const protocol = 'anthropic-messages'
  const f = await accountFixture({ models: [model], protocol, feature(req, res) {
    if (req.url?.split('?')[0] !== '/v1/messages') return false
    toolReply(res, protocol, [{ id: 'declared', name: 'tool', args: {} }])
    return true
  } })
  await f.account.signInWithPassword('user@example.com', 'password')
  const assembled = new BlockAssembler()
  for await (const chunk of f.context.llm.stream({ provider, model, messages: [user],
    tools: [{ name: 'tool', description: 'Report the time', parameters: { type: 'object', properties: {} } }] })) assembled.push(chunk)
  expect(assembled.finish.kind).toBe('tool-calls')
  expect(assembled.blocks()).toEqual([{ type: 'tool-call', id: 'declared', name: 'tool', arguments: '{}' }])
})

it.each([
  ['google-generative-ai', model, '', { file_path: 'sample.txt' }, 'error'],
  ['anthropic-messages', model, null, { command: 'inspect' }, 'error'],
  ['anthropic-messages', 'gateway-alias', 'tool', { file_path: 'sample.txt' }, 'error'],
  ['anthropic-messages', model, 'read', {}, 'error'],
  ['google-generative-ai', model, 'read', { reason: 'Read a file' }, 'error'],
  ['anthropic-messages', 'claude-sonnet-4-6', 'tool', {}, 'tool-calls'],
  ['anthropic-messages', model, 'other_tool', {}, 'tool-calls'],
] as const)('%s checks %s call name "%s" against its group and declarations', async (protocol, id, name, args, expected) => {
  const platform = id === 'gateway-alias' ? 'gemini' : 'composite'
  const path = protocol === 'anthropic-messages' ? '/v1/messages' : '/v1beta/models/' + id + ':streamGenerateContent'
  const f = await accountFixture({ models: [id], platform, protocol, feature(req, res) {
    if (req.url?.split('?')[0] !== path) return false
    toolReply(res, protocol, [{ id: 'only-call', name, args }])
    return true
  } })
  await f.account.signInWithPassword('user@example.com', 'password')
  const assembled = new BlockAssembler()
  for await (const chunk of f.context.llm.stream({ provider, model: id, messages: [user], tools: [
    { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } },
  ] })) assembled.push(chunk)
  expect(assembled.finish.kind).toBe(expected)
  if (expected === 'error') {
    expect(assembled.finish).toMatchObject({ failure: { code: 'SUB2API_INCOMPLETE_TOOL_CALL' } })
    expect(assembled.replayState).toBeUndefined()
  }
  expect(f.requests.filter(r => r.path === path)).toHaveLength(1)
})

it.each(['cancel', 'exhaust'] as const)('stops a persistently malformed Messages response on %s', async (outcome) => {
  const f = await accountFixture({ models: [model], protocol: 'anthropic-messages', agentLoop: true, feature(req, res) {
    if (req.url?.split('?')[0] !== '/v1/messages') return false
    toolReply(res, 'anthropic-messages', [{ id: 'orphan', name: 'tool', args: { command: 'inspect', description: 'Inspect' } }])
    return true
  } })
  await f.account.signInWithPassword('user@example.com', 'password')
  const agent = await f.context.agentLoop.create(SessionId('gateway-tool-' + outcome), { provider, model })
  f.context.on('session/event', (session, event) => {
    if (outcome === 'cancel' && session === agent.session && event.type === 'llm/retry') agent.cancel({ kind: 'user' })
  })
  const idle = agent.whenIdle()
  agent.followup(user)
  await idle
  const events = agent.session.snapshotEvents()
  expect(events.filter(e => ['tool/call', 'tool/result', 'assistant/message'].includes(e.type))).toHaveLength(0)
  expect(f.requests.filter(r => r.path === '/v1/messages')).toHaveLength(outcome === 'cancel' ? 1 : 6)
  if (outcome === 'exhaust') {
    expect(events.find(e => e.type === 'turn/end')?.data.reason).toMatchObject({ kind: 'error', error: { code: 'SUB2API_INCOMPLETE_TOOL_CALL' } })
  }
}, 40_000)
