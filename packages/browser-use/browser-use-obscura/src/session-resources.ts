/** Per-Session Obscura MCP process ownership, serialization, and quiescent teardown. @module */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ObscuraBrowserError } from './error.ts'

/** One Session-owned MCP resource and its quiescent cleanup handle. */
export interface OwnedObscuraResource<T> {
  /** Provider-private handle scoped to the live Agent. */
  readonly value: T
  /** Stop admission, terminate the child process, and await teardown. */
  readonly close: () => Promise<void>
}

interface SessionEntry<T> {
  controller: AbortController
  ready: Promise<OwnedObscuraResource<T>>
  tail: Promise<void>
  closing?: Promise<void>
}

function operationCanceled(reason: unknown): Error {
  const error = new Error('obscura browser operation canceled', { cause: reason })
  error.name = 'AbortError'
  return error
}

function awaitOperation<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = (): void => { reject(signal.reason instanceof Error ? signal.reason : operationCanceled(signal.reason)) }
    signal.addEventListener('abort', aborted, { once: true })
    void operation.then((value) => {
      signal.removeEventListener('abort', aborted)
      resolve(value)
    }, (error: unknown) => {
      signal.removeEventListener('abort', aborted)
      reject(error instanceof Error ? error : new Error(String(error), { cause: error }))
    })
  })
}

/**
 * Owns one isolated Obscura MCP connection per live Agent activation.
 * Operations on one Session execute serially while independent Sessions run concurrently.
 */
export class ObscuraSessionManager<T> {
  private readonly entries = new Map<Agent, SessionEntry<T>>()
  private readonly ownerCleanups = new Map<Agent, () => Promise<void>>()
  private readonly disposedOwners = new WeakSet<Agent>()
  private disposing: Promise<void> | undefined

  /**
   * @param ctx - provider context exposing the live Agent registry and logger.
   * @param open - factory creating one isolated Session resource.
   */
  constructor(
    private readonly ctx: Context,
    private readonly open: (agent: Agent, signal: AbortSignal) => Promise<OwnedObscuraResource<T>>,
  ) {}

  /**
   * Acquire or reuse the resource owned by a live Agent.
   * @param agent - exact live Agent owner.
   * @param signal - optional wait cancellation signal.
   * @returns the initialized Session resource.
   */
  async get(agent: Agent, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    const entry = this.entry(agent)
    const resource = await (signal === undefined ? entry.ready : awaitOperation(entry.ready, signal))
    signal?.throwIfAborted()
    entry.controller.signal.throwIfAborted()
    return resource.value
  }

  /**
   * Serialize one browser operation behind prior operations on the same Session.
   * @param agent - exact live resource owner.
   * @param signal - per-call cancellation signal.
   * @param operation - tool execution callback receiving the combined cancellation signal.
   * @returns operation result.
   */
  run<R>(agent: Agent, signal: AbortSignal, operation: (resource: T, signal: AbortSignal) => Promise<R>): Promise<R> {
    signal.throwIfAborted()
    const entry = this.entry(agent)
    const combined = AbortSignal.any([signal, entry.controller.signal])
    const releaseDisposed = (): void => {
      const reason = signal.reason as { kind?: unknown } | undefined
      if (reason?.kind !== 'disposed') return
      this.disposedOwners.add(agent)
      void this.closeEntry(agent, entry).catch((error: unknown) => {
        this.ctx.logger.warn(`obscura: browser cleanup during Session cancellation failed: ${String(error)}`)
      })
    }
    signal.addEventListener('abort', releaseDisposed, { once: true })
    const task = entry.tail.then(async () => {
      combined.throwIfAborted()
      const resource = await awaitOperation(entry.ready, combined)
      combined.throwIfAborted()
      const result = await operation(resource.value, combined)
      combined.throwIfAborted()
      return result
    }).finally(() => { signal.removeEventListener('abort', releaseDisposed) })
    entry.tail = task.then(() => undefined, () => undefined)
    return task
  }

  /**
   * Stop admitting new Sessions and await teardown of every active Obscura process.
   * @returns resolves when all owned processes have closed; rejects with {@link ObscuraBrowserError} on failure.
   */
  dispose(): Promise<void> {
    return this.disposing ??= Promise.resolve().then(async () => {
      const settled = await Promise.allSettled([...this.entries].map(([agent, entry]) => this.closeEntry(agent, entry)))
      const errors = settled.flatMap(result => result.status === 'rejected' ? [result.reason as unknown] : [])
      if (errors.length > 0) {
        throw new ObscuraBrowserError('obscura: browser cleanup failed', 'OBSCURA_CLEANUP_FAILED', {
          cause: new AggregateError(errors, 'obscura: browser cleanup failed'),
        })
      }
      await Promise.all([...this.ownerCleanups.values()].map(close => close()))
    })
  }

  private entry(agent: Agent): SessionEntry<T> {
    if (this.disposing !== undefined || this.disposedOwners.has(agent) || this.ctx.get('agents')?.get(agent.id) !== agent) {
      throw new ObscuraBrowserError('obscura: Session is not a live browser owner', 'OBSCURA_OWNER_NOT_LIVE')
    }
    const existing = this.entries.get(agent)
    if (existing !== undefined) return existing
    if (!this.ownerCleanups.has(agent)) {
      const cleanup = agent.ctx.effect(() => async () => {
        this.disposedOwners.add(agent)
        const owned = this.entries.get(agent)
        if (owned !== undefined) await this.closeEntry(agent, owned)
        this.ownerCleanups.delete(agent)
      }, 'obscura.session')
      this.ownerCleanups.set(agent, cleanup)
    }
    const controller = new AbortController()
    const entry: SessionEntry<T> = {
      controller,
      ready: Promise.resolve().then(() => {
        controller.signal.throwIfAborted()
        return this.open(agent, controller.signal)
      }).catch((error: unknown) => {
        this.entries.delete(agent)
        throw error
      }),
      tail: Promise.resolve(),
    }
    void entry.ready.catch(() => undefined)
    this.entries.set(agent, entry)
    return entry
  }

  private closeEntry(agent: Agent, entry: SessionEntry<T>): Promise<void> {
    return entry.closing ??= Promise.resolve().then(async () => {
      entry.controller.abort(new ObscuraBrowserError('obscura: Session browser closed', 'OBSCURA_OWNER_NOT_LIVE'))
      let resource: OwnedObscuraResource<T> | undefined
      try {
        resource = await entry.ready
      } catch (error) {
        // Acquisition already failed and rolled itself back; no live resource remains to close.
        void error
      }
      if (resource !== undefined) await resource.close()
      await entry.tail
      this.entries.delete(agent)
    })
  }
}
