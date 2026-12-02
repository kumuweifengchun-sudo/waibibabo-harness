#!/usr/bin/env node
/** Sign desktop update manifests with Ed25519, upload binaries directly to private R2/local storage, and register a release in Sub2API. */
import { createHash, createPrivateKey, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dump, load } from 'js-yaml'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const productJsonPath = resolve(scriptDir, '../../../packages/llm/llm/src/waibibabo-product.json')

function parseArgs(argv) {
  const opts = {
    origin: process.env.SUB2API_ORIGIN || process.env.WAIBIBABO_PLATFORM_ORIGIN || '',
    adminToken: process.env.SUB2API_ADMIN_TOKEN || '',
    privateKeyPath: process.env.DESKTOP_UPDATE_SIGNING_PRIVATE_KEY || '',
    channel: 'stable',
    target: '',
    version: '',
    artifactsDir: '',
    notes: '',
    notesFile: '',
    publishNow: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`Missing value for ${a}`)
      return argv[++i]
    }
    switch (a) {
      case '--origin': opts.origin = next(); break
      case '--admin-token': opts.adminToken = next(); break
      case '--private-key': opts.privateKeyPath = next(); break
      case '--channel': opts.channel = next(); break
      case '--target': opts.target = next(); break
      case '--version': opts.version = next(); break
      case '--artifacts-dir': opts.artifactsDir = next(); break
      case '--notes': opts.notes = next(); break
      case '--notes-file': opts.notesFile = next(); break
      case '--publish': opts.publishNow = true; break
      case '--help':
      case '-h':
        printUsage()
        process.exit(0)
      default:
        throw new Error(`Unknown option: ${a}`)
    }
  }
  return opts
}

function printUsage() {
  console.log(`Usage: pnpm --dir apps/desktop run updates:publish -- [options]
Options:
  --origin <url>           Sub2API origin (or SUB2API_ORIGIN, e.g. https://www.waibibabo.com)
  --admin-token <token>    Sub2API admin JWT or Admin API key (or SUB2API_ADMIN_TOKEN)
  --private-key <path>     Ed25519 private key PEM file (or DESKTOP_UPDATE_SIGNING_PRIVATE_KEY)
  --target <target>        win-x64 | mac-arm64 | mac-x64 (required)
  --channel <channel>      stable | nightly (default: stable)
  --version <semver>       Override version (defaults to waibibabo-product.json)
  --artifacts-dir <dir>    Directory containing packaged artifacts (defaults to .desktop-build/targets/<target>/unsigned-artifacts)
  --notes <text>           Release notes string
  --notes-file <path>      Read release notes from UTF-8 file
  --publish                Publish immediately (default: create as draft)
`)
}

async function hashFile(filePath) {
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  let size = 0
  for await (const chunk of createReadStream(filePath)) {
    sha256.update(chunk)
    sha512.update(chunk)
    size += chunk.length
  }
  return {
    size,
    sha256: sha256.digest('hex'),
    sha512: sha512.digest('base64'),
  }
}

async function loadPrivateKey(input) {
  const trimmed = input.trim()
  if (trimmed === '') return null
  const pem = trimmed.includes('-----BEGIN') ? trimmed : await readFile(resolve(trimmed), 'utf8')
  const key = createPrivateKey({ key: pem, format: 'pem' })
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`Expected Ed25519 private key, got ${String(key.asymmetricKeyType)}`)
  }
  return key
}

async function apiJson(origin, adminToken, method, apiPath, body) {
  const url = new URL(apiPath, origin)
  const headers = { Accept: 'application/json' }
  if (adminToken.startsWith('admin-')) headers['x-api-key'] = adminToken
  else headers.Authorization = `Bearer ${adminToken}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let parsed
  try { parsed = text ? JSON.parse(text) : {} } catch { parsed = { message: text } }
  if (!res.ok) {
    throw new Error(`${method} ${apiPath} failed (HTTP ${res.status}): ${parsed?.message || text}`)
  }
  return parsed?.data ?? parsed
}

function openProxyTunnel(proxyUrlString, targetHost, targetPort) {
  return new Promise((resolveSocket, reject) => {
    const proxyUrl = new URL(proxyUrlString)
    const proxyModule = proxyUrl.protocol === 'https:' ? https : http
    const proxyAuth = proxyUrl.username || proxyUrl.password
      ? `Basic ${Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64')}`
      : undefined
    const req = proxyModule.request({
      host: proxyUrl.hostname,
      port: proxyUrl.port || (proxyUrl.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: {
        Host: `${targetHost}:${targetPort}`,
        ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
      },
    })
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`Proxy CONNECT failed (HTTP ${res.statusCode})`))
        return
      }
      resolveSocket(socket)
    })
    req.on('error', reject)
    req.end()
  })
}

