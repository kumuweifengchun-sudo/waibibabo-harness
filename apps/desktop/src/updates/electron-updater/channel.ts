/** Channel policy applied after electron-updater's channel setter. */

/** Minimal channel configuration surface shared by electron-updater and unsigned macOS adapters. */
export interface ChannelConfigurableUpdater {
  channel: string | null
  allowDowngrade: boolean
  allowPrerelease: boolean
}

/**
 * Select the operator-managed feed, accepting prereleases while preventing downgrades.
 * @param updater - Updater whose prior operations have settled.
 * @param channel - Selected distribution channel.
 */
export function selectUpdateChannel(updater: ChannelConfigurableUpdater, channel: 'nightly' | 'stable'): void {
  updater.channel = channel
  // The library channel setter enables downgrades.
  updater.allowDowngrade = false
  updater.allowPrerelease = true
}
