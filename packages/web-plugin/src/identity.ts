import { css } from '@notrecode/design/css'
import { classes } from './design.ts'

/*
 * Out of `design.ts` because only lazy views draw these: `design.ts` sits in an initial chunk, so every export there loads
 * with the page.
 */
const metaSep = css.class({ flex: 'none', marginInline: 0.5, color: 'fg-subtle' })

/**
 * A meta line's one joiner ("You · now · commit 373bd54b"): `Meta.sep` is the `·`'s class, the same 4 px on each side
 * wherever it sits, so no line spaces one joint wider than the next; its line sets no gap of its own.
 */
export class Meta {
  static readonly sep: string = metaSep

  /** Interleaves a line's pieces with a separator the caller draws (with `Meta.sep`), dropping the empty ones. */
  static readonly join = <A, B>(pieces: ReadonlyArray<A | null>, separator: (index: number) => B): Array<A | B> =>
    pieces.filter((piece): piece is A => piece !== null).flatMap((piece, index): Array<A | B> => (index === 0 ? [piece] : [separator(index), piece]))
}

/** The six identity tints (DESIGN's identity job): a slot's ink on its own wash, set by the theme. */
const identityTints = [
  css.class({ backgroundColor: 'agent-1-subtle', color: 'agent-1' }),
  css.class({ backgroundColor: 'agent-2-subtle', color: 'agent-2' }),
  css.class({ backgroundColor: 'agent-3-subtle', color: 'agent-3' }),
  css.class({ backgroundColor: 'agent-4-subtle', color: 'agent-4' }),
  css.class({ backgroundColor: 'agent-5-subtle', color: 'agent-5' }),
  css.class({ backgroundColor: 'agent-6-subtle', color: 'agent-6' }),
]

const identityTile = css.class({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: 'none',
  width: '20px',
  height: '20px',
  borderRadius: 'full',
  fontSize: '3xs',
  fontWeight: 'semibold',
  lineHeight: 'none',
  // An agent's tile is square-cornered, a person's round: the same tint, a different shape, never a placeholder.
  '&[data-agent="true"]': { borderRadius: 'sm' },
})

/**
 * Whose a row is, at a glance: a filled 20 px tile with the name's initial, tinted by a stable hash of the participant id
 * so one author keeps one colour on every surface (the Questions panel, its thread card, an agent's directory tile).
 */
export class Identity {
  static readonly tints: ReadonlyArray<string> = identityTints

  /** The tint slot of a participant id or handle: a stable hash, so it is the same everywhere it is drawn. */
  static readonly tone = (id: string): number => [...id].reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 9_973, 7) % identityTints.length

  /** A participant id (`agent:coder`, `person:ada`) or a plain name as its tile reads it. */
  static readonly of = (id: string) => ({
    agent: id.startsWith('agent:'),
    initial: id
      .replace(/^(agent|person):/u, '')
      .slice(0, 1)
      .toUpperCase(),
    className: classes(identityTile, identityTints[Identity.tone(id)] ?? ''),
  })
}
