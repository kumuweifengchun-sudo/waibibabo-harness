/**
 * Authenticated GET/HEAD /api/file reads bounded file responses through
 * the composed filesystem provider. Paths and MIME types do not restrict access;
 * the connection service authenticates requests before this handler. A request
 * without the current `v` version is redirected, uncached, to the versioned URL,
 * whose response is cacheable indefinitely.
 * @module @deepseek-ai/dsh-api-session-controller/media-references
 */

import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-attachment'
import { FsError, type FileSystem } from '@deepseek-ai/dsh-fs'
import mime from 'mime-types'

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  // HTML and SVG files may be opened directly on the authenticated API origin.
  'Content-Security-Policy': "sandbox; default-src 'none'",
}
const NO_STORE = { ...BASE_HEADERS, 'Cache-Control': 'private, no-store' }
// A versioned URL names one file version, so its response never changes.
const VERSIONED = { ...BASE_HEADERS, 'Cache-Control': 'private, max-age=31536000, immutable' }
const MAX_RANGE_CHUNK_BYTES = 4 * 1024 * 1024

type ParsedByteRange =
  | { kind: 'valid'; start: number; end: number }
  | { kind: 'unsatisfiable' }
  | { kind: 'ignore' }

function parseSingleByteRange(header: string, totalSize: number, maxChunkBytes: number): ParsedByteRange {
  const trimmed = header.trim()
  if (!trimmed.toLowerCase().startsWith('bytes=')) return { kind: 'ignore' }
  const spec = trimmed.slice('bytes='.length).trim()
  if (spec.length === 0 || spec.includes(',')) return { kind: 'ignore' }
  const match = /^(\d*)-(\d*)$/u.exec(spec)
  if (match === null) return { kind: 'ignore' }
  const rawStart = match[1] ?? ''
  const rawEnd = match[2] ?? ''
  if (rawStart === '' && rawEnd === '') return { kind: 'ignore' }
  if (totalSize === 0) return { kind: 'unsatisfiable' }

  let start: number
  let end: number
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' }
    start = Math.max(0, totalSize - suffix)
    end = Math.min(totalSize - 1, start + maxChunkBytes - 1)
  } else {
    start = Number(rawStart)
    if (!Number.isSafeInteger(start) || start >= totalSize) return { kind: 'unsatisfiable' }
    if (rawEnd === '') {
      end = Math.min(totalSize - 1, start + maxChunkBytes - 1)
    } else {
      end = Number(rawEnd)
      if (!Number.isSafeInteger(end) || end < start) return { kind: 'unsatisfiable' }
      end = Math.min(end, totalSize - 1, start + maxChunkBytes - 1)
    }
  }
  return { kind: 'valid', start, end }
}

function isStreamableMediaType(mediaType: string): boolean {
  return mediaType.startsWith('video/') || mediaType.startsWith('audio/')
}

async function serveFile(request: Request, fs: FileSystem, maxBytes: number): Promise<Response> {
  const fail = (status: number, text: string, extraHeaders?: Record<string, string>): Response =>
    new Response(request.method === 'HEAD' ? null : text, { status, headers: { ...NO_STORE, ...extraHeaders } })
  const params = new URL(request.url).searchParams
  const path = params.get('path')
  if (path === null || path.length === 0) return fail(400, 'missing path')
  if (path.includes('\0') || !isAbsolute(path)) return fail(400, 'absolute path required')
  try {
    const target = await fs.resolve(path, { signal: request.signal })
    const info = await fs.stat(target, request.signal)
    if (info === undefined) return fail(404, 'not found')
    if (info.type !== 'file') return fail(403, 'not a regular file')
    const mediaType = mime.lookup(target.displayPath) || 'application/octet-stream'
    const rangeHeader = request.headers.get('range')
    const streamableRange = isStreamableMediaType(mediaType) && (request.method === 'HEAD' || rangeHeader !== null)
    if (!streamableRange && info.size !== undefined && info.size > maxBytes) return fail(413, 'file exceeds byte limit')
    if (params.get('v') !== info.version) {
      // Relative to the request URL, so deployment prefixes and the Desktop scheme are kept.
      const location = `?${new URLSearchParams({ path, v: info.version }).toString()}`
      return new Response(null, { status: 302, headers: { ...NO_STORE, Location: location } })
    }
    const headers: Record<string, string> = {
      ...VERSIONED,
      'Content-Type': mediaType,
      ...(info.size !== undefined ? { 'Accept-Ranges': 'bytes' } : {}),
    }
    if (request.method === 'HEAD') {
      if (info.size !== undefined) headers['Content-Length'] = String(info.size)
      return new Response(null, { headers })
    }
    if (rangeHeader !== null && info.size !== undefined) {
      const parsed = parseSingleByteRange(rangeHeader, info.size, Math.min(MAX_RANGE_CHUNK_BYTES, Math.max(1, maxBytes)))
      if (parsed.kind === 'unsatisfiable') {
        return fail(416, 'range not satisfiable', { 'Content-Range': `bytes */${info.size}` })
      }
      if (parsed.kind === 'valid') {
        const length = parsed.end - parsed.start + 1
        const chunk = await fs.readByteRange(target, { offset: parsed.start, length }, request.signal)
        if (chunk.byteLength === 0) {
          return fail(416, 'range not satisfiable', { 'Content-Range': `bytes */${info.size}` })
        }
        headers['Content-Range'] = `bytes ${parsed.start}-${parsed.start + chunk.byteLength - 1}/${info.size}`
        headers['Content-Length'] = String(chunk.byteLength)
        return new Response(chunk.slice(), { status: 206, headers })
      }
      // Malformed or multi-range headers fall back to a bounded whole-file response.
      if (info.size > maxBytes) return fail(413, 'file exceeds byte limit')
    }
    const bytes = await fs.readBytes(target, request.signal, maxBytes)
    headers['Content-Length'] = String(bytes.byteLength)
    return new Response(bytes.slice(), { headers })
  } catch (error: unknown) {
    if (!(error instanceof FsError)) throw error
    const statuses: Partial<Record<FsError['code'], number>> = {
      FS_NOT_FOUND: 404,
      FS_NOT_REGULAR_FILE: 403,
      FS_PERMISSION_DENIED: 403,
      FS_SANDBOX_DENIED: 403,
      FS_TOO_LARGE: 413,
      FS_ABORTED: 499,
    }
    return fail(statuses[error.code] ?? 500, error.code)
  }
}

/**
 * File-display contribution. The connection service supplies authentication;
 * `ctx.fs` supplies the execution world's paths, reads, and access policy.
 */
export const SessionMediaReferences = {
  inject: ['connection', 'fs', 'attachments'],
  apply(ctx: Context): void {
    const maxBytes = ctx.attachments.imageLimits.maxImageBytes
    ctx.effect(() => ctx.connection.fetch.register({
      path: '/api/file',
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: request => serveFile(request, ctx.fs, maxBytes),
    }), 'session-controller: /api/file')
  },
}
