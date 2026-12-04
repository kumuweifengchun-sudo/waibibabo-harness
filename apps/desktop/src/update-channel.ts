/** Desktop update channel identifier shared across local settings, coordinator, and IPC. */
import type { DesktopUpdatePreferences } from './settings-file.ts'

/** Update channel identifier (`stable` or `nightly`). */
export type DesktopUpdateChannel = DesktopUpdatePreferences['channel']

/**
 * Read the packaged channel; older manifests fall back to the caller-selected default.
 * @param manifest Parsed application manifest.
 * @param fallback Default channel when the manifest omits `dshDesktopUpdateChannel`.
 * @returns Validated channel. Invalid explicit values reject instead of changing feeds.
 */
export function desktopUpdateChannel(manifest: unknown, fallback: DesktopUpdateChannel = 'nightly'): DesktopUpdateChannel {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('desktop update: invalid application manifest')
  if (!('dshDesktopUpdateChannel' in manifest)) return fallback
  const channel = manifest.dshDesktopUpdateChannel
  if (channel !== 'nightly' && channel !== 'stable') throw new Error('desktop update: invalid packaged channel')
  return channel
}