async function uploadFileOnce(uploadUrlString, method, headers, filePath, totalBytes) {
  const targetUrl = new URL(uploadUrlString)
  const isHttps = targetUrl.protocol === 'https:'
  const port = Number(targetUrl.port) || (isHttps ? 443 : 80)
  const proxyEnv = isHttps
    ? (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy || '')
    : (process.env.HTTP_PROXY || process.env.http_proxy || '')

  let customSocket = null
  if (proxyEnv && /^https?:\/\//i.test(proxyEnv) && !['localhost', '127.0.0.1'].includes(targetUrl.hostname)) {
    const rawSocket = await openProxyTunnel(proxyEnv, targetUrl.hostname, port)
    customSocket = isHttps
      ? tls.connect({ socket: rawSocket, servername: targetUrl.hostname })
      : rawSocket
  }

  return new Promise((resolveUpload, rejectUpload) => {
    const transport = isHttps ? https : http
    const req = transport.request({
      protocol: targetUrl.protocol,
      hostname: targetUrl.hostname,
      port,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      method,
      headers: {
        ...headers,
        'Content-Length': String(totalBytes),
      },
      ...(customSocket ? { createConnection: () => customSocket } : {}),
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        const status = res.statusCode ?? 0
        if (status >= 200 && status < 300) {
          resolveUpload()
          return
        }
        const err = new Error(`Upload ${basename(filePath)} failed (HTTP ${status}): ${body}`)
        err.statusCode = status
        rejectUpload(err)
      })
    })

    req.on('error', rejectUpload)
    req.setTimeout(10 * 60 * 1000, () => {
      req.destroy(new Error(`Upload ${basename(filePath)} timed out`))
    })

    const fileStream = createReadStream(filePath, { highWaterMark: 256 * 1024 })
    let sent = 0
    const startedAt = Date.now()
    let lastLogAt = 0
    const totalMb = (totalBytes / (1024 * 1024)).toFixed(1)

    fileStream.on('data', (chunk) => {
      sent += chunk.length
      const now = Date.now()
      if (now - lastLogAt >= 1500 || sent === totalBytes) {
        lastLogAt = now
        const pct = totalBytes > 0 ? ((sent / totalBytes) * 100).toFixed(1) : '100.0'
        const sentMb = (sent / (1024 * 1024)).toFixed(1)
        const elapsedSec = Math.max(0.1, (now - startedAt) / 1000)
        const speed = (sent / (1024 * 1024) / elapsedSec).toFixed(1)
        process.stdout.write(`\r  ${basename(filePath)}: ${pct}% (${sentMb} / ${totalMb} MB, ${speed} MB/s)   `)
      }
    })
    fileStream.on('error', (err) => {
      req.destroy(err)
      rejectUpload(err)
    })
    fileStream.pipe(req)
  }).finally(() => {
    process.stdout.write('\n')
  })
}

