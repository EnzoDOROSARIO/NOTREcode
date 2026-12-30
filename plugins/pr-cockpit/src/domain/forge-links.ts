import { Schema } from 'effect'

/** One regular expression source and its flags, as plain data a forge descriptor carries. */
const ForgeLinkPattern = Schema.Struct({
  pattern: Schema.String,
  flags: Schema.String,
})
type ForgeLinkPattern = typeof ForgeLinkPattern.Type

/** One form of a remark anchor: its pattern, canonical prefix, whether it is a normal anchor or a line anchor, and the kind of remark it names. */
export const ForgeRemarkAnchorForm = Schema.Struct({
  pattern: Schema.String,
  flags: Schema.String,
  prefix: Schema.String,
  use: Schema.Literals(['anchor', 'line']),
  remark: Schema.Literals(['comment', 'review', 'line']),
})
export type ForgeRemarkAnchorForm = typeof ForgeRemarkAnchorForm.Type

export const ForgeLinks = Schema.Struct({
  /** Matched against a URL pathname; groups 1, 2 and 3 are owner, name and pull request number. */
  pullRequestAddress: ForgeLinkPattern,
  /** Matched against a URL pathname for a pull request files address; groups 1, 2 and 3 are owner, name and number. */
  pullRequestFilesAddress: ForgeLinkPattern,
  /**
   * Matched in order against a decoded URL fragment; group 1 is the remark’s number; the canonical anchor is `prefix` +
   * that number, so `prefix` holds only letters, digits, `_` or `-`; every `line` form needs an `anchor` form that
   * accepts its canonical anchor.
   */
  remarkAnchors: Schema.Array(ForgeRemarkAnchorForm),
})
export type ForgeLinks = typeof ForgeLinks.Type
