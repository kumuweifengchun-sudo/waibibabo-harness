/** Localized copy for the WSS client proxy card. @module */

/** Dictionary namespace for WSS client proxy settings. */
export const PROXY_LOCALE_NS = 'waibibabo.proxy'

/** Keys rendered by the WSS client proxy settings card. */
export type ClientProxyLocaleKey =
  | 'title'
  | 'description'
  | 'hostLabel'
  | 'hostPlaceholder'
  | 'portLabel'
  | 'portPlaceholder'
  | 'effectiveUrl'
  | 'invalidHost'
  | 'invalidPort'
  | 'save'
  | 'saving'
  | 'saved'
  | 'saveFailed'
  | 'readOnly'

/** Simplified Chinese copy (WSS fixed UI language). */
export const proxyZh: Record<ClientProxyLocaleKey, string> = {
  title: '网络代理',
  description: '无法直连平台时可开启 HTTP 代理，用于平台账号登录、模型接口及客户端出站请求（默认 127.0.0.1:7897）。',
  hostLabel: '代理 IP / 主机',
  hostPlaceholder: '127.0.0.1',
  portLabel: '端口',
  portPlaceholder: '7897',
  effectiveUrl: '生效地址：{url}',
  invalidHost: '请输入有效的 IP 地址或主机名（不含 http:// 或端口）。',
  invalidPort: '请输入 1 到 65535 之间的整数端口。',
  save: '保存并生效',
  saving: '正在保存…',
  saved: '代理配置已生效',
  saveFailed: '保存失败，请检查配置或重试。',
  readOnly: '当前配置为只读，无法修改代理设置。',
}

/** English fallback copy (sentence case). */
export const proxyEn: Record<ClientProxyLocaleKey, string> = {
  title: 'Network proxy',
  description: 'Route platform login, model requests, and outbound client traffic through an HTTP proxy (defaults to 127.0.0.1:7897).',
  hostLabel: 'Proxy IP / host',
  hostPlaceholder: '127.0.0.1',
  portLabel: 'Port',
  portPlaceholder: '7897',
  effectiveUrl: 'Active proxy: {url}',
  invalidHost: 'Enter a valid IP address or hostname without a scheme or port.',
  invalidPort: 'Enter an integer port from 1 to 65535.',
  save: 'Save and apply',
  saving: 'Saving…',
  saved: 'Proxy settings applied',
  saveFailed: 'Failed to save proxy settings; please check the values and retry.',
  readOnly: 'Settings are read-only in this deployment.',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** WSS client proxy card labels. */
    'waibibabo.proxy': ClientProxyLocaleKey
  }
}
