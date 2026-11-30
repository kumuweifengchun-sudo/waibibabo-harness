/** Preserve group settings when an authorized catalog replaces reasoning tiers with public model IDs. */
import { antigravityBase, type PlatformModelCatalog } from './model-capabilities.ts'

/** Move retired tier settings to their authorized base without replacing an existing base setting.
 * @param groups - Stored overrides, or undefined when none have been saved.
 * @param group - Group whose current catalog authorizes the migration.
 * @param catalog - Current conversation models; models still listed retain their settings.
 * @param preferred - Previously selected model, or undefined when another provider is selected.
 * @returns the original record if unchanged; otherwise migrated overrides. The selected tier wins
 * over other retired tiers, which are considered in model-ID order.
 */
export function migrateModelOverrides<T>(groups: Record<string, Record<string, T>> | undefined, group: string,
  catalog: PlatformModelCatalog, preferred: string | undefined): Record<string, Record<string, T>> | undefined {
  const previous = groups?.[group]
  if (previous === undefined) return groups
  const ids = new Set(catalog.map(model => model.id))
  const retired = Object.entries(previous).sort(([left], [right]) => left.localeCompare(right, 'en')).flatMap(([id, value]) => {
    const base = ids.has(id) ? undefined : antigravityBase(id, catalog)
    return base === undefined ? [] : [{ id, base, value }]
  })
  if (!retired.length) return groups
  const selected = retired.find(entry => entry.id === preferred)
  const ordered = selected === undefined ? retired : [selected, ...retired.filter(entry => entry !== selected)]
  const next = new Map(Object.entries(previous))
  for (const { id, base, value } of ordered) {
    if (!next.has(base)) next.set(base, value)
    next.delete(id)
  }
  return { ...groups, [group]: Object.fromEntries(next) }
}
