import { Schema } from 'effect'

const base58 = '[1-9A-HJ-NP-Za-km-z]'
const resourcePattern = new RegExp(`^notre://(z${base58}+)/([a-z][a-z0-9-]{0,31})/([A-Za-z0-9_:.-]+)$`)
const threadPattern = new RegExp(`^notre://(z${base58}+)/thread/([A-Za-z0-9_-]+)$`)
const didPattern = new RegExp(`^did:key:z${base58}+$`)
// `relays://` reaches an installation with no public URL through its end-to-end encrypted relay (`@notrecode/relay` PeerUrls).
const hostUrlPattern = /^(?:https?|relays?):\/\/[^\s]+$/
const threadIdPattern = /^[A-Za-z0-9_-]+$/

/**
 * `notre://<owner installation key>/<kind>/<id>`: the owner's public key is part of the name, so the id names the
 * resource's owner, never its current host. Moving a thread changes only the owner-signed host record. Kinds are
 * lowercase words: `thread`, `agent`, `worker`, and whatever a plugin shares (`pool`).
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

export interface ParsedAnyResource {
  readonly owner: string
  readonly kind: string
  readonly id: string
}

/** Owner-keyed resource ids: parsing, building and ownership, all derived from the id itself, never from a directory. */
export class ResourceIds {
  /** A thread resource only: `messages.*` routing must never mistake an agent or worker id for a thread. */
  static readonly parse = (resource: string): ParsedResource | undefined => {
    const match = threadPattern.exec(resource)
    const [, key, thread] = match ?? []
    if (key === undefined || thread === undefined) return undefined
    return { owner: `did:key:${key}`, thread }
  }

  /** Any resource kind. */
  static readonly parseAny = (resource: string): ParsedAnyResource | undefined => {
    const match = resourcePattern.exec(resource)
    const [, key, kind, id] = match ?? []
    if (key === undefined || kind === undefined || id === undefined) return undefined
    return { owner: `did:key:${key}`, kind, id }
  }

  static readonly ownerOf = (resource: string): string | undefined => ResourceIds.parseAny(resource)?.owner

  /** Builds the owner-keyed id of a thread. `owner` must be the did of the installation that created it. */
  static readonly of = (
    options: { readonly owner: string; readonly thread: string } | { readonly owner: string; readonly kind: string; readonly id: string },
  ): string =>
    'thread' in options
      ? `notre://${options.owner.slice('did:key:'.length)}/thread/${options.thread}`
      : `notre://${options.owner.slice('did:key:'.length)}/${options.kind}/${options.id}`

  static readonly isThreadId = (value: string): boolean => threadIdPattern.test(value)
}
