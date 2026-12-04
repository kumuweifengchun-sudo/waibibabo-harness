# User Credentials

English | [中文](credentials.zh.md)

The credential seam of [dsh-credentials](../../packages/credentials/credentials) keeps secrets out of configuration: settings sections and `cordis.yml` entries carry *references* (environment-variable names), providers such as [dsh-credentials-local](../../packages/credentials/credentials-local) own the values, and consumers resolve a reference once per operation — the LLM adapters resolve once per model request, so a rotated credential reaches the very next request without any restart. One seam-wide rule binds every provider: an empty stored value is absent everywhere.

Source: [`packages/credentials/credentials/src/index.ts`](../../packages/credentials/credentials/src/index.ts)

The DeepSeek account grant is one such record; its sign-in, request credentials, and Platform session are documented in [account.md](account.md).

## Identity

The desktop provider's `PlatformResult<T>` carries a display-safe value or an account failure category. `GatewayId`, `PaymentOrderId`, `SubscriptionPlanId`, `InvoiceId`, `InvoiceFileId`, `ImageOutputId`, `ImageReferenceId`, and `InvoiceRequestKey` are distinct branded strings. `GatewayView` lists administrator-advertised inference origins and the saved selection; account requests keep the configured OAuth origin. `ImageRequest` selects an authorized group independently of the chat group and optionally carries `ImageReference` files for editing, while `ImageResult` contains bounded image URLs or bytes. `AccountView.imageUploadLimits` exposes the Host-configured `ImageUploadLimits` for reference count and combined decoded bytes. `CheckoutView`, `OrderRequest`, `PaymentLaunch`, `PaymentOrder`, `OrderPage`, and `SubscriptionView` describe platform-owned prices, payment targets, orders and current subscriptions. `InvoiceRequest` carries application fields, evidence, an edit version and a stable retry key; `InvoiceView`, `InvoicePage`, `InvoiceQuote`, and `PlatformFile` expose owned applications, amounts and validated attachments. `PlatformPageQuery` never accepts a user id. Mutation failures with unknown outcomes are not retried automatically.

The [Sub2API account provider](../../packages/credentials/sub2api-account/README.md) owns desktop platform login and group-scoped inference leases. Its `Sub2apiGroupId` and `Sub2apiUserId` are branded string identifiers. Its display-safe `AccountView` carries login progress, account details, available groups, selected models, usage, and a localized failure category; tokens stay in the Host credential store.

`ModelProtocolChoice` selects automatic routing or an explicit Responses, Messages, Chat Completions, or Gemini protocol for one group/model pair. `ModelTransport` selects `sse` or `websocket` for a Responses model; `ModelProtocolView.transport` is null for other protocols. `ModelLimits` supplies context, input and output budgets as account defaults or group/model overrides; absent overrides inherit the defaults. `UsageQuery` carries pagination, an inclusive local-date range of at most 90 days, timezone, model, group and stream filters; identity comes only from the stored grant. `UsageResult` returns display-safe records and server-calculated totals or a localized failure category; unavailable totals leave the records visible with a separate statistics error. The Host strips credentials and administrator fields, and the client drops retained records when the account changes. See the [account package](../../packages/credentials/sub2api-account/README.md) for persistence and endpoint requirements.

A reference names one credential as a POSIX-style environment-variable name. The brand prevents callers from mixing credential references with other strings passed between packages or processes; construction validates the shell-identifier syntax.

```ts type-equiv
/** Nominal reference to one credential: a POSIX-style environment-variable name. */
type CredentialRef = Branded<'CredentialRef'>
```

<a id="resolution"></a>
## Resolution

`resolve(ref)` returns the value with the provider-defined source layer that supplied it, or `undefined` while unconfigured. Consumers re-resolve at each operation and never cache across operations — that per-operation read is the hot-update mechanism.

```ts type-equiv
/** One resolved credential value and the source layer that supplied it. */
interface ResolvedCredential {
  /** The non-empty secret value. */
  value: string
  /** Provider-defined source layer id (the local provider uses `env`, `file`, `project-env`, and `user-env`). */
  source: string
}
```

## Description

`describe(ref)` answers configuration surfaces without ever exposing a value: whether the reference resolves, from which layer, and whether `set` would currently succeed. The optional `masked` field carries a provider-generated preview without the full credential. The local provider ranks its managed file above the launch environment, so saving a value always creates the effective writable layer; removing it reveals the launch environment or `.env` fallback again.

```ts type-equiv
/**
 * Configuration facts and an optional provider-masked preview for one
 * reference. The full credential is never part of this view.
 */
interface CredentialInfo {
  /** Whether resolving the reference would currently return a value. */
  configured: boolean
  /** Source layer currently supplying the value; absent while unconfigured. */
  source?: string
  /** Whether the active provider can write this reference. */
  writable: boolean
  /** Provider-generated masked preview of a stored value; never the full value. */
  masked?: string
}
```

