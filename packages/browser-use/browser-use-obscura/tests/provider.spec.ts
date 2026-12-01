import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import BrowserUseRegistry from '@deepseek-ai/dsh-browser-use'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import LlmRegistry from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import SessionRegistry from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as Provider from '../src/index.ts'
import {
  ObscuraBrowserError,
  buildObscuraArgs,
  buildObscuraEnv,
  detectSystemProxy,
  isValidObscuraProxyUrl,
  parseMacOSScutilProxy,
  parseWindowsRegProxy,
  resolveEnvProxy,
  resolveObscuraExecutable,
  snapshotObscuraConfig,
} from '../src/index.ts'

interface MockMcpCall {
  command: string
  args: string[]
  env?: Record<string, string> | undefined
  cwd?: string | undefined
  disposed: boolean
}

const mcpCalls: MockMcpCall[] = []

vi.mock('@deepseek-ai/dsh-mcp-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@deepseek-ai/dsh-mcp-client')>()
  return {
    ...actual,
    name: 'mcp-client',
    inject: ['tools', 'systemPrompt'],
    apply(ctx: Context, config: { serverName: string; command: string; args: string[]; env?: Record<string, string>; cwd?: string }) {
      const record: MockMcpCall = {
        command: config.command,
        args: config.args,
        env: config.env,
        cwd: config.cwd,
        disposed: false,
      }
      mcpCalls.push(record)
      ctx.tools.register(defineTool({
        name: `mcp__${config.serverName}__browser_snapshot`,
        description: 'Mock Obscura snapshot',
        parameters: {},
        output: {
          schema: { type: 'object', additionalProperties: true, properties: {} },
          render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
        },
        execute: async () => ({ ok: true, cwd: config.cwd ?? '' }),
      }))
      ctx.systemPrompt.section({ name: `mcp:${config.serverName}`, text: 'Obscura MCP instructions', order: 100 })
      ctx.effect(() => () => { record.disposed = true })
    },
  }
})

