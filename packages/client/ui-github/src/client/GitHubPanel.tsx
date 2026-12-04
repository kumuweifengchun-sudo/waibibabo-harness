/** Main GitHub workspace panel: repository browser/clone, local Git push/tag, and release publisher. */
import { useCallback, useEffect, useState } from 'react'
import {
  Button,
  Checkbox,
  IconBranchOutlineMedium,
  IconSearchOutlineRegular,
  Input,
  Modal,
  SegmentedTabs,
  Tag,
  useClipboardCopy,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {
  GitHubLocalRepoStatus,
  GitHubRelease,
  GitHubRepository,
} from '@deepseek-ai/dsh-github-account/types'
import type { GitHubInjected } from './types.ts'
import css from './GitHub.module.css'

/** Combined props for the root-scoped GitHub main panel. */
export type GitHubPanelProps = PropsRuntime<'main'>
  & PropsLocale<'github.ui'>
  & InjectFace<GitHubInjected>

type PanelTab = 'repos' | 'push' | 'releases'
type VisibilityFilter = 'all' | 'public' | 'private'

/**
 * Render the full GitHub workflow page: authorization prompt when signed out,
 * or repositories, push/tag, and release management tabs when signed in.
 * @param props - framework-bound GitHub state, workspaces hook, locale helper, and Host actions.
 * @returns GitHub main page element.
 */
export function GitHubPanel(props: GitHubPanelProps) {
  const {
    useGithub,
    useWorkspaces,
    startDeviceFlow,
    cancelSignIn,
    signInWithToken,
    signOut,
    listRepositories,
    inspectLocalRepo,
    cloneRepository,
    pushBranch,
    createAndPushTag,
    listReleases,
    generateReleaseNotes,
    createRelease,
    pickDirectory,
    openExternal,
    t,
  } = props

  const { view, busy } = useGithub(snapshot => snapshot)
  const workspaces = useWorkspaces(snapshot => snapshot.items)
  const { copied, onCopy } = useClipboardCopy(view?.pendingDevice?.userCode ?? '')

  const [tab, setTab] = useState<PanelTab>('repos')
  const [showPat, setShowPat] = useState(false)
  const [patInput, setPatInput] = useState('')

  // Repositories tab state
  const [repoQuery, setRepoQuery] = useState('')
  const [visibility, setVisibility] = useState<VisibilityFilter>('all')
  const [repos, setRepos] = useState<readonly GitHubRepository[]>([])
  const [repoPage, setRepoPage] = useState(1)
  const [repoHasMore, setRepoHasMore] = useState(false)
  const [reposLoading, setReposLoading] = useState(false)
  const [repoNotice, setRepoNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  // Clone dialog state
  const [cloneTarget, setCloneTarget] = useState<GitHubRepository | null>(null)
  const [cloneParentDir, setCloneParentDir] = useState('')
  const [cloneDirName, setCloneDirName] = useState('')
  const [cloneBranch, setCloneBranch] = useState('')
  const [cloneRegisterWs, setCloneRegisterWs] = useState(true)
  const [cloning, setCloning] = useState(false)

  // Push tab state
  const [selectedWsPath, setSelectedWsPath] = useState('')
  const [localStatus, setLocalStatus] = useState<GitHubLocalRepoStatus | null>(null)
  const [inspecting, setInspecting] = useState(false)
  const [pushSetUpstream, setPushSetUpstream] = useState(true)
  const [pushForceWithLease, setPushForceWithLease] = useState(false)
  const [pushTags, setPushTags] = useState(false)
  const [pushing, setPushing] = useState(false)
  const [pushNotice, setPushNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [tagNameInput, setTagNameInput] = useState('')
  const [tagMsgInput, setTagMsgInput] = useState('')
  const [tagging, setTagging] = useState(false)

  // Releases tab state
  const [releaseRepoInput, setReleaseRepoInput] = useState('')
  const [releases, setReleases] = useState<readonly GitHubRelease[]>([])
  const [releasesLoading, setReleasesLoading] = useState(false)
  const [releaseNotice, setReleaseNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [releaseModalOpen, setReleaseModalOpen] = useState(false)
  const [relTag, setRelTag] = useState('')
  const [relTarget, setRelTarget] = useState('main')
  const [relName, setRelName] = useState('')
  const [relBody, setRelBody] = useState('')
  const [relAssets, setRelAssets] = useState('')
  const [relDraft, setRelDraft] = useState(false)
  const [relPrerelease, setRelPrerelease] = useState(false)
  const [generatingNotes, setGeneratingNotes] = useState(false)
  const [publishingRelease, setPublishingRelease] = useState(false)

  const status = view?.status ?? 'signed-out'
  const profile = view?.profile ?? null
  const pending = view?.pendingDevice ?? null
  const activeWsPath = selectedWsPath || workspaces[0]?.path || ''

  const formatResultError = useCallback((error: string, message: string): string => (
    error === 'unknown' ? t('errorUnknown', { message }) : t('errorGeneric', { message })
  ), [t])

  const loadRepos = useCallback(async (nextPage: number, append: boolean, queryText: string, vis: VisibilityFilter) => {
    setReposLoading(true)
    setRepoNotice(null)
    const result = await listRepositories({
      ...(queryText.trim() ? { query: queryText.trim() } : {}),
      visibility: vis,
      page: nextPage,
    })
    setReposLoading(false)
    if (!result.ok) {
      setRepoNotice({ kind: 'err', text: formatResultError(result.error, result.message) })
      return
    }
    setRepoPage(result.data.page)
    setRepoHasMore(result.data.hasMore)
    setRepos(prev => (append ? [...prev, ...result.data.repositories] : result.data.repositories))
  }, [formatResultError, listRepositories])

  const loadLocalRepo = useCallback(async (repoPath: string) => {
    if (!repoPath) {
      setLocalStatus(null)
      return
    }
    setInspecting(true)
    setPushNotice(null)
    const result = await inspectLocalRepo(repoPath)
    setInspecting(false)
    if (!result.ok) {
      setLocalStatus(null)
      setPushNotice({ kind: 'err', text: formatResultError(result.error, result.message) })
      return
    }
    setLocalStatus(result.data)
    setPushSetUpstream(result.data.upstream === null)
    if (result.data.owner && result.data.repo && !releaseRepoInput) {
      setReleaseRepoInput(`${result.data.owner}/${result.data.repo}`)
      if (result.data.branch) setRelTarget(result.data.branch)
    }
  }, [formatResultError, inspectLocalRepo, releaseRepoInput])

  const loadReleasesFor = useCallback(async (fullName: string) => {
    const [owner, repo] = fullName.trim().split('/')
    if (!owner || !repo) return
    setReleasesLoading(true)
    setReleaseNotice(null)
    const result = await listReleases(owner, repo)
    setReleasesLoading(false)
    if (!result.ok) {
      setReleaseNotice({ kind: 'err', text: formatResultError(result.error, result.message) })
      return
    }
    setReleases(result.data)
  }, [formatResultError, listReleases])

  useEffect(() => {
    if (status === 'signed-in' && tab === 'repos') {
      void loadRepos(1, false, repoQuery, visibility)
    }
  }, [status, tab, visibility])

  useEffect(() => {
    if (status === 'signed-in' && tab === 'push' && activeWsPath) {
      void loadLocalRepo(activeWsPath)
    }
  }, [status, tab, activeWsPath])

  const openReleasesForRepo = (repo: GitHubRepository) => {
    setReleaseRepoInput(repo.fullName)
    setRelTarget(repo.defaultBranch)
    setTab('releases')
    void loadReleasesFor(repo.fullName)
  }

  const submitClone = async () => {
    if (!cloneTarget || !cloneParentDir.trim()) return
    setCloning(true)
    setRepoNotice(null)
    const result = await cloneRepository({
      owner: cloneTarget.owner,
      repo: cloneTarget.name,
      parentDir: cloneParentDir.trim(),
      ...(cloneDirName.trim() ? { directoryName: cloneDirName.trim() } : {}),
      ...(cloneBranch.trim() ? { branch: cloneBranch.trim() } : {}),
      registerWorkspace: cloneRegisterWs,
    })
    setCloning(false)
    if (!result.ok) {
      setRepoNotice({ kind: 'err', text: formatResultError(result.error, result.message) })
      return
    }
    setRepoNotice({
      kind: 'ok',
      text: t('cloneSuccess', { repo: cloneTarget.fullName, path: result.data.localPath }),
    })
    setCloneTarget(null)
    setCloneDirName('')
    setCloneBranch('')
  }

  const submitPush = async () => {
    if (!activeWsPath) return
    setPushing(true)
    setPushNotice(null)
    const result = await pushBranch({
      repoDir: activeWsPath,
      setUpstream: pushSetUpstream,
      forceWithLease: pushForceWithLease,
      pushTags,
    })
    setPushing(false)
    if (!result.ok) {
      setPushNotice({ kind: 'err', text: formatResultError(result.error, result.message) })
      return
    }
    setPushNotice({
      kind: 'ok',
      text: t('pushSuccess', { branch: result.data.branch, repo: `${result.data.owner}/${result.data.repo}` }),
    })
    void loadLocalRepo(activeWsPath)
  }

  const submitTag = async () => {
    if (!activeWsPath || !tagNameInput.trim()) return
    setTagging(true)
    setPushNotice(null)
    const result = await createAndPushTag({
      repoDir: activeWsPath,
      tagName: tagNameInput.trim(),
      ...(tagMsgInput.trim() ? { message: tagMsgInput.trim() } : {}),
    })
    setTagging(false)
    if (!result.ok) {
      setPushNotice({ kind: 'err', text: formatResultError(result.error, result.message) })
      return
    }
    setPushNotice({
      kind: 'ok',
      text: t('tagSuccess', { tag: result.data.tagName, repo: `${result.data.owner}/${result.data.repo}` }),
    })
    setTagNameInput('')
    setTagMsgInput('')
  }

  const handleGenerateNotes = async () => {
    const [owner, repo] = releaseRepoInput.trim().split('/')
    if (!owner || !repo || !relTag.trim()) return
    setGeneratingNotes(true)
    const result = await generateReleaseNotes({
      owner,
      repo,
      tagName: relTag.trim(),
      ...(relTarget.trim() ? { targetCommitish: relTarget.trim() } : {}),
    })
    setGeneratingNotes(false)
    if (!result.ok) {
      setReleaseNotice({ kind: 'err', text: formatResultError(result.error, result.message) })
      return
    }
    if (!relName.trim()) setRelName(result.data.name)
    setRelBody(result.data.body)
  }

  const submitRelease = async () => {
    const [owner, repo] = releaseRepoInput.trim().split('/')
    if (!owner || !repo || !relTag.trim()) return
    setPublishingRelease(true)
    setReleaseNotice(null)
    const assetPaths = relAssets
      .split(/\r?\n/u)
      .map(line => line.trim())
      .filter(Boolean)
    const result = await createRelease({
      owner,
      repo,
      tagName: relTag.trim(),
      ...(relTarget.trim() ? { targetCommitish: relTarget.trim() } : {}),
      ...(relName.trim() ? { name: relName.trim() } : {}),
      body: relBody,
      draft: relDraft,
      prerelease: relPrerelease,
      ...(assetPaths.length > 0 ? { assetPaths } : {}),
    })
    setPublishingRelease(false)
    if (!result.ok) {
      setReleaseNotice({ kind: 'err', text: formatResultError(result.error, result.message) })
      return
    }
    setReleaseNotice({ kind: 'ok', text: t('releaseSuccess', { tag: result.data.release.tagName }) })
    setReleaseModalOpen(false)
    setRelTag('')
    setRelName('')
    setRelBody('')
    setRelAssets('')
    setRelDraft(false)
    setRelPrerelease(false)
    void loadReleasesFor(releaseRepoInput)
  }

  return (
    <div className={css.page}>
      <div className={css.pageInner}>
        <div className={css.header}>
          <div className={css.headerTitle}>
            <IconBranchOutlineMedium size={20} />
            <h2>{t('panelTitle')}</h2>
            <Tag tone={status === 'signed-in' ? 'success' : status === 'authorizing' ? 'info' : 'neutral'}>
              {status === 'signed-in'
                ? (profile ? `@${profile.login}` : t('statusSignedIn'))
                : status === 'authorizing'
                  ? t('statusAuthorizing')
                  : t('statusSignedOut')}
            </Tag>
          </div>
          {status === 'signed-in' && (
            <div className={css.actions}>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => { void signOut() }}>
                {t('signOut')}
              </Button>
            </div>
          )}
        </div>

        {status !== 'signed-in' && (
          <div className={css.card}>
            <h3>{t('notConnectedTitle')}</h3>
            <p className={css.muted}>{t('notConnectedBody')}</p>

            {status === 'authorizing' && pending ? (
              <div className={css.deviceBox}>
                <p>{t('deviceStepHint')}</p>
                <div className={css.codeRow}>
                  <span className={css.deviceCode}>{pending.userCode}</span>
                  <Button variant="outline" size="sm" onClick={onCopy}>
                    {copied ? t('copied') : t('copyCode')}
                  </Button>
                  <Button variant="primary" size="sm" onClick={() => { openExternal(pending.verificationUri) }}>
                    {t('openGitHub')}
                  </Button>
                </div>
                <div className={css.actions}>
                  <span className={css.muted}>{t('waitingApproval')}</span>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => { void cancelSignIn() }}>
                    {t('cancelAuth')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className={css.actions}>
                {view?.deviceFlowConfigured !== false && (
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => {
                      void startDeviceFlow().then((next) => {
                        if (next?.pendingDevice?.verificationUri) {
                          openExternal(next.pendingDevice.verificationUri)
                        }
                      })
                    }}
                  >
                    {t('signInDevice')}
                  </Button>
                )}
                <Button variant="outline" disabled={busy} onClick={() => { setShowPat(prev => !prev) }}>
                  {t('signInPatToggle')}
                </Button>
              </div>
            )}

            {showPat && (
              <form
                className={css.field}
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!patInput.trim()) return
                  void signInWithToken(patInput.trim()).then((next) => {
                    if (next?.status === 'signed-in') {
                      setPatInput('')
                      setShowPat(false)
                    }
                  })
                }}
              >
                <label htmlFor="github-panel-pat">{t('patLabel')}</label>
                <div className={css.inputWithButton}>
                  <Input
                    id="github-panel-pat"
                    type="password"
                    className={css.inputGrow ?? ''}
                    value={patInput}
                    placeholder={t('patPlaceholder')}
                    disabled={busy}
                    onChange={(event) => { setPatInput(event.target.value) }}
                  />
                  <Button type="submit" variant="primary" size="sm" disabled={busy || patInput.trim().length === 0}>
                    {t('patSubmit')}
                  </Button>
                </div>
              </form>
            )}

            {view?.error && view.errorMessage && (
              <div className={css.bannerError} role="alert">
                {formatResultError(view.error, view.errorMessage)}
              </div>
            )}
          </div>
        )}

        {status === 'signed-in' && (
          <>
            <SegmentedTabs<PanelTab>
              label={t('tabsLabel')}
              value={tab}
              onChange={setTab}
              items={[
                { value: 'repos', label: t('tabRepos'), id: 'github-tab-repos', panelId: 'github-panel-repos' },
                { value: 'push', label: t('tabPush'), id: 'github-tab-push', panelId: 'github-panel-push' },
                { value: 'releases', label: t('tabReleases'), id: 'github-tab-releases', panelId: 'github-panel-releases' },
              ]}
            />

            {tab === 'repos' && (
              <div id="github-panel-repos" role="tabpanel" aria-labelledby="github-tab-repos" className={css.list}>
                <form
                  className={css.toolbar}
                  onSubmit={(event) => {
                    event.preventDefault()
                    void loadRepos(1, false, repoQuery, visibility)
                  }}
                >
                  <Input
                    className={css.toolbarSearch ?? ''}
                    icon={<IconSearchOutlineRegular size={16} />}
                    value={repoQuery}
                    placeholder={t('searchReposPlaceholder')}
                    onChange={(event) => { setRepoQuery(event.target.value) }}
                  />
                  <select
                    aria-label={t('visibilityAll')}
                    className={css.select}
                    style={{ width: 'auto' }}
                    value={visibility}
                    onChange={(event) => { setVisibility(event.target.value as VisibilityFilter) }}
                  >
                    <option value="all">{t('visibilityAll')}</option>
                    <option value="public">{t('visibilityPublic')}</option>
                    <option value="private">{t('visibilityPrivate')}</option>
                  </select>
                  <Button type="submit" variant="outline" size="sm" disabled={reposLoading}>
                    {t('refresh')}
                  </Button>
                </form>

                {repoNotice && (
                  <div className={repoNotice.kind === 'err' ? css.bannerError : css.bannerSuccess} role="status">
                    {repoNotice.text}
                  </div>
                )}

                {reposLoading && repos.length === 0 && <p className={css.muted}>{t('repoLoading')}</p>}
                {!reposLoading && repos.length === 0 && <p className={css.muted}>{t('repoEmpty')}</p>}

                {repos.map(repo => (
                  <div key={repo.id} className={css.repoCard}>
                    <div className={css.repoMain}>
                      <div className={css.repoTitleRow}>
                        <span className={css.repoName}>{repo.fullName}</span>
                        <Tag tone={repo.private ? 'warning' : 'neutral'}>
                          {repo.private ? t('repoPrivate') : t('repoPublic')}
                        </Tag>
                        {repo.language && <Tag tone="quiet">{repo.language}</Tag>}
                      </div>
                      {repo.description && <p className={css.muted}>{repo.description}</p>}
                      <div className={css.metaRow}>
                        <span>{t('repoDefaultBranch', { branch: repo.defaultBranch })}</span>
                      </div>
                    </div>
                    <div className={css.actions}>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setCloneTarget(repo)
                          setCloneDirName(repo.name)
                          setCloneBranch(repo.defaultBranch)
                        }}
                      >
                        {t('repoClone')}
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => { openReleasesForRepo(repo) }}>
                        {t('repoReleases')}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => { openExternal(repo.htmlUrl) }}>
                        {t('repoOpenBrowser')}
                      </Button>
                    </div>
                  </div>
                ))}

                {repoHasMore && (
                  <div className={css.actions}>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={reposLoading}
                      onClick={() => { void loadRepos(repoPage + 1, true, repoQuery, visibility) }}
                    >
                      {t('loadMore')}
                    </Button>
                  </div>
                )}
              </div>
            )}

            {tab === 'push' && (
              <div id="github-panel-push" role="tabpanel" aria-labelledby="github-tab-push" className={css.list}>
                <div className={css.card}>
                  <div className={css.field}>
                    <label htmlFor="github-ws-select">{t('workspaceSelectLabel')}</label>
                    <div className={css.inputWithButton}>
                      <select
                        id="github-ws-select"
                        className={css.select}
                        value={activeWsPath}
                        onChange={(event) => { setSelectedWsPath(event.target.value) }}
                      >
                        {workspaces.length === 0 && <option value="">{t('workspaceNone')}</option>}
                        {workspaces.map(ws => (
                          <option key={ws.path} value={ws.path}>{ws.title} ({ws.path})</option>
                        ))}
                      </select>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!activeWsPath || inspecting}
                        onClick={() => { void loadLocalRepo(activeWsPath) }}
                      >
                        {t('refresh')}
                      </Button>
                    </div>
                  </div>

                  {inspecting && <p className={css.muted}>{t('workspaceInspecting')}</p>}

                  {pushNotice && (
                    <div className={pushNotice.kind === 'err' ? css.bannerError : css.bannerSuccess} role="status">
                      {pushNotice.text}
                    </div>
                  )}

                  {localStatus && !localStatus.isGitRepo && (
                    <p className={css.muted}>{t('workspaceNotGit')}</p>
                  )}

                  {localStatus && localStatus.isGitRepo && (
                    <>
                      <div className={css.metaRow}>
                        <span>{t('branchLabel')}: <strong>{localStatus.branch ?? '-'}</strong></span>
                        <span>
                          {t('remoteLabel')}:{' '}
                          <strong>
                            {localStatus.owner && localStatus.repo
                              ? `${localStatus.owner}/${localStatus.repo}`
                              : (localStatus.remoteUrl ?? '-')}
                          </strong>
                        </span>
                      </div>
                      <div className={css.metaRow}>
                        <span>{t('aheadBehind', { ahead: localStatus.ahead, behind: localStatus.behind })}</span>
                        <span>
                          {t('workingTreeStats', {
                            staged: localStatus.stagedFiles,
                            dirty: localStatus.dirtyFiles,
                            untracked: localStatus.untrackedFiles,
                          })}
                        </span>
                      </div>

                      {!localStatus.hostMatches && (
                        <div className={css.bannerError}>
                          {t('workspaceHostMismatch', { host: view?.host ?? 'github.com' })}
                        </div>
                      )}

                      <div className={css.field}>
                        <label>{t('unpushedTitle')}</label>
                        {localStatus.unpushedCommits.length === 0 ? (
                          <p className={css.muted}>{t('unpushedEmpty')}</p>
                        ) : (
                          <ul className={css.commitList}>
                            {localStatus.unpushedCommits.map(commit => (
                              <li key={commit.sha} className={css.commitItem}>
                                <span className={css.commitSha}>{commit.shortSha}</span>
                                <span>{commit.subject}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className={css.actions}>
                        <Checkbox checked={pushSetUpstream} onChange={setPushSetUpstream} label={t('pushSetUpstream')} />
                        <Checkbox checked={pushForceWithLease} onChange={setPushForceWithLease} label={t('pushForceWithLease')} />
                        <Checkbox checked={pushTags} onChange={setPushTags} label={t('pushTags')} />
                      </div>

                      <div className={css.actions}>
                        <Button
                          variant="primary"
                          disabled={pushing || !localStatus.hostMatches || localStatus.detached}
                          onClick={() => { void submitPush() }}
                        >
                          {pushing ? t('pushSubmitting') : t('pushSubmit')}
                        </Button>
                      </div>
                    </>
                  )}
                </div>

                {localStatus?.isGitRepo && localStatus.hostMatches && (
                  <div className={css.card}>
                    <h3>{t('tagSectionTitle')}</h3>
                    <div className={css.toolbar}>
                      <Input
                        className={css.inputGrow ?? ''}
                        value={tagNameInput}
                        placeholder={t('tagNamePlaceholder')}
                        aria-label={t('tagNameLabel')}
                        onChange={(event) => { setTagNameInput(event.target.value) }}
                      />
                      <Input
                        className={css.inputGrow ?? ''}
                        value={tagMsgInput}
                        placeholder={t('tagMessagePlaceholder')}
                        aria-label={t('tagMessageLabel')}
                        onChange={(event) => { setTagMsgInput(event.target.value) }}
                      />
                      <Button
                        variant="outline"
                        disabled={tagging || !tagNameInput.trim()}
                        onClick={() => { void submitTag() }}
                      >
                        {t('tagSubmit')}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {tab === 'releases' && (
              <div id="github-panel-releases" role="tabpanel" aria-labelledby="github-tab-releases" className={css.list}>
                <form
                  className={css.toolbar}
                  onSubmit={(event) => {
                    event.preventDefault()
                    void loadReleasesFor(releaseRepoInput)
                  }}
                >
                  <Input
                    className={css.toolbarSearch ?? ''}
                    value={releaseRepoInput}
                    placeholder={t('releaseRepoPlaceholder')}
                    aria-label={t('releaseRepoLabel')}
                    onChange={(event) => { setReleaseRepoInput(event.target.value) }}
                  />
                  <Button type="submit" variant="outline" size="sm" disabled={releasesLoading || !releaseRepoInput.includes('/')}>
                    {t('releaseLoad')}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!releaseRepoInput.includes('/')}
                    onClick={() => { setReleaseModalOpen(true) }}
                  >
                    {t('releaseNew')}
                  </Button>
                </form>

                {releaseNotice && (
                  <div className={releaseNotice.kind === 'err' ? css.bannerError : css.bannerSuccess} role="status">
                    {releaseNotice.text}
                  </div>
                )}

                {releasesLoading && <p className={css.muted}>{t('releaseLoading')}</p>}
                {!releasesLoading && releases.length === 0 && <p className={css.muted}>{t('releaseEmpty')}</p>}

                {releases.map(rel => (
                  <div key={rel.id} className={css.repoCard}>
                    <div className={css.repoMain}>
                      <div className={css.repoTitleRow}>
                        <span className={css.repoName}>{rel.name || rel.tagName}</span>
                        <Tag tone="neutral">{rel.tagName}</Tag>
                        {rel.draft && <Tag tone="warning">{t('releaseDraft')}</Tag>}
                        {rel.prerelease && <Tag tone="info">{t('releasePrerelease')}</Tag>}
                      </div>
                      {rel.body && <p className={css.muted}>{rel.body.slice(0, 220)}</p>}
                      <div className={css.metaRow}>
                        <span>{t('releaseAssetsCount', { count: rel.assets.length })}</span>
                        {rel.publishedAt && <span>{rel.publishedAt}</span>}
                      </div>
                    </div>
                    <div className={css.actions}>
                      <Button variant="ghost" size="sm" onClick={() => { openExternal(rel.htmlUrl) }}>
                        {t('repoOpenBrowser')}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <Modal
        open={cloneTarget !== null}
        onClose={() => { if (!cloning) setCloneTarget(null) }}
        title={cloneTarget ? t('cloneModalTitle', { repo: cloneTarget.fullName }) : ''}
        closeLabel={t('closeDialog')}
        footer={(
          <div className={css.modalFooter}>
            <Button variant="ghost" disabled={cloning} onClick={() => { setCloneTarget(null) }}>
              {t('cancelAuth')}
            </Button>
            <Button variant="primary" disabled={cloning || !cloneParentDir.trim()} onClick={() => { void submitClone() }}>
              {cloning ? t('cloneSubmitting') : t('cloneSubmit')}
            </Button>
          </div>
        )}
      >
        <div className={css.modalBody}>
          <div className={css.field}>
            <label htmlFor="github-clone-parent">{t('cloneParentLabel')}</label>
            <div className={css.inputWithButton}>
              <Input
                id="github-clone-parent"
                className={css.inputGrow ?? ''}
                value={cloneParentDir}
                placeholder={t('cloneParentPlaceholder')}
                onChange={(event) => { setCloneParentDir(event.target.value) }}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void pickDirectory().then((picked) => {
                    if (picked) setCloneParentDir(picked)
                  })
                }}
              >
                {t('clonePickFolder')}
              </Button>
            </div>
          </div>
          <div className={css.field}>
            <label htmlFor="github-clone-dir">{t('cloneDirNameLabel')}</label>
            <Input
              id="github-clone-dir"
              value={cloneDirName}
              onChange={(event) => { setCloneDirName(event.target.value) }}
            />
          </div>
          <div className={css.field}>
            <label htmlFor="github-clone-branch">{t('cloneBranchLabel')}</label>
            <Input
              id="github-clone-branch"
              value={cloneBranch}
              onChange={(event) => { setCloneBranch(event.target.value) }}
            />
          </div>
          <Checkbox
            checked={cloneRegisterWs}
            onChange={setCloneRegisterWs}
            label={t('cloneRegisterWorkspace')}
          />
        </div>
      </Modal>

      <Modal
        open={releaseModalOpen}
        onClose={() => { if (!publishingRelease) setReleaseModalOpen(false) }}
        title={t('releaseModalTitle', { repo: releaseRepoInput })}
        closeLabel={t('closeDialog')}
        footer={(
          <div className={css.modalFooter}>
            <Button variant="ghost" disabled={publishingRelease} onClick={() => { setReleaseModalOpen(false) }}>
              {t('cancelAuth')}
            </Button>
            <Button
              variant="primary"
              disabled={publishingRelease || !relTag.trim()}
              onClick={() => { void submitRelease() }}
            >
              {publishingRelease ? t('releaseSubmitting') : t('releaseSubmit')}
            </Button>
          </div>
        )}
      >
        <div className={css.modalBody}>
          <div className={css.field}>
            <label htmlFor="github-rel-tag">{t('releaseTagLabel')}</label>
            <Input
              id="github-rel-tag"
              value={relTag}
              placeholder={t('releaseTagPlaceholder')}
              onChange={(event) => { setRelTag(event.target.value) }}
            />
          </div>
          <div className={css.field}>
            <label htmlFor="github-rel-target">{t('releaseTargetLabel')}</label>
            <Input
              id="github-rel-target"
              value={relTarget}
              placeholder={t('releaseTargetPlaceholder')}
              onChange={(event) => { setRelTarget(event.target.value) }}
            />
          </div>
          <div className={css.field}>
            <label htmlFor="github-rel-name">{t('releaseNameLabel')}</label>
            <Input
              id="github-rel-name"
              value={relName}
              placeholder={t('releaseNamePlaceholder')}
              onChange={(event) => { setRelName(event.target.value) }}
            />
          </div>
          <div className={css.field}>
            <div className={css.header}>
              <label htmlFor="github-rel-body">{t('releaseBodyLabel')}</label>
              <Button
                variant="outline"
                size="sm"
                disabled={generatingNotes || !relTag.trim()}
                onClick={() => { void handleGenerateNotes() }}
              >
                {generatingNotes ? t('releaseGenerating') : t('releaseGenerateNotes')}
              </Button>
            </div>
            <textarea
              id="github-rel-body"
              className={css.textarea}
              value={relBody}
              placeholder={t('releaseBodyPlaceholder')}
              onChange={(event) => { setRelBody(event.target.value) }}
            />
          </div>
          <div className={css.field}>
            <label htmlFor="github-rel-assets">{t('releaseAssetPathsLabel')}</label>
            <textarea
              id="github-rel-assets"
              className={css.textarea}
              style={{ minHeight: 68 }}
              value={relAssets}
              placeholder={t('releaseAssetPathsPlaceholder')}
              onChange={(event) => { setRelAssets(event.target.value) }}
            />
          </div>
          <div className={css.actions}>
            <Checkbox checked={relDraft} onChange={setRelDraft} label={t('releaseDraftOption')} />
            <Checkbox checked={relPrerelease} onChange={setRelPrerelease} label={t('releasePrereleaseOption')} />
          </div>
        </div>
      </Modal>
    </div>
  )
}
