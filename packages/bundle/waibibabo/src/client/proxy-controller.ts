/** Staged controller for the WSS client HTTP proxy settings card. @module */

import {
  SettingsFormModel,
  settingsTextField,
  type SettingsFormActions,
  type SettingsFormScope,
  type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  DEFAULT_CLIENT_PROXY_HOST,
  DEFAULT_CLIENT_PROXY_PORT,
  formatClientProxyUrl,
  isValidClientProxyHost,
  isValidClientProxyPort,
  type ClientProxySettings,
} from '../proxy.ts'

/** Derived UI state rendered by {@link ClientProxyCard}. */
export interface ClientProxyCardState extends SettingsFormShell {
  /** Effective staged toggle state. */
  proxyEnabled: boolean
  /** Draft proxy IP / hostname text. */
  proxyHost: string
  /** Whether the draft host is invalid while proxy is enabled. */
  hostInvalid: boolean
  /** Draft proxy port text. */
  proxyPort: string
  /** Whether the draft port is invalid while proxy is enabled. */
  portInvalid: boolean
  /** Normalized `http://<host>:<port>` preview when enabled and valid. */
  effectiveUrl: string | undefined
  /** True right after a save succeeds, cleared by the next edit or discard. */
  saved: boolean
}

/** Registration-side observable and typed actions injected into {@link ClientProxyCard}. */
export interface ClientProxyCardInjected extends Pick<SettingsFormActions, 'discard'> {
  hooks: { clientProxy: SnapshotStore<ClientProxyCardState> }
  /** Toggle client proxy enabled state. */
  setEnabled: (enabled: boolean) => void
  /** Edit draft proxy IP or hostname. */
  editHost: (host: string) => void
  /** Edit draft proxy port string. */
  editPort: (port: string) => void
  /** Persist staged changes to the Host profile patch. */
  save: () => void
}

function parsePort(text: string): number | undefined {
  const trimmed = text.trim()
  if (!/^\d+$/u.test(trimmed)) return undefined
  const value = Number(trimmed)
  return isValidClientProxyPort(value) ? value : undefined
}

/** Stages WSS client proxy edits over the Host settings mirror. */
export class ClientProxyController {
  private readonly form: SettingsFormModel<ClientProxySettings>
  private readonly state: SnapshotStore<ClientProxyCardState>
  private readonly actions: SettingsFormActions
  private saved = false

  /** @param scope - Host-backed configuration form for `waibibabo-brand`. */
  constructor(scope: SettingsFormScope<ClientProxySettings>) {
    this.form = new SettingsFormModel(scope, [
      {
        field: 'proxyEnabled',
        format: (value: unknown): string => value === true ? 'true' : 'false',
        parse: (text: string) => text === 'true'
          ? { kind: 'set' as const, value: true }
          : text === 'false'
            ? { kind: 'set' as const, value: false }
            : undefined,
      },
      {
        ...settingsTextField('proxyHost'),
        format: (value: unknown): string => typeof value === 'string' && value.trim().length > 0
          ? value
          : DEFAULT_CLIENT_PROXY_HOST,
        parse: (text: string) => {
          const trimmed = text.trim()
          return isValidClientProxyHost(trimmed) ? { kind: 'set' as const, value: trimmed } : undefined
        },
      },
      {
        field: 'proxyPort',
        format: (value: unknown): string => typeof value === 'number' && isValidClientProxyPort(value)
          ? String(value)
          : String(DEFAULT_CLIENT_PROXY_PORT),
        parse: (text: string) => {
          const port = parsePort(text)
          return port === undefined ? undefined : { kind: 'set' as const, value: port }
        },
      },
    ])
    this.actions = this.form.actions()
    this.state = this.form.bind(() => this.snapshot())
  }

  private snapshot(): ClientProxyCardState {
    const shell = this.form.shell()
    const proxyEnabled = this.form.field('proxyEnabled').text === 'true'
    const proxyHost = this.form.field('proxyHost').text
    const proxyPort = this.form.field('proxyPort').text
    const parsedPort = parsePort(proxyPort)
    const hostInvalid = proxyEnabled && !isValidClientProxyHost(proxyHost)
    const portInvalid = proxyEnabled && parsedPort === undefined
    const effectiveUrl = proxyEnabled && parsedPort !== undefined
      ? formatClientProxyUrl(proxyHost, parsedPort)
      : undefined
    return {
      ...shell,
      invalid: shell.invalid || hostInvalid || portInvalid,
      proxyEnabled,
      proxyHost,
      hostInvalid,
      proxyPort,
      portInvalid,
      effectiveUrl,
      saved: this.saved && !shell.dirty && !shell.failed && !shell.saving,
    }
  }

  /**
   * Build the registration face consumed by {@link ClientProxyCard}.
   * @returns reactive snapshot hook and typed edit/save actions.
   */
  inject(): ClientProxyCardInjected {
    return {
      hooks: { clientProxy: this.state },
      setEnabled: (enabled) => {
        this.saved = false
        this.actions.edit('proxyEnabled', enabled ? 'true' : 'false')
        if (enabled) {
          if (this.form.field('proxyHost').text.trim().length === 0) {
            this.actions.edit('proxyHost', DEFAULT_CLIENT_PROXY_HOST)
          }
          if (this.form.field('proxyPort').text.trim().length === 0) {
            this.actions.edit('proxyPort', String(DEFAULT_CLIENT_PROXY_PORT))
          }
        }
      },
      editHost: (host) => {
        this.saved = false
        this.actions.edit('proxyHost', host)
      },
      editPort: (port) => {
        this.saved = false
        this.actions.edit('proxyPort', port)
      },
      save: () => {
        if (this.state.getSnapshot().invalid) return
        this.saved = false
        void this.form.save().then(() => {
          const shell = this.form.shell()
          if (!shell.dirty && !shell.failed) {
            this.saved = true
            this.state.set(this.snapshot())
          }
        })
      },
      discard: () => {
        this.saved = false
        this.actions.discard()
      },
    }
  }

  /** Release the Host settings mirror subscription. */
  dispose(): void {
    this.form.dispose()
  }
}