## Change commits

`credentials/reference-updated (ref)` fires after a committed change to a provider-managed source — a `set`, an `unset`, or an external edit observed in storage. Ambient process-environment changes are not observable and never emit. Consumers do not need the event (they re-resolve per operation); it exists for configuration surfaces refreshing a "configured" badge.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxauthorization--authorizationservice"></a>

### `ctx.authorization` — `AuthorizationService`

`ctx.authorization`: a registry of credential-obtaining flows, one attempt at a time per key.

```ts cordis-catalog
/**
 * Offer a way to obtain one credential. One flow per key: two plugins
 * claiming the same key would each write a record in their own format, and
 * whichever ran last would leave the other reading a payload it cannot parse.
 *
 * @param flow - the key it writes, its label, its methods, and its runner.
 * @returns Disposer that withdraws this flow.
 * @throws {AuthorizationError} code `DUPLICATE_FLOW` when the key is already claimed.
 */
registerFlow(flow: AuthorizationFlow): () => void

/**
 * Every registered flow, for a surface listing what can be authorized.
 * @returns one entry per flow, in registration order.
 */
list(): readonly AuthorizationEntry[]

/**
 * One registered flow.
 * @param key - the credential record to ask about.
 * @returns the entry, or undefined when no flow claims that key.
 */
describe(key: CredentialKey): AuthorizationEntry | undefined

/**
 * Withdraw the attempt running for a key, if any. Separate from the
 * request's own signal because a request/response transport answers a Cancel
 * button on a second call, with no handle on the first one's signal.
 * @param key - the credential record whose attempt should stop.
 */
cancel(key: CredentialKey): void

/**
 * Run one attempt to authorize a key, and report how it ended.
 *
 * One attempt per key at a time. A second caller is refused rather than
 * joined: the two would be prompting different humans through the same flow,
 * and the second would answer questions the first was asked.
 *
 * @param request - the key, the method, the surface, and the cancel signal.
 * @returns `authorized` once the flow's record is committed during this
 *   attempt and observed, or `cancelled` when the human declined or the
 *   caller withdrew.
 * @throws {AuthorizationError} code `NO_FLOW` when nothing claims the key,
 *   `UNKNOWN_METHOD` when the named method is not one the flow offers,
 *   `ALREADY_IN_FLIGHT` when an attempt is already running for the key, or
 *   `NOT_COMMITTED` when the flow resolved without committing a record
 *   during the attempt.
 */
async begin(request: AuthorizationRequest): Promise<AuthorizationOutcome>
```

Source: [`packages/credentials/authorization/src/index.ts`](../../packages/credentials/authorization/src/index.ts)

<a id="ctxcredentials--credentialprovider-abstract-seam"></a>

### `ctx.credentials` — `CredentialProvider` (abstract seam)

Abstract credential service over two key spaces that answer two questions.

A CredentialRef answers "what is behind this environment-variable name": the provider-managed store first, then ambient fallbacks such as the process environment and `.env` files. One seam-wide rule binds that half: an empty stored value is absent everywhere — `resolve` skips it, `describe` reports it unconfigured — so a blank never masquerades as a configured secret.

A CredentialKey answers "what credential does this plugin hold for this id". Nothing can layer here — an authorization grant has no environment to be read from — so presence of the record is the whole fact, and modifyRecord is the only write path because a correct write depends on the current value (a token refresh is read-decide-replace under one lock).