async function uploadArtifact(origin, adminToken, presign, filePath) {
  const fileStat = await stat(filePath)
  const uploadUrl = presign.upload_url.startsWith('http')
    ? presign.upload_url
    : new URL(presign.upload_url, origin).toString()
  const headers = {
    ...(presign.headers || {}),
  }
  if (presign.driver === 'local') {
    if (adminToken.startsWith('admin-')) headers['x-api-key'] = adminToken
    else headers.Authorization = `Bearer ${adminToken}`
  }

  const maxAttempts = 3
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await uploadFileOnce(uploadUrl, presign.method || 'PUT', headers, filePath, fileStat.size)
      return
    } catch (error) {
      const status = typeof error?.statusCode === 'number' ? error.statusCode : 0
      const retryable = status === 0 || status >= 500 || status === 429
      if (!retryable || attempt === maxAttempts) throw error
      const delayMs = attempt * 2000
      console.warn(`Upload attempt ${attempt} failed (${error.message}), retrying in ${delayMs / 1000}s...`)
      await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.origin) throw new Error('Missing --origin (or SUB2API_ORIGIN)')
  if (!opts.adminToken) throw new Error('Missing --admin-token (or SUB2API_ADMIN_TOKEN)')
  if (!['win-x64', 'mac-arm64', 'mac-x64'].includes(opts.target)) {
    throw new Error('Missing or invalid --target (win-x64 | mac-arm64 | mac-x64)')
  }
  if (!['stable', 'nightly'].includes(opts.channel)) {
    throw new Error('Invalid --channel (stable | nightly)')
  }

  const product = JSON.parse(await readFile(productJsonPath, 'utf8'))
  const version = opts.version || product.version
  const artifactsDir = opts.artifactsDir
    ? resolve(opts.artifactsDir)
    : resolve(scriptDir, `../.desktop-build/targets/${opts.target}/unsigned-artifacts`)
  const notes = opts.notesFile ? await readFile(resolve(opts.notesFile), 'utf8') : opts.notes

  const entries = await readdir(artifactsDir)
  const isWin = opts.target === 'win-x64'
  const installerExt = isWin ? '.exe' : '.dmg'

  let feedYaml = ''
  let manifestPathHint = ''
  if (isWin) {
    const existingYamlName = [`${opts.channel}.yml`, 'latest.yml', 'stable.yml', 'nightly.yml'].find(name => entries.includes(name))
    if (existingYamlName) {
      const candidateYaml = await readFile(join(artifactsDir, existingYamlName), 'utf8')
      const parsedYaml = load(candidateYaml)
      if (parsedYaml && typeof parsedYaml === 'object' && parsedYaml.version === version && typeof parsedYaml.path === 'string') {
        feedYaml = candidateYaml
        manifestPathHint = parsedYaml.path
        console.log(`Using generated Windows manifest: ${existingYamlName}`)
      }
    }
  }

  const versionMatches = entries.filter(name =>
    name.endsWith(installerExt) && !name.includes('__uninstaller') && name.includes(`-${version}-`),
  )
  const installerFile = (manifestPathHint && entries.includes(manifestPathHint))
    ? manifestPathHint
    : versionMatches.length === 1
      ? versionMatches[0]
      : entries.find(name => name.endsWith(installerExt) && !name.includes('__uninstaller'))
  if (!installerFile) {
    throw new Error(`No ${installerExt} installer for version ${version} found in ${artifactsDir}`)
  }
  const installerPath = join(artifactsDir, installerFile)
  const blockmapFile = isWin ? entries.find(name => name === `${installerFile}.blockmap`) : undefined
  const blockmapPath = blockmapFile ? join(artifactsDir, blockmapFile) : undefined

  console.log(`Hashing ${installerFile}...`)
  const installerHash = await hashFile(installerPath)
  let blockmapSize = 0
  if (blockmapPath) {
    blockmapSize = (await stat(blockmapPath)).size
  }

  if (feedYaml.trim() === '') {
    feedYaml = dump({
      version,
      files: [{
        url: installerFile,
        sha512: installerHash.sha512,
        size: installerHash.size,
      }],
      path: installerFile,
      sha512: installerHash.sha512,
      releaseDate: new Date().toISOString(),
    }, { lineWidth: -1, noRefs: true })
  }

  const privateKey = await loadPrivateKey(opts.privateKeyPath)
  let manifestSignature = ''
  if (privateKey !== null) {
    manifestSignature = sign(null, Buffer.from(feedYaml, 'utf8'), privateKey).toString('base64')
    console.log('Signed manifest with Ed25519 private key.')
  } else {
    console.warn('Warning: --private-key not provided; manifest will be uploaded unsigned.')
  }

  console.log(`Presigning & uploading ${installerFile} (${(installerHash.size / (1024 * 1024)).toFixed(1)} MB)...`)
  const installerPresign = await apiJson(opts.origin, opts.adminToken, 'POST', '/api/v1/admin/desktop-releases/presign-upload', {
    channel: opts.channel,
    target: opts.target,
    version,
    filename: installerFile,
    content_type: 'application/octet-stream',
  })
  await uploadArtifact(opts.origin, opts.adminToken, installerPresign, installerPath)

  let blockmapKey = ''
  if (blockmapPath && blockmapFile) {
    console.log(`Presigning & uploading ${blockmapFile}...`)
    const blockmapPresign = await apiJson(opts.origin, opts.adminToken, 'POST', '/api/v1/admin/desktop-releases/presign-upload', {
      channel: opts.channel,
      target: opts.target,
      version,
      filename: blockmapFile,
      content_type: 'application/octet-stream',
    })
    await uploadArtifact(opts.origin, opts.adminToken, blockmapPresign, blockmapPath)
    blockmapKey = blockmapPresign.key
  }

  console.log('Registering release in Sub2API...')
  const created = await apiJson(opts.origin, opts.adminToken, 'POST', '/api/v1/admin/desktop-releases', {
    channel: opts.channel,
    target: opts.target,
    version,
    release_notes: notes,
    installer_filename: installerFile,
    installer_key: installerPresign.key,
    installer_size: installerHash.size,
    installer_sha512: installerHash.sha512,
    installer_sha256: installerHash.sha256,
    blockmap_filename: blockmapFile || '',
    blockmap_key: blockmapKey,
    blockmap_size: blockmapSize,
    feed_yaml: feedYaml,
    manifest_signature: manifestSignature,
    publish_now: opts.publishNow,
  })

  console.log('')
  console.log('Desktop release registered successfully:')
  console.log(`  ID:        ${created.id}`)
  console.log(`  Version:   v${created.version} (${created.channel} / ${created.target})`)
  console.log(`  Status:    ${created.status}`)
  console.log(`  SHA-256:   ${installerHash.sha256}`)
  console.log(`  Signed:    ${manifestSignature !== '' ? 'Ed25519' : 'no'}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
