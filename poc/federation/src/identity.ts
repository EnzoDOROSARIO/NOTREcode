import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto'

const base58Alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
/** Multicodec varint for an Ed25519 public key, as did:key prescribes. */
const ed25519Multicodec = [0xed, 0x01]

const encodeBase58 = (bytes: Uint8Array): string => {
  let value = 0n
  for (const byte of bytes) value = value * 256n + BigInt(byte)
  let encoded = ''
  while (value > 0n) {
    encoded = base58Alphabet[Number(value % 58n)] + encoded
    value /= 58n
  }
  for (const byte of bytes) {
    if (byte !== 0) break
    encoded = `1${encoded}`
  }
  return encoded
}

const decodeBase58 = (text: string): Uint8Array | undefined => {
  let value = 0n
  for (const char of text) {
    const digit = base58Alphabet.indexOf(char)
    if (digit < 0) return undefined
    value = value * 58n + BigInt(digit)
  }
  const bytes: Array<number> = []
  while (value > 0n) {
    bytes.unshift(Number(value % 256n))
    value /= 256n
  }
  for (const char of text) {
    if (char !== '1') break
    bytes.unshift(0)
  }
  return Uint8Array.from(bytes)
}

/** Multibase (base58btc, `z` prefix) of the multicodec-tagged public key: the self-certifying part of a did:key. */
const publicKeyMultibase = (publicKey: KeyObject): string => {
  const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x ?? '', 'base64url')
  return `z${encodeBase58(Uint8Array.from([...ed25519Multicodec, ...raw]))}`
}

const didFromMultibase = (multibase: string): string => `did:key:${multibase}`

const multibaseFromDid = (did: string): string | undefined => (did.startsWith('did:key:z') ? did.slice('did:key:'.length) : undefined)

const publicKeyFromMultibase = (multibase: string): KeyObject | undefined => {
  if (!multibase.startsWith('z')) return undefined
  const bytes = decodeBase58(multibase.slice(1))
  if (!bytes || bytes.length !== 34 || bytes[0] !== ed25519Multicodec[0] || bytes[1] !== ed25519Multicodec[1]) return undefined
  try {
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(bytes.slice(2)).toString('base64url') }, format: 'jwk' })
  } catch {
    return undefined
  }
}

/** Deterministic JSON: sorted keys at every level, so signer and verifier hash the same bytes. */
const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    return `{${entries.map(([key, field]) => `${JSON.stringify(key)}:${canonicalJson(field)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export interface KeyIdentity {
  readonly did: string
  readonly multibase: string
  readonly privateKeyPkcs8: Uint8Array
  readonly sign: (payload: unknown) => string
}

const identityFromPrivateKey = (privateKey: KeyObject): KeyIdentity => {
  const multibase = publicKeyMultibase(createPublicKey(privateKey))
  return {
    did: didFromMultibase(multibase),
    multibase,
    privateKeyPkcs8: privateKey.export({ format: 'der', type: 'pkcs8' }),
    sign: payload => sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString('base64url'),
  }
}

/** Self-certifying Ed25519 identities: the did embeds the public key, so verification needs no directory and no network. */
export class KeyIdentities {
  static readonly generate = (): KeyIdentity => identityFromPrivateKey(generateKeyPairSync('ed25519').privateKey)

  static readonly restore = (privateKeyPkcs8: Uint8Array): KeyIdentity =>
    identityFromPrivateKey(createPrivateKey({ key: Buffer.from(privateKeyPkcs8), format: 'der', type: 'pkcs8' }))

  static readonly verify = (options: { readonly did: string; readonly payload: unknown; readonly signature: string }): boolean => {
    const multibase = multibaseFromDid(options.did)
    const publicKey = multibase === undefined ? undefined : publicKeyFromMultibase(multibase)
    if (!publicKey) return false
    return verify(null, Buffer.from(canonicalJson(options.payload)), publicKey, Buffer.from(options.signature, 'base64url'))
  }
}