```ts cordis-catalog
/**
 * Resolve one reference to its current value. Resolution is per call:
 * consumers re-resolve at each operation and must not cache across
 * operations — that per-operation read is what makes a changed credential
 * reach the next operation without a restart.
 * @param ref - the reference to resolve.
 * @returns the value and its source, or `undefined` while unconfigured.
 */
abstract resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined>

/**
 * Describe one reference for configuration surfaces without exposing the
 * full value.
 * @param ref - the reference to describe.
 * @returns configured state, supplying source, writability, and optional masked preview.
 */
abstract describe(ref: CredentialRef): Promise<CredentialInfo>

/**
 * Durably store one value in the provider-managed writable source. The stored
 * value takes precedence over ambient fallbacks, and empty values are
 * rejected (use {@link unset}).
 * @param ref - the reference to store.
 * @param value - the non-empty secret value.
 */
abstract set(ref: CredentialRef, value: string): Promise<void>

/**
 * Remove one reference from the provider-managed writable source; removing
 * an absent reference is a no-op. Ambient fallback layers may become
 * effective again after removal.
 * @param ref - the reference to remove.
 */
abstract unset(ref: CredentialRef): Promise<void>

/**
 * Read one stored record. The value is returned as its owner wrote it; a
 * {@link GrantRecord} payload is not interpreted on the way out.
 * @param key - the record to read.
 * @returns the record, or `undefined` while none is stored.
 */
abstract readRecord(key: CredentialKey): Promise<CredentialRecord | undefined>

/**
 * Describe one record for configuration surfaces without exposing its value.
 * @param key - the record to describe.
 * @returns presence, discriminant, and writability.
 */
abstract describeRecord(key: CredentialKey): Promise<CredentialRecordInfo>

/**
 * Enumerate every stored record's address and tag. Unlike the reference
 * half, which has no enumeration because configuration surfaces learn which
 * references exist from settings schemas, records have no such discovery
 * path: a surface that cannot list them cannot show what a user is
 * authorized for, nor find an orphan left by an uninstalled plugin.
 * @returns every stored record, values excluded.
 */
abstract listRecords(): Promise<readonly CredentialRecordEntry[]>

/**
 * Serialized read-modify-write over one record — the only write path.
 * `mutate` sees the record as it stands at the moment the write is
 * exclusive, and returning `undefined` leaves the entry untouched. Exclusion
 * holds across processes where the backing store supports it, which is what
 * makes a token refresh safe: two processes rotating one refresh token
 * concurrently would otherwise lose whichever wrote first.
 * @param key - the record to modify.
 * @param mutate - receives the current record and returns its replacement, or `undefined` to leave it.
 * @returns the record after the write, or the current one when `mutate` declined.
 */
abstract modifyRecord( key: CredentialKey, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>, ): Promise<CredentialRecord | undefined>

/**
 * Remove one record; removing an absent record is a no-op.
 * @param key - the record to remove.
 */
abstract deleteRecord(key: CredentialKey): Promise<void>
```

Source: [`packages/credentials/credentials/src/index.ts`](../../packages/credentials/credentials/src/index.ts)

<a id="ctxcredentialscontroller--credentialscontroller"></a>

### `ctx.credentialsController` — `CredentialsController`

Host service backing the generated `ctx.remote.credentials` namespace. It carries every wire obligation the credential seam itself does not: the batch fan-out bound, the field-by-field view projection, the reference-grammar guard, and the refusal mapping. Full secret values cross in one direction only — no method here returns one.

```ts cordis-catalog
/**
 * Describe several references for one configuration surface. Batched because
 * a settings page describes every reference its rows name at once, and one
 * round trip keeps those rows from settling separately.
 * @param refs - reference names, at most {@link MAX_DESCRIBE_REFS}; a name outside the grammar
 *   rejects the whole call as `gateway/bad-request`.
 * @returns one view per requested name, keyed by that name.
 * @throws RemoteError when the request is invalid or no credential provider is mounted.
 */
@Remote async describe(refs: string[]): Promise<Record<string, CredentialInfo>>

/**
 * Store one value from a configuration surface. The value crosses the wire in
 * this direction only: no read path returns it.
 * @param ref - reference name to store under.
 * @param value - the non-empty secret value.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote async set(ref: string, value: string): Promise<void>

/**
 * Remove one reference from a configuration surface.
 * @param ref - reference name to remove.
 * @throws RemoteError when the request is invalid, no provider is mounted, or the provider refuses the write.
 */
@Remote async unset(ref: string): Promise<void>
```

Source: [`packages/api/settings-controller/src/credentials.ts`](../../packages/api/settings-controller/src/credentials.ts)

<a id="ctxgithubaccount--githubaccount"></a>

### `ctx.githubAccount` — `GitHubAccount`

Host service managing GitHub OAuth Device Flow / PAT credentials, repository listing, controlled Git push/clone/tag, GitHub Releases publishing, and chat tools.

