/** Sidebar and Settings navigation icon for GitHub views. */
import { IconBranchOutlineMedium, IconBranchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

/**
 * Render the GitHub sidebar panel icon at the sidebar-requested size.
 * @param props - sidebar runtime props carrying icon edge size.
 * @returns decorative branch icon.
 */
export function GitHubSidebarIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconBranchOutlineRegular size={size} />
}

/**
 * Render the GitHub Settings navigation icon.
 * @returns medium-weight branch icon.
 */
export function GitHubSettingsIcon() {
  return <IconBranchOutlineMedium size={16} />
}
