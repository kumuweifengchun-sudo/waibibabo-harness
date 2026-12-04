/** Built-in lightweight AI browser provider backed by Obscura MCP (`obscura mcp`). @module */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import Schema from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrowserUseProviderName } from '@deepseek-ai/dsh-browser-use/types'
import * as McpClient from '@deepseek-ai/dsh-mcp-client'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import { ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-browser-use'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-working-directory'
import { ObscuraBrowserError } from './error.ts'
import {
  buildObscuraArgs,
  buildObscuraEnv,
  resolveObscuraExecutable,
  type ObscuraRuntimeConfig,
} from './resolve.ts'
import { ObscuraSessionManager } from './session-resources.ts'
import {
  OBSCURA_PROXY_MODES,
  OBSCURA_SETTINGS_NAMESPACE,
  type ObscuraProxyMode,
} from './settings.ts'
import { detectSystemProxy } from './system-proxy.ts'

export { OBSCURA_BROWSER_ERROR_CODES, ObscuraBrowserError, type ObscuraBrowserErrorCode } from './error.ts'
export {
  buildObscuraArgs,
  buildObscuraEnv,
  resolveObscuraExecutable,
  selectEffectiveProxy,
  type ObscuraRuntimeConfig,
} from './resolve.ts'
export {
  OBSCURA_BUNDLE_PACKAGE,
  OBSCURA_PROXY_MODES,
  OBSCURA_SETTINGS_NAMESPACE,
  isObscuraProxyMode,
  isValidObscuraProxyUrl,
  type ObscuraLiveSettings,
  type ObscuraProxyMode,
} from './settings.ts'
export {
  detectSystemProxy,
  parseMacOSScutilProxy,
  parseWindowsRegProxy,
  resolveEnvProxy,
  type ProxyProbeRunner,
} from './system-proxy.ts'

const SERVER_NAME = 'obscura'
const TOOL_PREFIX = `mcp__${SERVER_NAME}__`
const RESOURCE_TOOLS = new Set(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'])

/** Cordis plugin identity for the Obscura AI browser provider. */
export const name = OBSCURA_SETTINGS_NAMESPACE

/** Required services for exclusive browser registration and per-Session MCP lifecycle. */
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory']

/** Input accepted before Schemastery defaults are applied. */
export interface ConfigInput {
  executablePath?: string
  proxyMode?: ObscuraProxyMode
  proxy?: string
  allowPrivateNetwork?: boolean
  stealth?: boolean
  userAgent?: string
  fontDirs?: string[]
  toolCallTimeoutMs?: number
}

/** Loader-resolved plugin configuration whose live fields support in-place settings edits. */
export interface PluginConfig extends Pick<ObscuraRuntimeConfig, 'executablePath' | 'userAgent' | 'fontDirs' | 'toolCallTimeoutMs'> {
  /** Select the inherited, explicit, or disabled browser proxy. */
  proxyMode: Volatile<ObscuraProxyMode>
  /** Explicit browser proxy URL when the proxy mode selects it. */
  proxy: Volatile<string>
  /** Permit browser access to private network addresses. */
  allowPrivateNetwork: Volatile<boolean>
  /** Enable Obscura browser fingerprint masking. */
  stealth: Volatile<boolean>
}

/** Configuration accepted by the Obscura AI browser provider. */
export type Config = PluginConfig

/** Runtime schema validating Obscura launch options and live-editable settings. */
export const Config: Schema<ConfigInput, PluginConfig> = Schema.object({
  executablePath: Schema.string().pattern(/\S/u),
  proxyMode: Schema.union(OBSCURA_PROXY_MODES).default('system').volatile(),
  proxy: Schema.string().pattern(/^(?:|\S+)$/u).default('').volatile(),
  allowPrivateNetwork: Schema.boolean().default(false).volatile(),
  stealth: Schema.boolean().default(false).volatile(),
  userAgent: Schema.string().pattern(/\S/u),
  fontDirs: Schema.array(Schema.string().pattern(/\S/u)),
  toolCallTimeoutMs: Schema.number().min(1),
})

/**
 * Snapshot the current values of volatile and static fields for launching one Session's `obscura mcp` process.
 * @param config - Loader-resolved plugin configuration.
 * @returns plain runtime configuration snapshot.
 */
export function snapshotObscuraConfig(config: PluginConfig): ObscuraRuntimeConfig {
  return {
    ...(config.executablePath === undefined ? {} : { executablePath: config.executablePath }),
    proxyMode: config.proxyMode.get(),
    proxy: config.proxy.get(),
    allowPrivateNetwork: config.allowPrivateNetwork.get(),
    stealth: config.stealth.get(),
    ...(config.userAgent === undefined ? {} : { userAgent: config.userAgent }),
    ...(config.fontDirs === undefined ? {} : { fontDirs: config.fontDirs }),
    ...(config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs }),
  }
}

/**
 * Mount the built-in Obscura MCP browser provider with one isolated `obscura mcp` process per live Session.
 * Live settings (`proxyMode`, `proxy`, `allowPrivateNetwork`, `stealth`) are sampled when each Session starts.
 * Fails loudly at load time when no Obscura executable can be located.
 * @param ctx - Cordis plugin context supplying browser registration, Agents, tools, prompts, and working directories.
 * @param config - validated plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  const workingDirectory = ctx.get('workingDirectory')
  if (workingDirectory === undefined) throw new Error('obscura: browser MCP requires a working-directory provider')

  const command = resolveObscuraExecutable(config)
  // Our browser half renders the curated settings card in `plugins.bundle.config`; suppress duplicate auto-generated forms.
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  let manager!: ObscuraSessionManager<Scope>
  const readyAgents = new Set<Agent>()

  ctx.effect(function* () {
    yield ctx.browserUse.register(brandString<BrowserUseProviderName>(SERVER_NAME))
    manager = new ObscuraSessionManager<Scope>(ctx, async (agent, signal) => {
      const scope = createScope(ctx, agent)
      let cancellation: Promise<void> | undefined
      const cancel = (): void => { cancellation = scope.dispose() }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        signal.throwIfAborted()
        const live = snapshotObscuraConfig(config)
        const systemProxy = live.proxyMode === 'system' ? await detectSystemProxy() : undefined
        signal.throwIfAborted()
        const args = buildObscuraArgs(live, systemProxy)
        const env = buildObscuraEnv(live)
        scope.ctx.on('tools/execute', async (exec, next) => {
          if (!exec.name.startsWith(TOOL_PREFIX)) return next()
          if (exec.agent !== agent) {
            if (ctx.tools.get(exec.name, exec.agent) !== ctx.tools.get(exec.name, agent)) return next()
            throw new ObscuraBrowserError('obscura: browser tool belongs to another Session', 'OBSCURA_FOREIGN_SESSION')
          }
          return next()
        })
        await scope.ctx.plugin(McpClient, McpClient.Config({
          transport: 'stdio',
          serverName: SERVER_NAME,
          command,
          args,
          env,
          cwd: await workingDirectory.ensure(agent, signal),
          ...(live.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: live.toolCallTimeoutMs }),
          failOnStartupError: true,
          reconnect: { enabled: false },
        }))
        signal.throwIfAborted()
        return {
          value: scope,
          close() {
            readyAgents.delete(agent)
            return scope.dispose()
          },
        }
      } catch (error) {
        await (cancellation ?? scope.dispose())
        throw error
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    })
    yield async () => {
      await manager.dispose()
      readyAgents.clear()
    }
  }, 'obscura.sessions')

  ctx.on('agent/created', async ({ agent, signal }) => {
    agent.ctx.effect(() => () => {
      readyAgents.delete(agent)
    }, 'obscura.activation')
    await manager.get(agent, signal)
    readyAgents.add(agent)
  }, { prepend: true })

  ctx.on('tools/execute', async (exec, next) => {
    const ownResource = RESOURCE_TOOLS.has(exec.name)
      && typeof exec.arguments === 'object' && exec.arguments !== null
      && (exec.arguments as { server?: unknown }).server === SERVER_NAME
    if (!exec.name.startsWith(TOOL_PREFIX) && !ownResource) return next()
    const agent = exec.agent
    if (agent === undefined) throw new ToolContextUnavailableError('obscura: browser tools require a calling Agent')
    if (!readyAgents.has(agent)) {
      throw new ObscuraBrowserError('obscura: browser tool belongs to another Session', 'OBSCURA_FOREIGN_SESSION')
    }
    return manager.run(agent, exec.signal, async (_scope, combined) => {
      const original = exec.signal
      exec.signal = combined
      try {
        return await next()
      } finally {
        exec.signal = original
      }
    })
  })

  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const assembly = await next()
    if (agent === undefined || readyAgents.has(agent)) return assembly
    return { ...assembly, sections: assembly.sections.filter(section => section.name !== `mcp:${SERVER_NAME}`) }
  })
}