```ts cordis-catalog
/**
 * Return the current GitHub access token for trusted in-process Host consumers (never sent to browsers).
 * @returns access token when signed in, or `undefined`.
 */
getAccessToken(): string | undefined

/**
 * Return the GitHub host served by this instance.
 * @returns normalized GitHub hostname.
 */
getHost(): string

/**
 * Read the current display-safe GitHub account snapshot.
 * @returns current sanitized account state.
 */
@Remote async getState(): Promise<GitHubAccountView>

/**
 * Start a GitHub OAuth Device Flow sign-in challenge and poll for completion in the background.
 * @returns updated account view carrying `userCode` and `verificationUri`.
 */
@Remote async startDeviceFlow(): Promise<GitHubAccountView>

/**
 * Cancel an active Device Flow sign-in challenge.
 * @returns settled account view.
 */
@Remote async cancelSignIn(): Promise<GitHubAccountView>

/**
 * Sign in with a GitHub Personal Access Token after validating it against `/user`.
 * @param token - user-supplied GitHub Personal Access Token.
 * @returns updated account view.
 */
@Remote async signInWithToken(token: string): Promise<GitHubAccountView>

/**
 * Re-verify the stored token with GitHub and refresh profile metadata and scopes.
 * @returns updated account view.
 */
@Remote async refreshProfile(): Promise<GitHubAccountView>

/**
 * Sign out and delete the locally stored GitHub credential record.
 * @returns signed-out account view.
 */
@Remote async signOut(): Promise<GitHubAccountView>

/**
 * List repositories accessible to the signed-in GitHub account.
 * @param input - optional filter and pagination options.
 * @param signal - optional request cancellation signal.
 * @returns paginated repository list.
 */
@Remote async listRepositories( input: GitHubListReposInput, signal?: AbortSignal, ): Promise<GitHubResult<GitHubRepositoryPage>>

/**
 * List branches of one GitHub repository.
 * @param owner - repository owner login.
 * @param repo - repository name.
 * @param signal - optional cancellation signal.
 * @returns repository branches.
 */
@Remote async listBranches( owner: string, repo: string, signal?: AbortSignal, ): Promise<GitHubResult<readonly GitHubBranch[]>>

/**
 * Inspect a local Git checkout to determine its branch, GitHub remote, and unpushed commits.
 * @param repoDir - absolute directory path to inspect.
 * @param signal - optional cancellation signal.
 * @returns structured local Git checkout status.
 */
@Remote async inspectLocalRepo(repoDir: string, signal?: AbortSignal): Promise<GitHubResult<GitHubLocalRepoStatus>>

/**
 * Clone a GitHub repository into a local parent directory and optionally register it as a workspace.
 * @param input - clone parameters.
 * @param signal - optional cancellation signal.
 * @returns cloned local directory path and optional registered workspace id.
 */
@Remote async cloneRepository(input: GitHubCloneInput, signal?: AbortSignal): Promise<GitHubResult<GitHubCloneResult>>

/**
 * Push a local branch to an authorized GitHub remote using ephemeral OAuth credentials.
 * @param input - push options.
 * @param signal - optional cancellation signal.
 * @returns push result summary.
 */
@Remote async pushBranch(input: GitHubPushInput, signal?: AbortSignal): Promise<GitHubResult<GitHubPushResult>>

/**
 * Create a local Git tag and push it to an authorized GitHub remote.
 * @param input - tag creation options.
 * @param signal - optional cancellation signal.
 * @returns tag creation result.
 */
@Remote async createAndPushTag( input: GitHubCreateTagInput, signal?: AbortSignal, ): Promise<GitHubResult<GitHubCreateTagResult>>

/**
 * List recent releases for a GitHub repository.
 * @param owner - repository owner login.
 * @param repo - repository name.
 * @param signal - optional cancellation signal.
 * @returns recent releases list.
 */
@Remote async listReleases( owner: string, repo: string, signal?: AbortSignal, ): Promise<GitHubResult<readonly GitHubRelease[]>>

/**
 * Ask GitHub to auto-generate release notes for a tag and target branch/commit.
 * @param input - release-note generation options.
 * @param signal - optional cancellation signal.
 * @returns generated release name and Markdown body.
 */
@Remote async generateReleaseNotes( input: GitHubGenerateNotesInput, signal?: AbortSignal, ): Promise<GitHubResult<GitHubGeneratedNotes>>

/**
 * Create a GitHub release and optionally upload local build assets.
 * @param input - release metadata and optional local asset file paths.
 * @param signal - optional cancellation signal.
 * @returns created release and uploaded assets.
 */
@Remote async createRelease( input: GitHubCreateReleaseInput, signal?: AbortSignal, ): Promise<GitHubResult<GitHubCreateReleaseResult>>

/**
 * List GitHub Actions workflows configured in one repository.
 * @param owner - repository owner login.
 * @param repo - repository name.
 * @param signal - optional cancellation signal.
 * @returns list of workflows.
 */
@Remote async listWorkflows( owner: string, repo: string, signal?: AbortSignal, ): Promise<GitHubResult<readonly GitHubWorkflow[]>>

/**
 * Trigger a GitHub Actions `workflow_dispatch` event.
 * @param input - workflow id/file, git ref, and optional input parameters.
 * @param signal - optional cancellation signal.
 * @returns dispatch confirmation.
 */
@Remote async dispatchWorkflow( input: GitHubDispatchWorkflowInput, signal?: AbortSignal, ): Promise<GitHubResult<GitHubDispatchWorkflowResult>>

/**
 * List recent GitHub Actions workflow runs for a repository or workflow.
 * @param input - repository and optional filters.
 * @param signal - optional cancellation signal.
 * @returns recent workflow runs.
 */
@Remote async listWorkflowRuns( input: GitHubListWorkflowRunsInput, signal?: AbortSignal, ): Promise<GitHubResult<readonly GitHubWorkflowRun[]>>

/**
 * Inspect one workflow run along with its jobs, step statuses, and artifacts.
 * @param owner - repository owner login.
 * @param repo - repository name.
 * @param runId - numeric workflow run ID.
 * @param signal - optional cancellation signal.
 * @returns run detail including jobs and artifacts.
 */
@Remote async getWorkflowRunDetail( owner: string, repo: string, runId: number, signal?: AbortSignal, ): Promise<GitHubResult<GitHubWorkflowRunDetail>>

/**
 * Download a GitHub Actions artifact ZIP archive to disk and optionally extract its files.
 * @param input - repository, artifact id, output directory, and extract flag.
 * @param signal - optional cancellation signal.
 * @returns saved ZIP path and optional extracted file list.
 */
@Remote async downloadWorkflowArtifact( input: GitHubDownloadArtifactInput, signal?: AbortSignal, ): Promise<GitHubResult<GitHubDownloadArtifactResult>>

/**
 * Stream initial and subsequent sanitized GitHub account snapshots to connected clients.
 * @param signal - Remote subscription cancellation signal.
 * @returns async iterable of display-safe account snapshots.
 */
@Remote({ mode: 'stream' }) async *watch(signal: AbortSignal): AsyncIterable<GitHubAccountView>
```

