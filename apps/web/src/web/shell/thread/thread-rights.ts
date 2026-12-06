import { Option, Schema } from 'effect'

/**
 * What the person behind this page may do on the open thread (`threads.access`'s `rights`: read, queue, steer, approve,
 * manage). `null` while unread, or on a server without the members plugin, where nothing is refused: the page draws
 * every action and the server stays the one that decides. A guest's page reads its invitation's grants here, so a
 * viewer is never handed a composer or an Approve the server would refuse (Google Docs' "View only", Figma's "Can view").
 */
export const ThreadRights = Schema.NullOr(Schema.Array(Schema.String))
export type ThreadRights = typeof ThreadRights.Type

const decodeAccess = Schema.decodeUnknownOption(Schema.Struct({ rights: Schema.Array(Schema.String) }))

/** The rights a `threads.access` answer names; an answer that is not one leaves them unknown. */
export const rightsOf = (answer: Schema.Json): ThreadRights => Option.getOrNull(Option.map(decodeAccess(answer), access => access.rights))

/** Whether the page offers an action needing `right`: unknown rights offer everything. */
export const may = (rights: ThreadRights, right: 'queue' | 'steer' | 'approve' | 'manage'): boolean => rights === null || rights.includes(right)
