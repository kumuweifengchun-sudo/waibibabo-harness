/** Localized copy for the AI browser plugin configuration card. @module */

import type { SettingsFormLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'

/** Locale namespace registered by the AI browser client half. */
export const NS = 'browserUseObscura'

/** Locale keys rendered by the AI browser settings form. */
export type ObscuraSettingsLocaleKey =
  | 'appliesNextSession'
  | 'proxySection'
  | 'proxyModeLabel'
  | 'proxyModeSystem'
  | 'proxyModeDirect'
  | 'proxyModeCustom'
  | 'proxyModeSystemHint'
  | 'proxyModeDirectHint'
  | 'proxyModeCustomHint'
  | 'proxyUrl'
  | 'proxyUrlHint'
  | 'invalidProxyUrl'
  | 'behaviorSection'
  | 'allowPrivateNetwork'
  | 'allowPrivateNetworkHint'
  | 'stealth'
  | 'stealthHint'
  | 'overridden'
  | 'reset'
  | 'readOnly'
  | 'unavailable'
  | 'save'
  | 'saving'
  | 'saveFailed'

/** Simplified Chinese copy. */
export const zh: Record<ObscuraSettingsLocaleKey, string> = {
  appliesNextSession: '配置保存后将在新建或重新打开的对话中生效，不影响当前已在运行中的对话。',
  proxySection: '网络代理',
  proxyModeLabel: '代理模式',
  proxyModeSystem: '跟随系统代理',
  proxyModeDirect: '直连',
  proxyModeCustom: '自定义代理',
  proxyModeSystemHint: '自动读取 Windows / macOS 系统代理设置与代理环境变量，适合已开启 Clash、v2ray 等代理软件的场景。',
  proxyModeDirectHint: '忽略系统代理与代理环境变量，始终直接连接目标网站。',
  proxyModeCustomHint: '指定独立代理地址，支持 http://、https:// 与 socks5:// 协议。',
  proxyUrl: '代理地址',
  proxyUrlHint: '例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891。',
  invalidProxyUrl: '请输入有效的代理地址（支持 http://、https:// 或 socks5://）。',
  behaviorSection: '安全与反检测',
  allowPrivateNetwork: '允许访问本机与内网地址',
  allowPrivateNetworkHint: '默认关闭以防 SSRF；需要让 AI 调试 localhost 或局域网服务时可开启。',
  stealth: '反检测模式（Stealth）',
  stealthHint: '启用指纹伪装并屏蔽常见广告与追踪脚本，减少部分网站的反爬拦截。',
  overridden: '已自定义',
  reset: '恢复默认',
  readOnly: '当前部署为只读配置，无法保存更改。',
  unavailable: 'AI 浏览器配置暂不可用，请确认插件已启用。',
  save: '保存',
  saving: '正在保存…',
  saveFailed: '保存未生效，请检查配置后重试。',
}

/** English copy (sentence case). */
export const en: Record<ObscuraSettingsLocaleKey, string> = {
  appliesNextSession: 'Saved changes apply to newly created or resumed sessions without disrupting active ones.',
  proxySection: 'Network proxy',
  proxyModeLabel: 'Proxy mode',
  proxyModeSystem: 'System proxy',
  proxyModeDirect: 'Direct',
  proxyModeCustom: 'Custom proxy',
  proxyModeSystemHint: 'Automatically reads Windows or macOS system proxy settings and proxy environment variables.',
  proxyModeDirectHint: 'Bypasses system proxy settings and proxy environment variables to connect directly.',
  proxyModeCustomHint: 'Routes browser traffic through an explicit http://, https://, or socks5:// proxy URL.',
  proxyUrl: 'Proxy URL',
  proxyUrlHint: 'For example http://127.0.0.1:7890 or socks5://127.0.0.1:7891.',
  invalidProxyUrl: 'Enter a valid http://, https://, or socks5:// proxy URL.',
  behaviorSection: 'Security and stealth',
  allowPrivateNetwork: 'Allow localhost and private networks',
  allowPrivateNetworkHint: 'Disabled by default for SSRF protection; enable when inspecting local development servers.',
  stealth: 'Stealth mode',
  stealthHint: 'Randomizes browser fingerprints and blocks common ad and tracker domains.',
  overridden: 'Overridden',
  reset: 'Reset to default',
  readOnly: 'This deployment stores settings read-only.',
  unavailable: 'AI browser settings are currently unavailable.',
  save: 'Save',
  saving: 'Saving…',
  saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
}

/**
 * Assemble the shared {@link SettingsFormLabels} from the plugin's bound translator.
 * @param t - bound locale reader.
 * @returns labels passed to `SettingsForm`.
 */
export function formLabels(t: (key: ObscuraSettingsLocaleKey) => string): SettingsFormLabels {
  return {
    unavailable: t('unavailable'),
    readOnly: t('readOnly'),
    saveFailed: t('saveFailed'),
    save: t('save'),
    saving: t('saving'),
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** AI browser plugin settings copy. */
    browserUseObscura: ObscuraSettingsLocaleKey
  }
}
