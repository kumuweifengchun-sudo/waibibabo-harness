#!/usr/bin/env node
/** Generate an Ed25519 keypair for signing desktop update manifests. */
import { generateKeyPairSync } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
let outPath = resolve(dirname(fileURLToPath(import.meta.url)), '../.desktop-build/update-signing-private.pem')
let applyToProduct = false

for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (arg === '--out' && args[i + 1]) {
    outPath = resolve(args[++i])
  } else if (arg === '--apply') {
    applyToProduct = true
  } else if (arg === '--help' || arg === '-h') {
    console.log('Usage: node scripts/generate-update-signing-key.mjs [--out <private-key.pem>] [--apply]')
    console.log('  --out <path>  Output path for Ed25519 private key PEM (keep offline, never commit)')
    console.log('  --apply       Write the base64 public key directly into waibibabo-product.json')
    process.exit(0)
  }
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
// Raw 32-byte Ed25519 public key (last 32 bytes of 44-byte SPKI DER).
const publicKeyBase64 = Buffer.from(spkiDer).subarray(-32).toString('base64')

await mkdir(dirname(outPath), { recursive: true })
await writeFile(outPath, privatePem, { mode: 0o600 })

if (applyToProduct) {
  const productPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../packages/llm/llm/src/waibibabo-product.json')
  const product = JSON.parse(await readFile(productPath, 'utf8'))
  product.updatePublicKey = publicKeyBase64
  await writeFile(productPath, `${JSON.stringify(product, null, 2)}\n`, 'utf8')
  console.log(`Updated updatePublicKey in ${productPath}`)
}

console.log('')
console.log('Ed25519 update signing keypair generated:')
console.log(`  Private key (KEEP SECRET, DO NOT COMMIT): ${outPath}`)
console.log(`  Public key (Base64):                      ${publicKeyBase64}`)
console.log('')
console.log('Next steps:')
console.log('  1. Put the Base64 public key into packages/llm/llm/src/waibibabo-product.json ("updatePublicKey")')
console.log('     or run this script with --apply before building the client.')
console.log('  2. Paste the same Base64 public key into Sub2API Admin -> 客户端版本发布 -> 存储与防刷流配置.')
console.log('  3. Pass --private-key <path> (or DESKTOP_UPDATE_SIGNING_PRIVATE_KEY) when running updates:publish.')