Source: [`packages/credentials/github-account/src/index.ts`](../../packages/credentials/github-account/src/index.ts)

<a id="ctxsub2apiaccount--sub2apiaccount"></a>

### `ctx.sub2apiAccount` — `Sub2apiAccount`

Owns account credentials, browser attempts and the model routes they authorize.

```ts cordis-catalog
/** Enable or disable WSS image and video generation features (sidebar panels and chat tools).
 * @param features - Updated enablement flags persisted per device.
 * @returns updated account view reflecting the active media feature flags.
 */
@Remote setMediaFeatures(features: MediaFeaturesView): Promise<AccountView>

/** Save the device's account connection independently of model routes and login credentials.
 * @param origin - A configured account origin, or null for automatic detection.
 * @returns updated routing state; an unavailable manual selection stays saved for explicit repair.
 */
@Remote setAccountOrigin(origin: string | null): Promise<AccountView>

/**
 * Issue a short-lived update-only session for the Electron main process; never exposed on Remote RPC.
 * @param signal - Optional cancellation signal for the platform exchange.
 * @returns Active platform origin and scoped update token, or null when signed out.
 */
async issueUpdateSession(signal?: AbortSignal): Promise<DesktopUpdateAuthSession | null>

/** Read account state and restore available models after a Host restart.
 * @returns display-safe account state; query failures retain the stored login.
 */
@Remote getState(): Promise<AccountView>

/** Refresh profile, allowed groups, account usage and the selected model catalog.
 * @returns updated state, retaining previous details on transient failure.
 */
@Remote refresh(): Promise<AccountView>

/** Select one server-authorized group for inspection and overrides in settings without withdrawing other groups.
 * @param groupId - group from the current account snapshot.
 * @returns state after switching the inspected group.
 */
@Remote selectGroup(groupId: Sub2apiGroupId): Promise<AccountView>

/** Show or hide one authorized group in conversation model pickers while keeping its settings editable.
 * @param groupId - Group from the current account snapshot.
 * @param visible - Whether models of this group appear in conversation pickers.
 * @returns updated account state after re-registering visible providers.
 */
@Remote setGroupVisibility(groupId: Sub2apiGroupId, visible: boolean): Promise<AccountView>

/** Set or remove the protocol override for a model in the current account's selected group.
 * @param groupId - Group shown when the client rendered the control.
 * @param model - Exact id from the current group's model catalog.
 * @param protocol - Selected wire protocol, or auto to remove the override.
 * @returns state after durable storage and model registration; already prepared requests keep their original protocol.
 */
@Remote setModelProtocol(groupId: Sub2apiGroupId, model: string, protocol: ModelProtocolChoice): Promise<AccountView>

/** Save the Responses transport for a model in the selected group.
 * @param groupId - Group shown when the client rendered the control.
 * @param model - Exact id of a current-group model using Responses.
 * @param transport - HTTP streaming or WebSocket with safe HTTP fallback.
 * @returns state after persistence; subsequent requests use the selection and active requests may finish.
 */
@Remote setModelTransport(groupId: Sub2apiGroupId, model: string, transport: ModelTransport): Promise<AccountView>

/** Save or reset the fallback allocation inherited by models without family, group, or model capacities.
 * @param limits - Context budget and disjoint input/output caps, or null to restore deployment defaults.
 * @returns account state after persistence and model-registration refresh.
 */
@Remote setModelLimits(limits: ModelLimits | null): Promise<AccountView>

/** Set a group-wide allocation or restore automatic per-model capacities for one group.
 * @param groupId - Group from the current account snapshot.
 * @param limits - Explicit budgets shared by unoverridden models in this group, or null for automatic matching.
 * @returns account state after saving and refreshing model metadata.
 */
@Remote setGroupLimitOverride(groupId: Sub2apiGroupId, limits: ModelLimits | null): Promise<AccountView>

/** Set an individual allocation or restore inheritance for one current-group model.
 * @param groupId - Group shown when the client rendered the control.
 * @param model - Exact model id from that group's catalog.
 * @param limits - Explicit budgets, or null to inherit the account defaults.
 * @returns account state after saving and refreshing model metadata.
 */
@Remote setModelLimitOverride(groupId: Sub2apiGroupId, model: string, limits: ModelLimits | null): Promise<AccountView>

/** Read advertised inference addresses and routing choices, independently of the account connection.
 * @param signal - Request cancellation.
 * @returns available gateways and the saved selection.
 */
@Remote getGateways(signal?: AbortSignal): Promise<PlatformResult<GatewayView>>

/** Save an administrator-advertised inference address for subsequent model and image requests.
 * @param id - Address id from the latest platform list, or null to detect an inference route automatically.
 * @param allowInsecure - Explicit acknowledgement that HTTP sends inference keys and prompts without encryption.
 * @returns current addresses after durable selection and model refresh.
 */
@Remote setGateway(id: GatewayId | null, allowInsecure: boolean): Promise<PlatformResult<GatewayView>>

/** List an image group's models independently of the conversation group.
 * @param groupId - An image-enabled group belonging to the current account.
 * @param signal - Client cancellation.
 * @returns model ids advertised for this group's inference credential.
 */
@Remote getImageModels(groupId: Sub2apiGroupId, signal?: AbortSignal): Promise<PlatformResult<readonly string[]>>

/** Generate images through one authorized group without changing the conversation model.
 * @param input - Explicit user prompt, image options and optional reference files for image editing.
 * @param signal - User cancellation; cancellation does not reverse possible upstream billing.
 * @returns image previews or an explicit failure, with no automatic request replay.
 */
@Remote generateImages(input: ImageRequest, signal?: AbortSignal): Promise<PlatformResult<ImageResult>>

/** Read native checkout prices, subscription plans and method availability.
 * @param signal - Client cancellation.
 * @returns platform checkout data without provider secrets.
 */
@Remote getCheckout(signal?: AbortSignal): Promise<PlatformResult<CheckoutView>>

/** Read subscription status and remaining-period progress for the current account.
 * @param signal - Client cancellation.
 * @returns user-owned subscriptions.
 */
@Remote getSubscriptions(signal?: AbortSignal): Promise<PlatformResult<readonly SubscriptionView[]>>

/** Create one order after the user selects a recharge amount or subscription.
 * @param input - Explicit purchase selection.
 * @returns order amounts and a payment page or QR code; uncertain results must be checked in order history.
 */
@Remote createOrder(input: OrderRequest): Promise<PlatformResult<PaymentLaunch>>

/** Read only the current account's payment orders.
 * @param query - Bounded pagination and status.
 * @param signal - Client cancellation.
 * @returns user-owned orders and totals.
 */
@Remote getOrders(query: PlatformPageQuery, signal?: AbortSignal): Promise<PlatformResult<OrderPage>>

/** Refresh one order and optionally ask its provider to verify payment.
 * @param id - Owned order identifier.
 * @param verify - Query the payment provider through the platform.
 * @param ledger - Explicitly request Alipay reconciliation for an owned Alipay order.
 * @returns authoritative order state; a browser return alone never marks payment successful.
 */
@Remote getOrder(id: PaymentOrderId, verify: boolean, ledger?: boolean): Promise<PlatformResult<PaymentOrder>>

/** Cancel an owned pending payment order through the platform's existing rules.
 * @param id - Owned order identifier.
 * @returns acknowledgement only after the platform confirms cancellation.
 */
@Remote cancelOrder(id: PaymentOrderId): Promise<PlatformResult<null>>

/** Price a split recharge before creating a batch.
 * @param amountCents - Requested balance recharge in minor currency units.
 * @param channel - Selected Alipay channel.
 * @returns a server quote with no order created.
 */
@Remote quoteRechargeBatch(amountCents: number, channel: PaymentChannelId): Promise<PlatformResult<RechargeOffer>>

/** Read the current account's recent recharge batches.
 * @param before - Optional exclusive cursor.
 * @param signal - Client cancellation.
 * @returns the most recent owned batches before the cursor.
 */
@Remote getRechargeBatches(before?: RechargeBatchId, signal?: AbortSignal): Promise<PlatformResult<readonly RechargeBatch[]>>

/** Read or update an owned recharge batch.
 * @param action - Explicit operation for an owned recharge batch.
 * @returns current progress. Confirmation retries reuse the same request key.
 */
@Remote updateRechargeBatch(action: RechargeBatchAction): Promise<PlatformResult<RechargeBatch>>

/** List user-owned invoice applications.
 * @param query - Pagination and status.
 * @param signal - Client cancellation.
 * @returns invoice summaries and attachment metadata.
 */
@Remote getInvoices(query: PlatformPageQuery, signal?: AbortSignal): Promise<PlatformResult<InvoicePage>>

/** Read one owned invoice, including current version and issued files.
 * @param id - Invoice id from the account's list.
 * @returns the current application.
 */
@Remote getInvoice(id: InvoiceId): Promise<PlatformResult<InvoiceView>>

/** Calculate invoice fees on the server before submitting evidence.
 * @param paymentAmount - Actual payment amount in CNY.
 * @returns server-calculated amounts in integer cents.
 */
@Remote quoteInvoice(paymentAmount: string): Promise<PlatformResult<InvoiceQuote>>

/** Submit or edit an application with the website's evidence and version checks.
 * @param input - Fields, screenshots and stable retry key.
 * @returns the saved application; uncertain retries must retain the same key and fields.
 */
@Remote saveInvoice(input: InvoiceRequest): Promise<PlatformResult<InvoiceView>>

/** Download a file from the latest owned invoice without exposing authentication headers.
 * @param id - Invoice identifier.
 * @param fileId - File identifier present in that invoice.
 * @returns verified PNG, JPEG or PDF content for a user-initiated save.
 */
@Remote getInvoiceFile(id: InvoiceId, fileId: InvoiceFileId): Promise<PlatformResult<PlatformFile>>

/** Query the signed-in user's platform usage records and totals for identical filters.
 * @param query - Date range, model, group, request mode and pagination; user identity always comes from the stored grant.
 * @param signal - Cancellation owned by the requesting client view.
 * @returns display-safe usage or an explicit query failure; no request bodies or credentials are retained.
 */
@Remote async getUsage(query: UsageQuery, signal?: AbortSignal): Promise<UsageResult>

/** Read the platform's public registration settings.
 * @returns Enabled signup fields, agreement links and verification requirements.
 */
@Remote getRegistrationOptions(): Promise<PlatformResult<RegistrationOptions>>

/** Send an email verification code for the current signup attempt.
 * @param id - Form attempt identifier, reused on resend.
 * @param email - Email address being registered.
 * @param code - Platform registration code.
 * @returns platform resend delay in seconds.
 */
@Remote sendRegistrationCode(id: RegistrationId, email: string, code: string): Promise<PlatformResult<number>>

/** Create a platform account from the native signup form.
 * @param input - Confirmed email registration fields.
 * @returns Confirmation after the platform creates the account.
 */
@Remote registerAccount(input: RegistrationInput): Promise<PlatformResult<null>>

/** Start system-browser authorization with a loopback callback and PKCE.
 * @returns the platform authorization URL and pending account state.
 */
@Remote startSignIn(): Promise<AccountView>

/** Verify platform credentials without persisting the password or browser session.
 * @param email - existing platform email account.
 * @param password - password used only for the current authentication request.
 * @returns signed-in, two-factor-required, or failed state.
 */
@Remote signInWithPassword(email: string, password: string): Promise<AccountView>

/** Complete the current password login's platform two-factor challenge.
 * @param code - six-digit authenticator code.
 * @returns signed-in state or a retryable two-factor failure.
 */
@Remote finishTwoFactor(code: string): Promise<AccountView>

/** Cancel a pending authorization; an admitted credential commit finishes first.
 * @returns settled account state, excluding late callbacks.
 */
@Remote async cancelSignIn(): Promise<AccountView>

/** Remove local login and revoke the device grant and associated inference leases.
 * @returns signed-out state; a remote cleanup failure remains visible.
 */
@Remote async signOut(): Promise<AccountView>

/** Observe initial state and later committed account changes.
 * @param signal - Remote subscription lifetime; ending it does not cancel login.
 * @returns sanitized snapshots with no passwords, tokens or API keys.
 */
@Remote({ mode: 'stream' }) async *watch(signal: AbortSignal): AsyncIterable<AccountView>
```

