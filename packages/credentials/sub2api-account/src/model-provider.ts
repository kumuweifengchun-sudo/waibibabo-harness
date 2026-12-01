/** Model provider identities for the desktop platform account. */
import type { AccountView, Sub2apiGroupId } from './types.ts'

const prefix = 'sub2api-u'

/** Build the deterministic LLM provider route for one account and platform group.
 * @param userId - authenticated platform user ID.
 * @param groupId - platform group ID.
 * @returns the group-isolated provider identifier.
 */
export function groupModelProvider(userId: string, groupId: string): string {
  return `${prefix}${userId}-g${groupId}`
}

/** Extract the group ID from a provider route only if it belongs to the specified user.
 * @param userId - authenticated platform user ID.
 * @param provider - provider ID from a model request or catalog.
 * @returns the validated group ID when owned by this user, otherwise undefined.
 */
export function parseAccountGroupProvider(userId: string, provider: string): Sub2apiGroupId | undefined {
  const expected = `${prefix}${userId}-g`
  if (!provider.startsWith(expected)) return undefined
  const groupId = provider.slice(expected.length)
  return /^[1-9]\d*$/u.test(groupId) ? groupId as Sub2apiGroupId : undefined
}

/**
 * @param view - account and group selected in settings.
 * @returns the registered route for that account and group, if selected.
 */
export function accountModelProvider(view: Pick<AccountView, 'profile' | 'selectedGroup'>): string | undefined {
  if (view.profile === null || view.selectedGroup === null) return undefined
  return groupModelProvider(view.profile.id, view.selectedGroup)
}

/** Build a value-comparable filter key representing all visible groups of the signed-in account.
 * @param view - current account profile and optional hidden groups.
 * @returns a primitive snapshot string, or undefined while signed in without a loaded profile.
 */
export function accountProviderFilterSnapshot(view: Pick<AccountView, 'profile' | 'hiddenGroups'>): string | undefined {
  if (view.profile === null) return undefined
  return `${view.profile.id}:${(view.hiddenGroups ?? []).join(',')}`
}

/**
 * @param active - platform filter key (`<userId>:<hiddenCsv>` or single provider), undefined without profile, or false before login.
 * @param provider - provider ID from the model catalog.
 * @returns whether this provider may appear in the desktop model pickers.
 */
export function selectableProvider(active: string | undefined | false, provider: string): boolean {
  if (active === false || provider === 'deepseek-official' || provider === 'deepseek-account' || provider === 'deepseek') return false
  if (!provider.startsWith(prefix)) return true
  if (active === undefined) return false
  if (active.startsWith(prefix)) return provider === active
  const separator = active.indexOf(':')
  const userId = separator < 0 ? active : active.slice(0, separator)
  const hiddenCsv = separator < 0 ? '' : active.slice(separator + 1)
  const groupId = parseAccountGroupProvider(userId, provider)
  if (groupId === undefined) return false
  return hiddenCsv === '' || !hiddenCsv.split(',').includes(groupId)
}
