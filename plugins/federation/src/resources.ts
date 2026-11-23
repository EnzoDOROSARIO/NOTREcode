import { Schema } from 'effect'

const base58 = '[1-9A-HJ-NP-Za-km-z]'
const resourcePattern = new RegExp(`^mao://(z${base58}+)/thread/([A-Za-z0-9_-]+)$`)
const didPattern = new RegExp(`^did:key:z${base58}+$`)
const hostUrlPattern = /^https?:\/\/[^\s]+$/
const threadIdPattern = /^[A-Za-z0-9_-]+$/

/**
 * `mao://<owner installation key>/thread/<thread id>`: the owner's public key is part of the name, so the id names the
 * resource's owner, never its current host. Moving a thread changes only the owner-signed host record.
 */
export const ResourceId = Schema.String.check(Schema.isPattern(resourcePattern))
export type ResourceId = typeof ResourceId.Type

/** `did:key:z6Mk…`, the Ed25519 public key encoded as did:key prescribes (multibase base58btc, multicodec 0xed01). */
export const Did = Schema.String.check(Schema.isPattern(didPattern))
export type Did = typeof Did.Type

export const HostUrl = Schema.String.check(Schema.isPattern(hostUrlPattern))

export interface ParsedResource {
  readonly owner: string
  readonly thread: string
}

/** Owner-keyed resource ids: parsing, building and ownership, all derived from the id itself, never from a directory. */
export class ResourceIds {
  static readonly parse = (resource: string): ParsedResource | undefined => {
    const match = resourcePattern.exec(resource)
    const [, key, thread] = match ?? []
    if (key === undefined || thread === undefined) return undefined
    return { owner: `did:key:${key}`, thread }
  }

  static readonly ownerOf = (resource: string): string | undefined => ResourceIds.parse(resource)?.owner

  /** Builds the owner-keyed id of a thread. `owner` must be the did of the installation that created it. */
  static readonly of = (options: { readonly owner: string; readonly thread: string }): string =>
    `mao://${options.owner.slice('did:key:'.length)}/thread/${options.thread}`

  static readonly isThreadId = (value: string): boolean => threadIdPattern.test(value)
}