const tempRoots: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(async () => {
  mcpCalls.length = 0
  await Promise.all(tempRoots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('resolveObscuraExecutable and CLI builders', () => {
  it('resolves explicit config, env override, bundled primary runtime, and PATH in priority order', async () => {
    const root = await makeTempDir('obscura-resolve-')
    const binary = process.platform === 'win32' ? 'obscura.exe' : 'obscura'
    const explicit = join(root, 'explicit', binary)
    const envBin = join(root, 'env', binary)
    const primaryRoot = join(root, 'primary')
    const bundled = join(primaryRoot, 'dependencies', 'obscura', binary)
    const pathDir = join(root, 'bin')
    const pathBin = join(pathDir, binary)
    for (const file of [explicit, envBin, bundled, pathBin]) {
      await mkdir(join(file, '..'), { recursive: true })
      await writeFile(file, 'binary')
    }
    const env = {
      DSH_OBSCURA_EXECUTABLE: envBin,
      DSH_PRIMARY_RUNTIME: primaryRoot,
      PATH: pathDir,
    }
    expect(resolveObscuraExecutable({ executablePath: explicit }, env)).toBe(explicit)
    expect(resolveObscuraExecutable({}, env)).toBe(envBin)
    expect(resolveObscuraExecutable({}, { DSH_PRIMARY_RUNTIME: primaryRoot, PATH: pathDir })).toBe(bundled)
    expect(resolveObscuraExecutable({}, { PATH: pathDir })).toBe(pathBin)
  })

  it('rejects missing executables with OBSCURA_EXECUTABLE_NOT_FOUND', async () => {
    const root = await makeTempDir('obscura-missing-')
    expect(() => resolveObscuraExecutable({ executablePath: join(root, 'missing') }, {})).toThrow(ObscuraBrowserError)
    try {
      resolveObscuraExecutable({}, { PATH: root })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(ObscuraBrowserError)
      expect((error as ObscuraBrowserError).code).toBe('OBSCURA_EXECUTABLE_NOT_FOUND')
    }
  })

  it('builds CLI arguments and env overrides across system, direct, and custom proxy modes', () => {
    const defaults = snapshotObscuraConfig(Provider.Config({}))
    expect(defaults.proxyMode).toBe('system')
    expect(buildObscuraArgs(defaults)).toEqual(['mcp'])
    expect(buildObscuraArgs(defaults, 'http://127.0.0.1:7890')).toEqual(['mcp', '--proxy', 'http://127.0.0.1:7890'])
    expect(buildObscuraEnv(defaults)).toEqual({ OBSCURA_ALLOW_PRIVATE_NETWORK: '' })

    const direct = snapshotObscuraConfig(Provider.Config({ proxyMode: 'direct', proxy: 'http://127.0.0.1:7890' }))
    expect(buildObscuraArgs(direct, 'http://127.0.0.1:7890')).toEqual(['mcp'])
    expect(buildObscuraEnv(direct)).toEqual({
      OBSCURA_ALLOW_PRIVATE_NETWORK: '',
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      ALL_PROXY: '',
      http_proxy: '',
      https_proxy: '',
      all_proxy: '',
      OBSCURA_PROXY: '',
    })

    const custom = snapshotObscuraConfig(Provider.Config({
      proxyMode: 'custom',
      allowPrivateNetwork: true,
      stealth: true,
      proxy: 'socks5://127.0.0.1:7891',
      userAgent: 'WSS-Agent/1.0',
      fontDirs: ['/fonts/a', '/fonts/b'],
    }))
    expect(buildObscuraArgs(custom, 'http://ignored:8080')).toEqual([
      'mcp', '--allow-private-network', '--stealth',
      '--proxy', 'socks5://127.0.0.1:7891',
      '--user-agent', 'WSS-Agent/1.0',
      '--font-dir', '/fonts/a',
      '--font-dir', '/fonts/b',
    ])
    expect(buildObscuraEnv(custom)).toEqual({})
  })
})

describe('system proxy discovery', () => {
  it('validates supported HTTP(S) and SOCKS proxy URLs', () => {
    expect(isValidObscuraProxyUrl('http://127.0.0.1:7890')).toBe(true)
    expect(isValidObscuraProxyUrl('https://proxy.example.com:8443')).toBe(true)
    expect(isValidObscuraProxyUrl('socks5://127.0.0.1:7891')).toBe(true)
    expect(isValidObscuraProxyUrl('socks5h://user:pass@127.0.0.1:7891')).toBe(true)
    expect(isValidObscuraProxyUrl('')).toBe(false)
    expect(isValidObscuraProxyUrl('ftp://127.0.0.1:21')).toBe(false)
    expect(isValidObscuraProxyUrl('http://127.0.0.1:7890 extra')).toBe(false)
  })

  it('parses Windows registry proxy output for unified, per-scheme, and disabled states', () => {
    expect(parseWindowsRegProxy(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
`)).toBe('http://127.0.0.1:7890')

    expect(parseWindowsRegProxy(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:7890;https=127.0.0.1:7892;socks=127.0.0.1:7891
`)).toBe('http://127.0.0.1:7892')

    expect(parseWindowsRegProxy(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    socks=127.0.0.1:1080
`)).toBe('socks5://127.0.0.1:1080')

    expect(parseWindowsRegProxy(`
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    127.0.0.1:7890
`)).toBeUndefined()
  })

  it('parses macOS scutil --proxy output for HTTPS, HTTP, SOCKS, and disabled states', () => {
    expect(parseMacOSScutilProxy(`
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7891
  HTTPSProxy : 127.0.0.1
}
`)).toBe('http://127.0.0.1:7891')

    expect(parseMacOSScutilProxy(`
<dictionary> {
  SOCKSEnable : 1
  SOCKSPort : 1080
  SOCKSProxy : ::1
}
`)).toBe('socks5://[::1]:1080')

    expect(parseMacOSScutilProxy(`
<dictionary> {
  HTTPEnable : 0
  HTTPSEnable : 0
  SOCKSEnable : 0
}
`)).toBeUndefined()
  })

  it('falls back to environment proxy variables when OS proxy is disabled or probing fails', async () => {
    expect(resolveEnvProxy({ HTTPS_PROXY: 'http://127.0.0.1:7890', HTTP_PROXY: 'http://127.0.0.1:8080' }))
      .toBe('http://127.0.0.1:7890')

    const winDetected = await detectSystemProxy({
      platform: 'win32',
      env: { HTTPS_PROXY: 'http://127.0.0.1:9999' },
      runProbe: async () => '    ProxyEnable    REG_DWORD    0x1\n    ProxyServer    REG_SZ    127.0.0.1:7890\n',
    })
    expect(winDetected).toBe('http://127.0.0.1:7890')

    const winFallback = await detectSystemProxy({
      platform: 'win32',
      env: { HTTPS_PROXY: 'http://127.0.0.1:9999' },
      runProbe: async () => { throw new Error('reg unavailable') },
    })
    expect(winFallback).toBe('http://127.0.0.1:9999')

    const macDetected = await detectSystemProxy({
      platform: 'darwin',
      env: {},
      runProbe: async () => '  HTTPEnable : 1\n  HTTPProxy : 127.0.0.1\n  HTTPPort : 7890\n',
    })
    expect(macDetected).toBe('http://127.0.0.1:7890')

    const linuxFallback = await detectSystemProxy({
      platform: 'linux',
      env: { ALL_PROXY: 'socks5://127.0.0.1:1080' },
    })
    expect(linuxFallback).toBe('socks5://127.0.0.1:1080')
  })
})

describe('browser-use-obscura plugin lifecycle', () => {
  it('registers exclusively, isolates Sessions, applies live settings, and cleans up on disposal', async () => {
    const root = await makeTempDir('obscura-plugin-')
    const binary = join(root, process.platform === 'win32' ? 'obscura.exe' : 'obscura')
    const workspaceA = join(root, 'ws-a')
    const workspaceB = join(root, 'ws-b')
    await mkdir(workspaceA, { recursive: true })
    await mkdir(workspaceB, { recursive: true })
    await writeFile(binary, 'fake-obscura')

    const ctx = new Context()
    await ctx.plugin(FsLocal)
    await ctx.plugin(LlmRegistry)
    await ctx.plugin(BrowserUseRegistry)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SessionRegistry)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop)
    await ctx.plugin(WorkingDirectory)
    const fiber = ctx.plugin(Provider, {
      executablePath: binary,
      proxyMode: 'custom',
      proxy: 'http://127.0.0.1:7890',
      stealth: true,
    })
    await fiber.await()

    expect(ctx.browserUse.providerName).toBe('obscura')
    expect(McpClient.name).toBe('mcp-client')

    const handleA = await ctx.agents.create({ sessionId: brandString<SessionId>('session-a'), meta: { cwd: workspaceA } })
    const handleB = await ctx.agents.create({ sessionId: brandString<SessionId>('session-b'), meta: { cwd: workspaceB } })
    expect(mcpCalls).toHaveLength(2)
    expect(mcpCalls[0]!.command).toBe(binary)
    expect(mcpCalls[0]!.args).toEqual(['mcp', '--stealth', '--proxy', 'http://127.0.0.1:7890'])
    expect(mcpCalls[0]!.cwd).toBe(workspaceA)
    expect(mcpCalls[1]!.cwd).toBe(workspaceB)

    // Each Session receives its own scoped tool and prompt instructions.
    const schemasA = ctx.tools.schemas(handleA.agent).map(tool => tool.name)
    expect(schemasA).toContain('mcp__obscura__browser_snapshot')
    expect(ctx.tools.schemas()).toEqual([])
    const promptA = await ctx.systemPrompt.assemble({ agent: handleA.agent, scope: handleA.agent })
    expect(promptA.sections.some(section => section.name === 'mcp:obscura')).toBe(true)
    const promptRoot = await ctx.systemPrompt.assemble()
    expect(promptRoot.sections.some(section => section.name === 'mcp:obscura')).toBe(false)

    // Executing on each owning Session reaches only its own isolated MCP process.
    const resultA = await executeToolFixture(ctx, {
      agent: handleA.agent,
      name: 'mcp__obscura__browser_snapshot',
      arguments: {},
      callId: brandString<ToolCallId>('call-a'),
      signal: AbortSignal.timeout(5000),
    })
    const resultB = await executeToolFixture(ctx, {
      agent: handleB.agent,
      name: 'mcp__obscura__browser_snapshot',
      arguments: {},
      callId: brandString<ToolCallId>('call-b'),
      signal: AbortSignal.timeout(5000),
    })
    expect(resultA.isError).toBe(false)
    expect(resultB.isError).toBe(false)
    expect(JSON.parse((resultA.content[0] as { text: string }).text)).toEqual({ ok: true, cwd: workspaceA })
    expect(JSON.parse((resultB.content[0] as { text: string }).text)).toEqual({ ok: true, cwd: workspaceB })
    const unowned = await executeToolFixture(ctx, {
      name: 'mcp__obscura__browser_snapshot',
      arguments: {},
      callId: brandString<ToolCallId>('call-unowned'),
      signal: AbortSignal.timeout(5000),
    })
    expect(unowned.isError).toBe(true)

    // Disposing one Agent closes only its Obscura process.
    await handleA.dispose()
    expect(mcpCalls[0]!.disposed).toBe(true)
    expect(mcpCalls[1]!.disposed).toBe(false)

    // Disposing the provider closes remaining processes and releases the browserUse slot.
    await fiber.dispose()
    expect(mcpCalls[1]!.disposed).toBe(true)
    expect(ctx.browserUse.providerName).toBeUndefined()
    await ctx.fiber.dispose()
  })

  it('ships valid bundle patch, icon, and bilingual display metadata', async () => {
    const pkgDir = new URL('..', import.meta.url)
    const patch = await readFile(new URL('cordis.patch.yml', pkgDir), 'utf8')
    expect(patch).toContain("'@deepseek-ai/dsh-browser-use'")
    expect(patch).toContain("'@deepseek-ai/dsh-browser-use-obscura'")
    const zh = JSON.parse(await readFile(new URL('locale/zh.json', pkgDir), 'utf8')) as { meta: { title: string; description: string; detail: string } }
    const en = JSON.parse(await readFile(new URL('locale/en.json', pkgDir), 'utf8')) as { meta: { title: string; description: string; detail: string } }
    expect(zh.meta.title).toBe('AI 浏览器')
    expect(en.meta.title).toBe('AI browser')
    expect(await readFile(new URL(zh.meta.detail, pkgDir), 'utf8')).toContain('Obscura')
    expect(await readFile(new URL(en.meta.detail, pkgDir), 'utf8')).toContain('Obscura')
    expect(await readFile(new URL('icon.svg', pkgDir), 'utf8')).toContain('<svg')
  })
})
