/** Workspace directory helpers shared by terminal launch entry points. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/types'

/**
 * Extract the final segment of a host directory path, or the root spelling itself.
 * @param path - canonical directory path.
 * @returns display folder name.
 */
export function directoryBasename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

/**
 * Resolve a Session's authorized workspace directories, primary first.
 * @param workspaces - current Workspace list projection.
 * @param sessionId - target Session.
 * @returns ordered directories, or an empty list for an ungrouped Session.
 */
export function workspaceDirectoriesFor(
  workspaces: readonly Pick<WorkspaceView, 'path' | 'directories' | 'sessionIds'>[],
  sessionId: SessionId,
): readonly string[] {
  const workspace = workspaces.find(item => item.sessionIds.includes(sessionId))
  if (workspace === undefined) return []
  return workspace.directories ?? [workspace.path]
}

/**
 * Format a directory row label, adding the full path when multiple folders share a basename.
 * @param path - candidate directory path.
 * @param directories - every directory in the Workspace.
 * @returns display basename and optional disambiguating path detail.
 */
export function directoryOptionLabel(path: string, directories: readonly string[]): {
  readonly name: string
  readonly detail: string | undefined
} {
  const name = directoryBasename(path)
  const duplicate = directories.filter(item => directoryBasename(item) === name).length > 1
  return { name, detail: duplicate ? path : undefined }
}
