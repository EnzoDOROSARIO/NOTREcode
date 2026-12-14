import { Option, Schema } from 'effect'

/**
 * What the person behind this page may do on the open thread (`threads.access`'s `rights`: read, comment, queue, steer,
 * approve, manage). `null` while unread, or on a server without the members plugin, where nothing is refused: the page draws
 * every action and the server stays the one that decides. A guest's page reads its invitation's grants here, so a
 * viewer is never handed a composer or an Approve the server would refuse (Google Docs' "View only", Figma's "Can view").
 */
export const ThreadRights = Schema.NullOr(Schema.Array(Schema.String))
export type ThreadRights = typeof ThreadRights.Type

const decodeAccess = Schema.decodeUnknownOption(Schema.Struct({ rights: Schema.Array(Schema.String) }))

/** The rights a `threads.access` answer names; an answer that is not one leaves them unknown. */
const rightsOf = (answer: Schema.Json): ThreadRights => Option.getOrNull(Option.map(decodeAccess(answer), access => access.rights))

/** Whether the page offers an action needing `right`: unknown rights offer everything. */
const may = (rights: ThreadRights, right: 'queue' | 'steer' | 'approve' | 'manage'): boolean => rights === null || rights.includes(right)

/**
 * Who sits in the composer's place, as the thread regions' `reader` param: `''` for a person who may send (the card),
 * `comment` for one who may comment and not send (a plugin's Comment bar stands in for the line), `view` for one who only
 * reads ("View only").
 */
const readerOf = (rights: ThreadRights): '' | 'comment' | 'view' => {
  if (may(rights, 'queue')) return ''
  return rights?.includes('comment') === true ? 'comment' : 'view'
}

/** What the page reads of the person's rights on the open thread. */
export class ThreadAccess {
  static readonly rightsOf = rightsOf
  static readonly may = may
  static readonly readerOf = readerOf
}