Types: [AccountView](account.md)

Source: [`packages/credentials/sub2api-account/src/index.ts`](../../packages/credentials/sub2api-account/src/index.ts)

<a id="ctxsub2apimedia--sub2apimedia"></a>

### `ctx.sub2apiMedia` — `Sub2apiMedia`

Only receipts issued under the current grant can be queried, including after a Host restart.

```ts cordis-catalog
/** List H3 models for the selected video group.
 * @param group - Video-enabled group.
 * @param signal - Client cancellation.
 * @returns known H3 models in the group's catalog.
 */
@Remote videoModels(group: Sub2apiGroupId, signal?: AbortSignal): Promise<PlatformResult<readonly string[]>>

/** Submit an image or video task once and retain its receipt under the current grant.
 * @param input - Media type and generation settings.
 * @returns the accepted task and its local persistence state.
 */
@Remote submit(input: MediaSubmission): Promise<PlatformResult<MediaReceipt>>

/** Submit an image or video task on behalf of an agent tool without contending with the UI panel lock.
 * @param input - Media type and generation settings.
 * @param signal - Cooperative cancellation for the submission request.
 * @returns the accepted task and its local persistence state.
 */
submitForTool(input: MediaSubmission, signal?: AbortSignal): Promise<PlatformResult<MediaReceipt>>

/** Read task history without querying a gateway.
 * @returns receipts retained under the current desktop grant.
 */
@Remote list(): Promise<PlatformResult<readonly MediaTask[]>>

/** Query a retained task with its original group lease.
 * @param key - Local receipt from this grant.
 * @param signal - Client cancellation.
 * @returns current gateway status and completed media URLs.
 */
@Remote poll(key: MediaTaskKey, signal?: AbortSignal): Promise<PlatformResult<MediaProgress>>

/** Remove the local receipt. The gateway task continues independently.
 * @param key - Local receipt to forget.
 * @returns a success result after removal.
 */
@Remote forget(key: MediaTaskKey): Promise<PlatformResult<null>>
```

