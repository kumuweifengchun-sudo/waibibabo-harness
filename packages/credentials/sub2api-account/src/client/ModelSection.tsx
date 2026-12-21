/** Platform groups, model protocols, capacities, Responses transports and inference routes in Models settings. */
import { useEffect, useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, Input, Pill, Switch, formatCompactNumber,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type { AccountView, ModelLimitSource, ModelLimits, ModelProtocol, ModelProtocolChoice } from '../types.ts'
import type { GatewayEndpoint, GatewayId, GatewayView } from '../platform-types.ts'
import type { AccountKey } from './locales.ts'
import { failureKeys } from './errors.ts'
import { PlatformHelp, PlatformLogin, PlatformNotice, PlatformPanel, type PlatformProps } from './PlatformCommon.tsx'
import css from './Platform.module.css'

const labels: Record<ModelProtocol, AccountKey> = {
  'openai-completions': 'protocolChat',
  'openai-responses': 'protocolResponses',
  'anthropic-messages': 'protocolMessages',
  'google-generative-ai': 'protocolGemini',
}
const limitSourceKeys: Record<ModelLimitSource, AccountKey> = {
  auto: 'limitSourceAuto', global: 'limitSourceGlobal', group: 'limitSourceGroup', model: 'limitSourceModel',
}
const platformTags: Readonly<Record<string, AccountKey>> = {
  openai: 'platformTagOpenai',
  anthropic: 'platformTagAnthropic',
  gemini: 'platformTagGemini',
  antigravity: 'platformTagAntigravity',
  grok: 'platformTagGrok',
  minimax: 'platformTagMinimax',
  composite: 'platformTagComposite',
}
const choices: readonly ModelProtocolChoice[] = [
  'auto', 'openai-responses', 'anthropic-messages', 'openai-completions', 'google-generative-ai',
]
const presets = [
  { value: 262144, labelKey: 'modelContext256K' },
  { value: 486400, labelKey: 'modelContext475K' },
  { value: 1048576, labelKey: 'modelContext1M' },
] as const

/** Format a token count into a compact K/M display label.
 * @param tokens - Positive integer token count.
 * @returns compact display string such as `1M`, `475K`, or `256K`.
 */
export function formatTokenCapacity(tokens: number): string {
  if (tokens === 1_048_576 || tokens === 1_000_000) return '1M'
  if (tokens % 1024 === 0) return `${tokens / 1024}K`
  if (tokens % 1000 === 0) return `${tokens / 1000}K`
  return String(tokens)
}

function ModelLimitsForm({
  limits, busy, t, setModelLimits, title, saved = true, inheritedKey = 'modelUseAuto', onReset, resetLabel, onCancel,
}: {
  t: PlatformProps['t']
  setModelLimits: (limits: ModelLimits) => Promise<void>
  limits: ModelLimits
  busy: boolean
  title: string
  saved?: boolean
  inheritedKey?: AccountKey
  onReset?: (() => void) | undefined
  resetLabel?: string | undefined
  onCancel?: (() => void) | undefined
}) {
  const [draft, setDraft] = useState(limits)
  const valid = Object.values(draft).every(value => Number.isSafeInteger(value) && value > 0)
    && draft.contextWindow >= 1024 && draft.maxInputTokens + draft.maxOutputTokens <= draft.contextWindow
  const changed = draft.contextWindow !== limits.contextWindow || draft.maxInputTokens !== limits.maxInputTokens
    || draft.maxOutputTokens !== limits.maxOutputTokens
  return <form className={css.form} aria-label={title}
    onSubmit={(event) => { event.preventDefault(); if (valid) void setModelLimits(draft) }}>
    <div className={css.pillGroup} role="group" aria-label={t('modelContextPreset')}>
      {presets.map(preset => <Pill key={preset.value} active={draft.contextWindow === preset.value} disabled={busy}
        onClick={() => {
          setDraft({ ...draft, contextWindow: preset.value, maxInputTokens: Math.max(1, preset.value - draft.maxOutputTokens) })
        }}>{formatTokenCapacity(preset.value)}</Pill>)}
    </div>
    <div className={css.grid}>
      <label>{t('modelContextWindow')}<Input type="number" min={1024} step={1} required disabled={busy} value={draft.contextWindow}
        onChange={(event) => { setDraft({ ...draft, contextWindow: Number(event.target.value) }) }} /></label>
      <label>{t('modelMaxInput')}<Input type="number" min={1} step={1} required disabled={busy} value={draft.maxInputTokens}
        onChange={(event) => { setDraft({ ...draft, maxInputTokens: Number(event.target.value) }) }} /></label>
      <label>{t('modelMaxOutput')}<Input type="number" min={1} step={1} required disabled={busy} value={draft.maxOutputTokens}
        onChange={(event) => { setDraft({ ...draft, maxOutputTokens: Number(event.target.value) }) }} /></label>
    </div>
    {!valid && <p className={css.error} role="alert">{t('modelLimitsInvalid')}</p>}
    <div className={css.actions}>
      <Button type="submit" variant="outline" size="sm" disabled={busy || !valid || !changed && saved}>
        {t(busy ? 'modelLimitsSaving' : 'modelLimitsSave')}
      </Button>
      {onReset !== undefined && resetLabel !== undefined && <Button type="button" variant="ghost" size="sm" disabled={busy}
        onClick={onReset}>{resetLabel}</Button>}
      {onCancel !== undefined && <Button type="button" variant="ghost" size="sm" disabled={busy}
        onClick={onCancel}>{t('collapseEditor')}</Button>}
      {!changed && <span className={css.muted}>{t(saved ? 'modelLimitsApplied' : inheritedKey)}</span>}
    </div>
  </form>
}

function protocolBaseLimits(view: AccountView, modelId: string): ModelLimits {
  if (view.groupLimitOverride !== undefined) return view.groupLimitOverride
  const effective = view.effectiveModelLimits?.[modelId]
  if (effective !== undefined && effective.contextWindow >= 1024 && effective.maxOutputTokens < effective.contextWindow) {
    return {
      contextWindow: effective.contextWindow,
      maxInputTokens: effective.contextWindow - effective.maxOutputTokens,
      maxOutputTokens: effective.maxOutputTokens,
    }
  }
  return view.modelLimits
}

function GatewayForm({ view, busy, t, selectGateway }: Pick<PlatformProps, 't' | 'selectGateway'> & { view: GatewayView; busy: boolean }) {
  const [draft, setDraft] = useState<GatewayId | null>()
  const selected = draft === undefined ? view.selected : draft
  const [acknowledged, setAcknowledged] = useState(false)
  const chosen = view.endpoints.find(value => value.id === selected)
  const active = view.selected === null ? view.active : null
  const automatic = view.endpoints.find(value => value.id === active)
  const described = selected === null ? automatic : chosen
  const routeLabel = (endpoint: GatewayEndpoint) => endpoint.name ? `${endpoint.name} · ${endpoint.origin}` : endpoint.origin
  const canApply = !busy && (selected === null || chosen !== undefined && (!chosen.insecure || acknowledged))
  const apply = async () => {
    if (!canApply) return
    await selectGateway(selected, acknowledged)
    setDraft(undefined)
    setAcknowledged(false)
  }
  return <form className={css.form} onSubmit={(event) => { event.preventDefault(); void apply() }}>
    <div className={css.gatewayChoice}>
      <select aria-label={t('gateways')} value={selected ?? ''} disabled={busy} onChange={(event) => {
        setDraft(event.target.value ? event.target.value as GatewayId : null)
        setAcknowledged(false)
      }}>
        <option value="">{active ? t('gatewayAutoActive', { route: automatic ? routeLabel(automatic) : active }) : t('lineAuto')}</option>
        {view.selected !== null && !view.endpoints.some(value => value.id === view.selected) &&
          <option value={view.selected} disabled>{view.selected} · {t('gatewayCurrentMissing')}</option>}
        {view.endpoints.map(endpoint => <option key={endpoint.id} value={endpoint.id}>
          {routeLabel(endpoint)}{endpoint.insecure ? ` · ${t('gatewayHttp')}` : ''}</option>)}
      </select>
      {described?.description && <PlatformHelp t={t} topic={described.name || described.origin} text={described.description} />}
      <Button type="submit" variant="outline" size="sm" disabled={!canApply}>
        {t(selected === null ? 'lineDetect' : 'gatewayApply')}</Button>
    </div>
    {chosen?.insecure && <label className={css.check}><input type="checkbox" checked={acknowledged} disabled={busy}
      onChange={(event) => { setAcknowledged(event.target.checked) }} />{t('gatewayConsent')}</label>}
  </form>
}

/** @param props - Platform model actions and snapshots. @returns the product area in Models settings. */
export function ModelSection(props: PlatformProps) {
  const account = props.useAccount(value => value)
  const platform = props.usePlatform(value => value)
  const [collapsedSelected, setCollapsedSelected] = useState(false)
  const [disabledGroupsOpen, setDisabledGroupsOpen] = useState(false)
  const [customGroupOpen, setCustomGroupOpen] = useState(false)
  const [editedModel, editModel] = useState('')
  const [fallbackOpen, setFallbackOpen] = useState(false)
  const owner = account.view?.profile?.id
  const catalog = account.view?.models
  const { loadGateways, t } = props
  useEffect(() => { if (owner !== undefined) void loadGateways() }, [owner, catalog, loadGateways])
  const view = account.view
  if (view?.status !== 'signed-in') return <PlatformLogin {...props} />
  const hiddenSet = new Set(view.hiddenGroups ?? [])
  const enabledGroups = view.groups.filter(group => !hiddenSet.has(group.id))
  const disabledGroups = view.groups.filter(group => hiddenSet.has(group.id))
  const enabledCount = enabledGroups.length
  const groupOverride = view.groupLimitOverride
  const groupMatchesPreset = groupOverride !== undefined && presets.some(
    preset => preset.value === groupOverride.contextWindow && groupOverride.maxInputTokens + groupOverride.maxOutputTokens === preset.value,
  )
  const groupCustomLabel = groupOverride !== undefined && !groupMatchesPreset
    ? t('groupLimitsCustom', { value: formatTokenCapacity(groupOverride.contextWindow) }) : null
  const transportHelp = t('transportSseHint') + '\n' + t('transportWebSocketHint')
  const hasTransport = view.modelProtocols.some(model => model.transport !== null)
  const renderGroupCard = (group: AccountView['groups'][number]) => {
    const isSelected = group.id === view.selectedGroup
    const isExpanded = isSelected && !collapsedSelected
    const isHidden = hiddenSet.has(group.id)
    const cardOverride = isSelected ? groupOverride : view.groupLimitOverrides?.[group.id]
    const tagKey = platformTags[group.platform] ?? 'platformTagDefault'
    return <div className={css.groupCard} role="listitem" key={group.id}>
      <div className={css.groupHeader}>
        <button type="button" className={css.groupToggle} aria-expanded={isExpanded} disabled={account.busy}
          onClick={() => {
            if (isSelected) {
              setCollapsedSelected(current => !current)
              return
            }
            setCollapsedSelected(false)
            setCustomGroupOpen(false)
            editModel('')
            void props.selectGroup(group.id)
          }}>
          <span className={css.chevron}>
            {isExpanded ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
          </span>
          <span className={[css.statusDot, !isHidden && css.statusDotActive].filter(Boolean).join(' ')} aria-hidden />
          <span className={[css.groupName, isHidden && css.groupNameHidden].filter(Boolean).join(' ')}>{group.name}</span>
          <span className={css.metaTag}>{t(tagKey)}</span>
          {group.antigravityOnly && <span className={css.metaTag}>{t('groupAntigravityOnlyTag')}</span>}
          {group.modelCount !== undefined && <span className={css.groupMeta}>
            {t('groupModelCount', { count: formatCompactNumber(group.modelCount) })}
          </span>}
          <span className={cardOverride !== undefined ? css.metaTag : css.groupMeta}>
            {cardOverride !== undefined
              ? `${formatTokenCapacity(cardOverride.contextWindow)} · ${t('limitSourceGroup')}`
              : t('groupAutoCapacity')}
          </span>
        </button>
        <div className={css.groupHeaderRight}>
          <Switch checked={!isHidden} disabled={account.busy}
            label={`${group.name} · ${t('groupVisibleInPicker')}`}
            title={t('groupVisibleInPicker')}
            onChange={(next) => { void props.setGroupVisibility(group.id, next) }} />
        </div>
      </div>
      {isExpanded && <div className={css.groupBody}>
        {group.antigravityOnly && <p className={css.error} role="note">{t('groupAntigravityOnlyHint')}</p>}
        <div className={css.groupCapacityBar}>
          <span className={css.barLabel}>{t('groupLimitsLabel')}</span>
          <div className={css.pillGroup} role="group" aria-label={t('groupLimitsLabel')}>
            <Pill active={!customGroupOpen && groupOverride === undefined} disabled={account.busy}
              onClick={() => {
                setCustomGroupOpen(false)
                if (groupOverride !== undefined) void props.setGroupLimitOverride(group.id, null)
              }}>{t('groupLimitsAuto')}</Pill>
            {presets.map((preset) => {
              const active = !customGroupOpen && groupMatchesPreset && groupOverride.contextWindow === preset.value
              return <Pill key={preset.value} active={active} disabled={account.busy}
                onClick={() => {
                  setCustomGroupOpen(false)
                  const maxOutputTokens = Math.min(
                    groupOverride?.maxOutputTokens ?? view.modelLimits.maxOutputTokens,
                    preset.value - 1024,
                  )
                  void props.setGroupLimitOverride(group.id, {
                    contextWindow: preset.value,
                    maxInputTokens: preset.value - maxOutputTokens,
                    maxOutputTokens,
                  })
                }}>{formatTokenCapacity(preset.value)}</Pill>
            })}
            <Pill active={customGroupOpen || groupCustomLabel !== null} disabled={account.busy}
              onClick={() => { setCustomGroupOpen(current => !current) }}>
              {groupCustomLabel ?? t('groupLimitsCustomTrigger')}
            </Pill>
          </div>
        </div>
        {customGroupOpen && <div className={css.inlineDrawer}>
          <ModelLimitsForm key={`group:${group.id}:${JSON.stringify(groupOverride ?? view.modelLimits)}`}
            limits={groupOverride ?? view.modelLimits} busy={account.busy} saved={groupOverride !== undefined}
            t={t} title={`${group.name} · ${t('groupLimitsLabel')}`}
            setModelLimits={async (limits) => { await props.setGroupLimitOverride(group.id, limits) }}
            onReset={groupOverride !== undefined ? () => { void props.setGroupLimitOverride(group.id, null) } : undefined}
            resetLabel={t('groupRestoreAuto')}
            onCancel={() => { setCustomGroupOpen(false) }} />
        </div>}
        {view.modelProtocols.length > 0 && <div className={css.modelsHeader}>
          <div className={css.titleGroup}>
            <h4>{t('models')}</h4>
            <PlatformHelp t={t} topic={t('models')} text={hasTransport ? t('protocolHint') + '\n' + transportHelp : t('protocolHint')} />
          </div>
        </div>}
        <div className={css.models}>{view.modelProtocols.map((model) => {
          const ownOverride = Object.hasOwn(view.modelLimitOverrides, model.model)
            ? view.modelLimitOverrides[model.model] : undefined
          const effective = view.effectiveModelLimits?.[model.model]
          const isEditingModel = editedModel === model.model
          const capacityText = effective !== undefined
            ? `${formatTokenCapacity(effective.contextWindow)} · ${t(limitSourceKeys[effective.source])}`
            : ownOverride !== undefined
              ? `${formatTokenCapacity(ownOverride.contextWindow)} · ${t('limitSourceModel')}`
              : groupOverride !== undefined
                ? `${formatTokenCapacity(groupOverride.contextWindow)} · ${t('limitSourceGroup')}`
                : t('modelCapacityEdit')
          const baseLimits = ownOverride ?? protocolBaseLimits(view, model.model)
          return <div className={css.modelItem} key={model.model}>
            <div className={css.modelRow}>
              <div className={css.modelIdentity}>
                <span className={css.modelName}>{model.model}</span>
                <Pill className={css.capacityPill} active={ownOverride !== undefined || isEditingModel}
                  disabled={account.busy}
                  aria-label={`${model.model} · ${t('modelCapacityEdit')}`}
                  aria-expanded={isEditingModel}
                  onClick={() => { editModel(isEditingModel ? '' : model.model) }}>
                  {capacityText}
                </Pill>
              </div>
              <div className={css.modelControls}>
                <select className={css.compactSelect} value={model.choice}
                  disabled={account.busy || platform.loading.gateways}
                  aria-label={`${model.model} · ${t('modelProtocol')}`}
                  onChange={(event) => {
                    const choice = choices.find(value => value === event.target.value)
                    if (choice !== undefined) void props.setProtocol(group.id, model.model, choice)
                  }}>
                  {choices.map(choice => <option key={choice} value={choice}>
                    {choice === 'auto' ? `${t('protocolAuto')}（${t(labels[model.effective])}）` : t(labels[choice])}
                  </option>)}
                </select>
                {model.transport !== null && <select className={css.compactSelect} value={model.transport}
                  disabled={account.busy || platform.loading.gateways}
                  aria-label={`${model.model} · ${t('modelTransport')}`}
                  aria-description={transportHelp}
                  onChange={(event) => {
                    const transport = event.target.value
                    if (transport === 'sse' || transport === 'websocket') {
                      void props.setTransport(group.id, model.model, transport)
                    }
                  }}>
                  <option value="sse">{t('transportSse')}</option>
                  <option value="websocket">{t('transportWebSocket')}</option>
                </select>}
              </div>
            </div>
            {isEditingModel && <div className={css.inlineDrawer}>
              <ModelLimitsForm key={`${group.id}:${model.model}:${JSON.stringify(baseLimits)}`}
                limits={baseLimits} busy={account.busy} saved={ownOverride !== undefined}
                inheritedKey={groupOverride ? 'modelUseGroup' : 'modelUseAuto'}
                t={t} title={`${model.model} · ${t('modelOverrideTitle')}`}
                setModelLimits={async (limits) => { await props.setModelLimitOverride(group.id, model.model, limits) }}
                onReset={ownOverride !== undefined
                  ? () => { void props.setModelLimitOverride(group.id, model.model, null) } : undefined}
                resetLabel={t('modelRestoreGlobal')}
                onCancel={() => { editModel('') }} />
            </div>}
          </div>
        })}</div>
      </div>}
    </div>
  }
  return <section className={css.modelSection}>
    <header className={css.sectionHeader}>
      <div className={css.sectionTitleBlock}>
        <div className={css.titleGroup}>
          <h2>{t('platformModels')}</h2>
          <PlatformHelp t={t} topic={t('platformModels')} text={t('modelHint')} />
        </div>
        {view.groups.length > 0 && <p className={css.sectionIntro}>
          {t('platformSummary', { enabled: enabledCount, total: view.groups.length })}
        </p>}
      </div>
      <Button variant="outline" size="sm" disabled={account.busy} onClick={() => { void props.refresh() }}>
        {t('modelsRefresh')}
      </Button>
    </header>
    {view.error !== null && <p role="alert" className={css.error}>{t(failureKeys[view.error])}</p>}
    {view.groups.length === 0 ? <PlatformPanel title={t('group')}><p className={css.muted}>{t('noGroups')}</p></PlatformPanel>
      : enabledGroups.length === 0
        ? <div className={css.groupList} role="list" aria-label={t('group')}>
          {disabledGroups.map(renderGroupCard)}
        </div>
        : <>
          <div className={css.groupList} role="list" aria-label={t('group')}>
            {enabledGroups.map(renderGroupCard)}
          </div>
          {disabledGroups.length > 0 && <div className={css.disabledGroups}>
            <button type="button" className={css.disabledGroupsToggle} aria-expanded={disabledGroupsOpen}
              onClick={() => { setDisabledGroupsOpen(open => !open) }}>
              <span className={css.chevron}>
                {disabledGroupsOpen ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
              </span>
              <span>{t('disabledGroups')}</span>
              <span className={css.metaTag}>{disabledGroups.length}</span>
            </button>
            {disabledGroupsOpen && <div className={css.groupList} role="list" aria-label={t('disabledGroups')}>
              {disabledGroups.map(renderGroupCard)}
            </div>}
          </div>}
        </>}
    <PlatformPanel title={t('gateways')} help={<PlatformHelp t={t} topic={t('gateways')} text={t('gatewayHint')} />}
      actions={<Button variant="outline" size="sm" disabled={platform.loading.gateways}
        onClick={() => { void loadGateways() }}>{t('gatewayRefresh')}</Button>}>
      <PlatformNotice t={t} loading={platform.loading.gateways} error={platform.errors.gateways} />
      {platform.gateways !== null && <GatewayForm key={platform.gateways.selected} view={platform.gateways}
        busy={platform.loading.gateways} t={t} selectGateway={props.selectGateway} />}
    </PlatformPanel>
    <div className={css.collapsibleCard}>
      <div className={css.collapsibleHeaderRow}>
        <button type="button" className={css.collapsibleHeader} aria-expanded={fallbackOpen}
          onClick={() => { setFallbackOpen(open => !open) }}>
          <span className={css.chevron}>
            {fallbackOpen ? <IconChevronDownOutlineRegular size={14} /> : <IconChevronRightOutlineRegular size={14} />}
          </span>
          <span>{t('modelLimitsTitle')}</span>
          <span className={css.metaTag}>
            {formatTokenCapacity(view.modelLimits.contextWindow)} · {t(view.modelLimitsCustomized ? 'limitSourceModel' : 'limitSourceAuto')}
          </span>
        </button>
        <PlatformHelp t={t} topic={t('modelLimitsTitle')}
          text={[t('modelLimitsHint'), t('modelLimitsUnits'), t('modelCompactionHint')].join('\n')} />
      </div>
      {fallbackOpen && <div className={css.collapsibleBody}>
        <ModelLimitsForm key={`${view.profile?.id}:${JSON.stringify(view.modelLimits)}`} limits={view.modelLimits} busy={account.busy}
          t={t} setModelLimits={props.setModelLimits} title={t('modelLimitsTitle')}
          onReset={view.modelLimitsCustomized ? () => { void props.setModelLimits(null) } : undefined}
          resetLabel={t('modelRestoreAuto')} />
      </div>}
    </div>
  </section>
}
