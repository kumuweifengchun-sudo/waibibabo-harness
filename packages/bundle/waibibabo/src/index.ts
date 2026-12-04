/** Product-wide validation guidance and live HTTP proxy routing for WSS. @module */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { installProxyFromEnvironment } from '@deepseek-ai/dsh-http-proxy'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-system-prompt'
import Schema from '@deepseek-ai/schemastery'
import {
  DEFAULT_CLIENT_PROXY_HOST,
  DEFAULT_CLIENT_PROXY_PORT,
  formatClientProxyUrl,
  type ClientProxySettings,
} from './proxy.ts'

export {
  DEFAULT_CLIENT_PROXY_HOST,
  DEFAULT_CLIENT_PROXY_PORT,
  WAIBIBABO_SETTINGS_NAMESPACE,
  formatClientProxyUrl,
  isValidClientProxyHost,
  isValidClientProxyPort,
  type ClientProxySettings,
} from './proxy.ts'

/** Host plugin name. */
export const name = 'waibibabo'

/** Prompt registry used by every agent in the desktop composition. */
export const inject = ['systemPrompt']

/** Input accepted before Schemastery defaults are applied. */
export interface ConfigInput {
  proxyEnabled?: boolean
  proxyHost?: string
  proxyPort?: number
}

/** Loader-resolved configuration with live volatile proxy controls. */
export interface PluginConfig {
  /** Route desktop requests through the configured proxy. */
  proxyEnabled: Volatile<boolean>
  /** Proxy server hostname or IP address. */
  proxyHost: Volatile<string>
  /** Proxy server TCP port. */
  proxyPort: Volatile<number>
}

/** Configuration accepted by the WSS product plugin. */
export type Config = PluginConfig

/** Validated configuration schema with live-editable proxy defaults (`127.0.0.1:7897`). */
export const Config: Schema<ConfigInput, PluginConfig> = Schema.object({
  proxyEnabled: Schema.boolean().default(false).volatile(),
  proxyHost: Schema.string().default(DEFAULT_CLIENT_PROXY_HOST).volatile(),
  proxyPort: Schema.number().step(1).min(1).max(65535).default(DEFAULT_CLIENT_PROXY_PORT).volatile(),
})

const VALIDATION_POLICY = `WSS 默认验证策略：
- 按本次修改的影响范围和风险选择最小有效验证，不因仓库规模或通用检查清单自动扩大任务。
- 纯文案、错别字、注释等极低风险修改，若不改变逻辑、接口、插值变量或数据格式，可只核对差异，跳过自动化测试并简要说明。
- 局部功能修改只运行直接相关的测试文件或用例；共享组件或跨模块修改只扩展到明确受影响的消费者。安全、权限、支付、持久化、迁移、并发和进程生命周期修改至少做相关回归验证，不能仅因改动行数少而跳过。
- 不因修改 TypeScript、UI 或 README 就自动执行全仓测试、完整构建、全仓类型检查、全量 lint、浏览器测试集或文档检查。用户明确要求，或没有更窄的有效验证方式且用户同意后，才执行大范围检查。项目规范或技能要求大范围检查时，先说明并征求用户同意，不擅自执行，也不声称已满足未执行的要求。
- 不为小任务自动安装测试依赖、下载浏览器或启动额外服务；环境不足时说明验证缺口。只读问答不运行测试或构建。
- 不重复执行仍有效的已通过检查；无关失败只报告，不擅自修复或扩大排查。用户要求停止检查时，停止自己启动的验证任务。
- 不为局部小改动额外生成报告、笔记、截图或录屏；只在用户要求或已有文档会误导时更新相关说明。交付简述修改、实际检查和未验证项，不输出冗长日志，不把未运行说成通过。
以上是默认成本控制策略，不放宽安全与权限要求，也不取消用户明确要求的验收、发布或 CI 检查。`

/**
 * Snapshot the current live client proxy settings.
 * @param config - Loader-resolved plugin configuration.
 * @returns plain proxy settings object.
 */
export function snapshotClientProxySettings(config?: PluginConfig): ClientProxySettings {
  if (config === undefined) {
    return { proxyEnabled: false, proxyHost: DEFAULT_CLIENT_PROXY_HOST, proxyPort: DEFAULT_CLIENT_PROXY_PORT }
  }
  return {
    proxyEnabled: config.proxyEnabled.get(),
    proxyHost: config.proxyHost.get(),
    proxyPort: config.proxyPort.get(),
  }
}

/**
 * Publish validation consent rules and manage the live process-wide HTTP proxy override.
 * @param ctx - product context providing the shared prompt registry.
 * @param config - optional validated proxy configuration; defaults keep proxy disabled.
 */
export async function apply(ctx: Context, config?: PluginConfig): Promise<void> {
  ctx.systemPrompt.context({
    name: 'waibibabo:validation-policy',
    order: ctx.systemPrompt.getContextOrder('APPROVAL_POLICY'),
    text: VALIDATION_POLICY,
    interpolate: false,
    required: true,
  })
  // Dedicated UI lives in General Settings and the sign-in/account view; hide auto-generated plugin forms.
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  let activeProxyUrl: string | undefined
  let disposeActiveProxy: (() => Promise<void>) | undefined
  let tail: Promise<void> = Promise.resolve()
  let disposed = false

  const applyProxyNow = async (): Promise<void> => {
    const current = snapshotClientProxySettings(config)
    const desiredUrl = current.proxyEnabled
      ? formatClientProxyUrl(current.proxyHost, current.proxyPort)
      : undefined
    if (current.proxyEnabled && desiredUrl === undefined) {
      ctx.logger.warn('waibibabo: ignoring invalid client proxy host/port configuration')
    }
    if (desiredUrl === activeProxyUrl) return
    if (disposeActiveProxy !== undefined) {
      const previous = disposeActiveProxy
      disposeActiveProxy = undefined
      activeProxyUrl = undefined
      await previous()
    }
    if (disposed || desiredUrl === undefined) return
    const envValues: Record<string, string | undefined> = {
      HTTP_PROXY: desiredUrl,
      HTTPS_PROXY: desiredUrl,
      NO_PROXY: process.env.NO_PROXY ?? process.env.no_proxy,
    }
    const nextDispose = await installProxyFromEnvironment(
      {
        get(key: string) {
          const value = envValues[key]
          return value === undefined ? undefined : { value }
        },
      },
      (message) => { ctx.logger.warn(`waibibabo: ${message}`) },
    )
    if (disposed) {
      await nextDispose()
      return
    }
    disposeActiveProxy = nextDispose
    activeProxyUrl = desiredUrl
  }

  const enqueueReconcile = (): Promise<void> => {
    const next = tail.then(async () => {
      if (disposed) return
      await applyProxyNow()
    })
    tail = next.catch((error: unknown) => {
      ctx.logger.warn(`waibibabo: failed to apply client proxy setting: ${String(error)}`)
    })
    return next
  }

  ctx.effect(() => async () => {
    disposed = true
    await tail
    if (disposeActiveProxy !== undefined) {
      const previous = disposeActiveProxy
      disposeActiveProxy = undefined
      activeProxyUrl = undefined
      await previous()
    }
  }, 'waibibabo: client proxy lifecycle')

  ctx.on('loader/volatile-update', () => {
    void enqueueReconcile()
  })

  // Apply persisted startup proxy before apply() settles so initial platform requests use it immediately.
  if (config !== undefined && config.proxyEnabled.get()) {
    await enqueueReconcile()
  }
}