Source: [`packages/credentials/sub2api-account/src/media-service.ts`](../../packages/credentials/sub2api-account/src/media-service.ts)

<a id="authorization-events"></a>

### `authorization/*` events

<a id="authorizationsettled--emit"></a>

#### `authorization/settled` — emit

One authorization attempt has finished and released its key. Fires for every terminal outcome, failures included, so a surface watching a key it did not start (a second browser tab) learns the attempt is over.

```ts cordis-catalog
/**
 * One authorization attempt has finished and released its key. Fires for
 * every terminal outcome, failures included, so a surface watching a key it
 * did not start (a second browser tab) learns the attempt is over.
 * @mode emit
 * @param key - the credential record the finished attempt was authorizing.
 * @param settlement - how it ended, including the `failed` case its caller sees as a thrown error.
 */
'authorization/settled'(key: CredentialKey, settlement: AuthorizationSettlement): void
```

Source: [`packages/credentials/authorization/src/index.ts`](../../packages/credentials/authorization/src/index.ts)

<a id="credentials-events"></a>

### `credentials/*` events

<a id="credentialsrecord-updated--emit"></a>

#### `credentials/record-updated` — emit

Committed change to a stored credential record: a `modifyRecord` that wrote, a `deleteRecord` that removed, or an external edit observed in storage. Separate from `credentials/reference-updated` because the two key grammars are disjoint — a listener that received both on one event could not tell which space a subject belongs to. Listener failures are contained on the same terms as `credentials/reference-updated`.

