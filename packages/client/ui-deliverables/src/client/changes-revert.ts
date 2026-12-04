/** Client-side state and POST transport for reverting recorded workspace changes. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { changesRevertUrl, isChangesRevertResult } from '../changes.ts'

/** Lifecycle phase of one file-level or turn-level revert action. */
export type ChangesRevertPhase = 'reverting' | 'reverted' | 'error'

/** Owns revert requests and per-target revert status across the changed-files card and review tab. */
export class ChangesRevertController {
  /** Keyed by `changesRevertUrl(sessionId, seq, index?)`. */
  readonly state = createSnapshotStore<Record<string, ChangesRevertPhase | undefined>>({})
  private readonly lifetime = new AbortController()
  private readonly pending = new Set<Promise<void>>()

  /**
   * Revert one listed file (when `index` is given) or every listed file of one recorded turn.
   * @param sessionId - viewed Session.
   * @param seq - announcing `workspace/changes` event sequence.
   * @param index - optional file index; omitted reverts all listed files of the turn.
   * @param fileCount - optional total listed files in the turn; when reverting the whole turn, marks each file reverted too.
   * @returns after the final phase is published.
   */
  async revert(sessionId: SessionId, seq: number, index?: number, fileCount?: number): Promise<void> {
    const url = changesRevertUrl(sessionId, seq, index)
    if (this.lifetime.signal.aborted || this.state.getSnapshot()[url] === 'reverting') return
    this.state.update((draft) => { draft[url] = 'reverting' })
    const task = this.execute(sessionId, seq, index, url, fileCount)
    this.pending.add(task)
    try {
      await task
    } finally {
      this.pending.delete(task)
    }
  }

  /** Clear cached revert status on connection replacement. */
  reset(): void {
    this.state.set({})
  }

  /** Cancel pending requests on plugin disposal. */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    await Promise.allSettled(this.pending)
  }

  private async execute(
    sessionId: SessionId,
    seq: number,
    index: number | undefined,
    url: string,
    fileCount: number | undefined,
  ): Promise<void> {
    let phase: ChangesRevertPhase = 'error'
    try {
      const response = await fetch(url, { method: 'POST', signal: this.lifetime.signal })
      if (response.ok) {
        const body: unknown = await response.json()
        if (isChangesRevertResult(body)) {
          phase = body.reverted > 0 || body.skipped.length === 0 ? 'reverted' : 'error'
        }
      }
    } catch (_error: unknown) {
      // Network/abort failures settle as retryable 'error' unless disposed.
      phase = 'error'
    }
    if (this.lifetime.signal.aborted) return
    this.state.update((draft) => {
      draft[url] = phase
      if (phase === 'reverted' && index === undefined && fileCount !== undefined) {
        for (let at = 0; at < fileCount; at += 1) {
          draft[changesRevertUrl(sessionId, seq, at)] = 'reverted'
        }
      }
    })
  }
}
