/** Paginated platform usage and cost details, rendered without browser credentials. */
import { useEffect, useState } from 'react'
import { Button, Input, Modal, formatCompactNumber, formatGroupedNumber } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { Sub2apiGroupId, UsageRecord } from '../types.ts'
import type { AccountInjected } from './AccountSection.tsx'
import { PlatformHelp, PlatformPagination, PlatformPanel } from './PlatformCommon.tsx'
import css from './AccountSection.module.css'
import layout from './Platform.module.css'
import { failureKeys } from './errors.ts'

type SharedProps = PropsLocale<'sub2api.account'> & InjectFace<AccountInjected>
const money = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const exactTitle = (value: number | null | undefined) => value !== null && value !== undefined && value >= 1_000
  ? formatGroupedNumber(value) : undefined
const usageModes = [
  ['ws_v2', 'usageWebSocket'], ['stream', 'usageHttpStream'], ['sync', 'usageNonStream'],
] as const

function UsageContent(props: SharedProps & { inDialog?: boolean }) {
  const { t, useUsage, useAccount, loadUsage } = props
  const account = useAccount(value => value.view)
  const state = useUsage(value => value)
  const [filters, setFilters] = useState(state.query)
  const [initialQuery] = useState(state.query)
  const [selected, setSelected] = useState<UsageRecord | null>(null)
  useEffect(() => { void loadUsage(initialQuery) }, [initialQuery, loadUsage])
  const page = state.data
  const duration = (value: number | null) => value === null ? '—' : t('usageUnitMs', { value: value.toLocaleString('zh-CN') })
  const error = state.error === null ? 'network' : failureKeys[state.error]
  const help = <PlatformHelp t={t} topic={t('usageTitle')} text={t('usageDescription')} />
  return <div className={layout.section}>
    {!props.inDialog && <header className={layout.titleGroup}><h2>{t('usageTitle')}</h2>{help}</header>}
    <PlatformPanel title={t('usageFilters')} help={<PlatformHelp t={t} topic={t('usageFilters')}
      text={props.inDialog ? t('usageDescription') + '\n' + t('usageFiltersHint') : t('usageFiltersHint')} />}>
      <form className={css.usageFilters} onSubmit={(event) => { event.preventDefault(); void loadUsage({ ...filters, page: 1 }) }}>
        <label>{t('usageStart')}<Input type="date" value={filters.startDate} max={filters.endDate} required disabled={state.loading}
          onChange={(event) => { setFilters({ ...filters, startDate: event.target.value }) }} /></label>
        <label>{t('usageEnd')}<Input type="date" value={filters.endDate} min={filters.startDate} required disabled={state.loading}
          onChange={(event) => { setFilters({ ...filters, endDate: event.target.value }) }} /></label>
        <label>{t('usageModel')}<Input value={filters.model} placeholder={t('usageModelPlaceholder')} disabled={state.loading}
          onChange={(event) => { setFilters({ ...filters, model: event.target.value }) }} /></label>
        <label>{t('usageGroup')}<select value={filters.groupId ?? ''} disabled={state.loading} onChange={(event) => {
          setFilters({ ...filters, groupId: event.target.value === '' ? null : event.target.value as Sub2apiGroupId })
        }}><option value="">{t('usageAll')}</option>{account?.groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}</select></label>
        <label>{t('usageMode')}<select value={filters.requestType ?? (filters.stream === null ? '' : filters.stream ? 'stream' : 'sync')} disabled={state.loading}
          onChange={(event) => {
            const { requestType: _previous, ...rest } = filters
            const mode = usageModes.find(([value]) => value === event.target.value)
            setFilters({ ...rest, stream: null, ...mode === undefined ? {} : { requestType: mode[0] } })
          }}>
          <option value="">{t('usageAll')}</option>{usageModes.map(([mode, label]) => <option key={mode} value={mode}>{t(label)}</option>)}
        </select></label>
        <label>{t('usagePageSize')}<select value={filters.pageSize} disabled={state.loading}
          onChange={(event) => { setFilters({ ...filters, pageSize: Number(event.target.value) }) }}>
          {[20, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}
        </select></label>
        <div className={css.filterActions}><Button variant="primary" type="submit" disabled={state.loading}>{t('usageSearch')}</Button>
          <Button variant="outline" disabled={state.loading} onClick={() => { void loadUsage(state.query) }}>{t('usageRefresh')}</Button></div>
      </form>
    </PlatformPanel>
    {state.error !== null && <div role="alert" className={css.error}><p>{t(error)}</p>{page !== null && <p>{t('usageRetained')}</p>}</div>}
    {state.loading && <p role="status">{t('usageLoading')}</p>}
    {page !== null && <>
      <PlatformPanel title={t('usageSummary')} actions={<span className={layout.metadata}>{t('usageRange', { start: state.query.startDate, end: state.query.endDate })}</span>}>
        {page.statisticsError !== undefined && <p role="alert" className={css.error}>{t('usageStatsUnavailable')}</p>}
        <div className={css.usageMetrics}>
          <div><span>{t('usageRequests')}</span><strong title={exactTitle(page.requests)}>{page.requests === null ? '—' : formatCompactNumber(page.requests)}</strong></div>
          <div><span>{t('usageTokens')}</span><strong title={exactTitle(page.tokens)}>{page.tokens === null ? '—' : formatCompactNumber(page.tokens)}</strong></div>
          <div><span>{t('usageCost')}</span><strong>{page.cost === null ? '—' : money(page.cost)}</strong></div>
        </div>
      </PlatformPanel>
      <PlatformPanel title={t('usageRecords')}>
        {page.items.length === 0 ? <p className={css.muted}>{t('usageEmpty')}</p> : <div className={layout.table}>
          <table aria-label={t('usageTitle')} aria-busy={state.loading}><thead><tr>
            <th>{t('usageTime')}</th><th>{t('usageModel')}</th><th>{t('usageTokenColumn')}</th><th>{t('usageCost')}</th>
            <th>{t('usageDuration')}</th><th>{t('usageDetails')}</th>
          </tr></thead><tbody>{page.items.map(record => <tr key={record.id}>
            <td>{new Date(record.createdAt).toLocaleString('zh-CN', { hour12: false })}</td>
            <td><span>{record.model}</span>{record.responseModel && <small>{t('usageResponseModel')} · {record.responseModel}</small>}<small>{record.group ?? '—'}</small></td>
            <td title={record.inputTokens >= 1_000 || record.outputTokens >= 1_000
              ? `${formatGroupedNumber(record.inputTokens)} / ${formatGroupedNumber(record.outputTokens)}` : undefined}>
              {formatCompactNumber(record.inputTokens)} / {formatCompactNumber(record.outputTokens)}
            </td>
            <td>{money(record.actualCost)}</td><td>{duration(record.durationMs)}</td>
            <td><Button variant="ghost" onClick={() => { setSelected(record) }}>{t('usageDetails')}</Button></td>
          </tr>)}</tbody></table>
        </div>}
        <PlatformPagination page={page.page} pages={page.totalPages} total={page.total} busy={state.loading} t={t}
          onPage={(next) => { void loadUsage({ ...state.query, page: next }) }} />
      </PlatformPanel>
    </>}
    <Modal open={selected !== null} title={t('usageDetails')} closeLabel={t('close')} onClose={() => { setSelected(null) }}
      className={css.usageDialog ?? ''} contentClassName={layout.scrollContent ?? ''}>
      {selected !== null && <div className={layout.section}>
        <PlatformPanel title={t('usageRequestInfo')}><dl className={css.usageDetails}>
          <dt>{t('usageTime')}</dt><dd>{new Date(selected.createdAt).toLocaleString('zh-CN', { hour12: false })}</dd>
          <dt>{t('usageRequestId')}</dt><dd>{selected.requestId || '—'}</dd>
          <dt>{t('usageModel')}</dt><dd>{selected.model}</dd>
          {selected.responseModel && <><dt>{t('usageResponseModel')}</dt><dd>{selected.responseModel}</dd></>}
          {selected.videoCount !== undefined && <><dt>{t('usageVideos')}</dt><dd title={exactTitle(selected.videoCount)}>{formatCompactNumber(selected.videoCount)}</dd></>}
          {selected.videoDurationSeconds !== undefined && <><dt>{t('usageVideoDuration')}</dt><dd>{t('mediaSeconds', { value: String(selected.videoDurationSeconds) })}</dd></>}
          {selected.videoResolution && <><dt>{t('videoResolution')}</dt><dd>{selected.videoResolution}</dd></>}
          <dt>{t('usageGroup')}</dt><dd>{selected.group ?? '—'}</dd>
          <dt>{t('usageKey')}</dt><dd>{selected.apiKey ?? '—'}</dd>
          <dt>{t('usageEndpoint')}</dt><dd>{selected.endpoint ?? '—'}</dd>
          <dt>{t('usageMode')}</dt><dd>{t(usageModes.find(([mode]) => mode === selected.requestType)?.[1]
            ?? (selected.stream ? 'usageStream' : 'usageNonStream'))}</dd>
          {selected.reasoningEffort && <><dt>{t('usageReasoningEffort')}</dt><dd>{selected.reasoningEffort}</dd></>}
          <dt>{t('usageFirstToken')}</dt><dd>{duration(selected.firstTokenMs)}</dd>
          <dt>{t('usageDuration')}</dt><dd>{duration(selected.durationMs)}</dd>
        </dl></PlatformPanel>
        <PlatformPanel title={t('usageTokenBreakdown')}><dl className={css.usageDetails}>
          <dt>{t('usageInput')}</dt><dd title={exactTitle(selected.inputTokens)}>{formatCompactNumber(selected.inputTokens)}</dd>
          <dt>{t('usageOutput')}</dt><dd title={exactTitle(selected.outputTokens)}>{formatCompactNumber(selected.outputTokens)}</dd>
          <dt>{t('usageCacheRead')}</dt><dd title={exactTitle(selected.cacheReadTokens)}>{formatCompactNumber(selected.cacheReadTokens)}</dd>
          <dt>{t('usageCacheWrite')}</dt><dd title={exactTitle(selected.cacheWriteTokens)}>{formatCompactNumber(selected.cacheWriteTokens)}</dd>
          {selected.cacheWrite5mTokens !== undefined && <><dt>{t('usageCacheWrite5m')}</dt><dd title={exactTitle(selected.cacheWrite5mTokens)}>{formatCompactNumber(selected.cacheWrite5mTokens)}</dd></>}
          {selected.cacheWrite1hTokens !== undefined && <><dt>{t('usageCacheWrite1h')}</dt><dd title={exactTitle(selected.cacheWrite1hTokens)}>{formatCompactNumber(selected.cacheWrite1hTokens)}</dd></>}
          <dt>{t('usageImages')}</dt><dd title={exactTitle(selected.imageCount)}>{formatCompactNumber(selected.imageCount)}</dd>
        </dl></PlatformPanel>
        <PlatformPanel title={t('usageCostBreakdown')}><dl className={css.usageDetails}>
          <dt>{t('usageBilling')}</dt><dd>{t(selected.billingType === 0 ? 'usageBalanceBilling' : selected.billingType === 1 ? 'usageSubscriptionBilling' : 'usageOtherBilling')}</dd>
          <dt>{t('usageInputCost')}</dt><dd>{money(selected.inputCost)}</dd>
          <dt>{t('usageOutputCost')}</dt><dd>{money(selected.outputCost)}</dd>
          <dt>{t('usageCacheReadCost')}</dt><dd>{money(selected.cacheReadCost)}</dd>
          <dt>{t('usageCacheWriteCost')}</dt><dd>{money(selected.cacheWriteCost)}</dd>
          <dt>{t('usageStandardCost')}</dt><dd>{money(selected.totalCost)}</dd>
          <dt>{t('usageMultiplier')}</dt><dd>{selected.multiplier}</dd>
          <dt>{t('usageCost')}</dt><dd>{money(selected.actualCost)}</dd>
        </dl></PlatformPanel>
      </div>}
    </Modal>
  </div>
}

/** @param props - Usage actions and live account state. @returns the signed-in usage page or a login notice. */
export function UsageSection(props: PropsRuntime<'settings.section'> & SharedProps) {
  const profile = props.useAccount(value => value.view?.status === 'signed-in' ? value.view.profile : null)
  return profile ? <UsageContent key={profile.id} {...props} /> : <p>{props.t('usageLogin')}</p>
}

/** @param props - Usage overlay state and actions. @returns the account's expanded usage view. */
export function UsageOverlay(props: PropsRuntime<'shell.overlay'> & SharedProps) {
  const account = props.useAccount(value => value)
  const open = account.usageVisible && account.view?.status === 'signed-in'
  return <Modal open={open} title={props.t('usageTitle')} closeLabel={props.t('close')} onClose={() => { props.showUsage(false) }}
    className={css.usageDialog ?? ''} contentClassName={layout.scrollContent ?? ''}>
    {open && <UsageContent key={account.view.profile?.id} {...props} inDialog />}
  </Modal>
}