```ts cordis-catalog
/**
 * Committed change to a stored credential record: a `modifyRecord` that
 * wrote, a `deleteRecord` that removed, or an external edit observed in
 * storage. Separate from `credentials/reference-updated` because the two key
 * grammars are disjoint — a listener that received both on one event could
 * not tell which space a subject belongs to. Listener failures are
 * contained on the same terms as `credentials/reference-updated`.
 * @param key - the record whose stored value changed.
 * @mode emit
 */
'credentials/record-updated'(key: CredentialKey): void
```

Source: [`packages/credentials/credentials/src/types.ts`](../../packages/credentials/credentials/src/types.ts)

<a id="credentialsreference-updated--emit"></a>

#### `credentials/reference-updated` — emit

Committed change to a provider-managed credential source: a `set`, an `unset`, or an external edit observed in storage. Ambient process-environment changes are not observable and never emit. Listener failures are contained and logged — a sync throw and an async rejection alike — without changing the committed operation's outcome.

```ts cordis-catalog
/**
 * Committed change to a provider-managed credential source: a `set`, an
 * `unset`, or an external edit observed in storage. Ambient
 * process-environment changes are not observable and never emit. Listener
 * failures are contained and logged — a sync throw and an async rejection
 * alike — without changing the committed operation's outcome.
 * @param ref - the reference whose stored value changed.
 * @mode emit
 */
'credentials/reference-updated'(ref: CredentialRef): void
```

Source: [`packages/credentials/credentials/src/types.ts`](../../packages/credentials/credentials/src/types.ts)
<!-- END GENERATED cordis-surface -->
