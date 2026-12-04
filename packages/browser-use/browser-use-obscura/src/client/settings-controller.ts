/** Staged settings controller for the AI browser plugin detail page. @module */

import {
  SettingsFormModel,
  settingsTextField,
  type SettingsFieldState,
  type SettingsFormActions,
  type SettingsFormScope,
  type SettingsFormShell,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  isObscuraProxyMode,
  isValidObscuraProxyUrl,
  type ObscuraLiveSettings,
  type ObscuraProxyMode,
} from '../settings.ts'

/** Derived UI state rendered by {@link ObscuraSettings}. */
export interface ObscuraSettingsState extends SettingsFormShell {
  /** Active proxy routing mode (`'system' | 'direct' | 'custom'`). */
  proxyMode: ObscuraProxyMode
  /** Staged proxy URL field state, including custom-mode required validation. */
  proxy: SettingsFieldState
  /** Effective staged value for `allowPrivateNetwork`. */
  allowPrivateNetwork: boolean
  /** Effective staged value for `stealth`. */
  stealth: boolean
}

/** Registration-side observable and actions injected into `ObscuraSettings`. */
export interface ObscuraSettingsInjected extends Pick<SettingsFormActions, 'save' | 'discard'> {
  hooks: { obscuraSettings: SnapshotStore<ObscuraSettingsState> }
  /** Stage a new proxy routing mode. */
  setProxyMode: (mode: ObscuraProxyMode) => void
  /** Stage custom proxy URL draft text. */
  editProxy: (text: string) => void
  /** Reset the custom proxy URL to the inherited default. */
  resetProxy: () => void
  /** Toggle private-network / loopback access. */
  setAllowPrivateNetwork: (enabled: boolean) => void
  /** Toggle Obscura stealth mode. */
  setStealth: (enabled: boolean) => void
}

function booleanField(field: 'allowPrivateNetwork' | 'stealth') {
  return {
    field,
    format: (value: unknown): string => value === true ? 'true' : 'false',
    parse: (text: string) => text === 'true'
      ? { kind: 'set' as const, value: true }
      : text === 'false'
        ? { kind: 'set' as const, value: false }
        : undefined,
  }
}

/** Stages AI browser proxy and safety edits over the shared Host settings mirror. */
export class ObscuraSettingsController {
  private readonly form: SettingsFormModel<ObscuraLiveSettings>
  private readonly state: SnapshotStore<ObscuraSettingsState>
  private readonly actions: SettingsFormActions

  /** @param scope - Host-backed configuration form for `browser-use-obscura`. */
  constructor(scope: SettingsFormScope<ObscuraLiveSettings>) {
    this.form = new SettingsFormModel(scope, [
      {
        ...settingsTextField('proxyMode'),
        format: (value: unknown): string => isObscuraProxyMode(value) ? value : 'system',
        parse: (text: string) => isObscuraProxyMode(text) ? { kind: 'set', value: text } : undefined,
      },
      {
        ...settingsTextField('proxy'),
        parse: (text: string) => {
          const trimmed = text.trim()
          if (trimmed === '') return { kind: 'clear' }
          return isValidObscuraProxyUrl(trimmed) ? { kind: 'set', value: trimmed } : undefined
        },
      },
      booleanField('allowPrivateNetwork'),
      booleanField('stealth'),
    ])
    this.actions = this.form.actions()
    this.state = this.form.bind(() => {
      const shell = this.form.shell()
      const modeText = this.form.field('proxyMode').text
      const proxyMode: ObscuraProxyMode = isObscuraProxyMode(modeText) ? modeText : 'system'
      const rawProxy = this.form.field('proxy')
      const customProxyInvalid = proxyMode === 'custom' && !isValidObscuraProxyUrl(rawProxy.text)
      const invalid = shell.invalid || customProxyInvalid
      return {
        ...shell,
        invalid,
        proxyMode,
        proxy: {
          ...rawProxy,
          invalid: rawProxy.invalid || customProxyInvalid,
        },
        allowPrivateNetwork: this.form.field('allowPrivateNetwork').text === 'true',
        stealth: this.form.field('stealth').text === 'true',
      }
    })
  }

  /**
   * Build the registration face consumed by `ObscuraSettings`.
   * @returns reactive snapshot hook and typed edit/save actions.
   */
  inject(): ObscuraSettingsInjected {
    return {
      hooks: { obscuraSettings: this.state },
      setProxyMode: (mode) => { this.actions.edit('proxyMode', mode) },
      editProxy: (text) => { this.actions.edit('proxy', text) },
      resetProxy: () => { this.actions.resetField('proxy') },
      setAllowPrivateNetwork: (enabled) => { this.actions.edit('allowPrivateNetwork', enabled ? 'true' : 'false') },
      setStealth: (enabled) => { this.actions.edit('stealth', enabled ? 'true' : 'false') },
      save: () => {
        if (this.state.getSnapshot().invalid) return
        this.actions.save()
      },
      discard: () => { this.actions.discard() },
    }
  }

  /** Unsubscribe from the Host settings mirror. */
  dispose(): void {
    this.form.dispose()
  }
}
