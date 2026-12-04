/**
 * A picked `@` reference drawn as a chip, as DSH draws it (`@dshfiles/rich-composer`'s reference nodes, MIT): an icon and
 * what the reference names — a thread's title, a skill's or an agent's name on its identity tile, a file's basename
 * with its folder muted after it and the whole path in the tooltip. The wire format stays the token in the text
 * (`@maocode/runtime-contracts/mention-tokens`), so agents, the CLI and the terminal read what they always read; this
 * module only decides how a token looks.
 *
 * A token whose target nothing answered for (a thread that was purged, an agent that was removed) is a muted, dashed
 * chip with its raw target, never a blank: the person still sees what the message names.
 *
 * The composer's overlay (`mention-overlay.ts`) and a sent message (`timeline-component.ts`) both draw from `faceOf`, so a
 * reference reads the same before and after Send.
 */
import { AgentTones, glyphMasks } from '@maocode/agents/agent-glyphs'
import type { Mention, MentionKind } from '@maocode/runtime-contracts/mention-tokens'
import { Schema } from 'effect'
import { css } from '../design/css.ts'
import { iconMasks } from '@maocode/web-plugin/icons'

/** What a lookup learned about one reference: `found: false` when nothing answers for its target. */
export const MentionLabel = Schema.Struct({
  found: Schema.Boolean,
  /** The thread's title, the agent's or the backlog item's name; `''` when the reference names itself (a skill). */
  label: Schema.String,
  /** An agent's glyph (`AgentGlyph`), `''` for its first letter or any other kind. */
  glyph: Schema.String,
  /** An agent's chosen identity colour, `null` for its handle's hashed one. */
  tone: Schema.NullOr(Schema.Number),
})
export type MentionLabel = typeof MentionLabel.Type

/** The labels a page has learned, by `MentionChips.key`. */
export const MentionLabels = Schema.Record(Schema.String, MentionLabel)
export type MentionLabels = typeof MentionLabels.Type

/** `known`: drawn with what it names; `pending`: its lookup is out; `unknown`: nothing answered for it. */
type FaceState = 'known' | 'pending' | 'unknown'

/** The mark before the label: an outlined icon, or an agent's identity tile (its glyph, or its first letter). */
type FaceMark =
  | { readonly _tag: 'Icon'; readonly mask: string }
  | { readonly _tag: 'Tile'; readonly tile: string; readonly mask: string; readonly letter: string }

/** One chip, ready to draw: what it says, what it says muted after that, its tooltip and its state. */
export interface MentionFace {
  readonly kind: MentionKind
  readonly target: string
  readonly label: string
  readonly detail: string
  readonly tip: string
  readonly state: FaceState
  readonly mark: FaceMark
}

const maskBase = {
  display: 'inline-flex',
  flex: 'none',
  width: '16px',
  height: '16px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

/** The kinds' icons the page's shared set has no mark for: the `@` list's rows and the chips draw the same ones. */
export const mentionMasks = {
  file: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z'/%3E%3Cpath d='M14 3v5h5'/%3E%3Cpath d='M9 13h6'/%3E%3Cpath d='M9 17h4'/%3E%3C/svg%3E")`,
  }),
  folder: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'/%3E%3C/svg%3E")`,
  }),
  bot: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='4' y='8' width='16' height='12' rx='2'/%3E%3Cpath d='M12 4v4'/%3E%3Cpath d='M9 13v2'/%3E%3Cpath d='M15 13v2'/%3E%3C/svg%3E")`,
  }),
  skill: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='4' y='4' width='16' height='16' rx='2'/%3E%3Cpath d='m9 15 6-6'/%3E%3C/svg%3E")`,
  }),
  backlog: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='4'/%3E%3Cpath d='M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8'/%3E%3C/svg%3E")`,
  }),
  plug: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9 3v5'/%3E%3Cpath d='M15 3v5'/%3E%3Cpath d='M6 8h12v3a6 6 0 0 1-12 0z'/%3E%3Cpath d='M12 17v4'/%3E%3C/svg%3E")`,
  }),
} satisfies Readonly<Record<string, string>>

/** DSH's reference chip: a quiet tint and hairline on whatever surface it sits on (the card, the person's bubble). */
const chipBase = {
  boxSizing: 'border-box',
  alignItems: 'center',
  gap: 0.5,
  minWidth: 0,
  paddingInline: 0.5,
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: 'border',
  borderRadius: 'xs',
  backgroundColor: 'bg-hover',
  color: 'fg',
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  '&[data-state="unknown"]': { borderStyle: 'dashed', color: 'fg-subtle', backgroundColor: 'transparent' },
  '&[data-state="pending"]': { color: 'fg-muted' },
} as const

export const chipStyles = {
  /** A chip in running text (a sent message): sized by what it says, cut at the line's width. */
  chip: css.class(chipBase, {
    display: 'inline-flex',
    maxWidth: '100%',
    verticalAlign: 'bottom',
    marginBlock: 'px',
    font: 'inherit',
    lineHeight: 'snug',
    textAlign: 'left',
  }),
  /** A chip that opens what it names (a thread): a button that still reads as the chip. */
  action: css.class({
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-active' },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus' },
  }),
  /** The mirror under the composer's field: placed and sized by its mount to the field's own box. */
  mirror: css.class({
    position: 'absolute',
    overflow: 'hidden',
    borderStyle: 'solid',
    borderColor: 'transparent',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    pointerEvents: 'none',
  }),
  /**
   * The composer's chip is its token's own place in the field (`mention-overlay.ts`): the field keeps the raw token, so
   * the chip is exactly the token's width and every caret position, wrap and scroll stays the field's. The token's text
   * is hidden and paints the chip's tint on every line it runs over (a phone wraps a long path), and its face (icon,
   * label) sits on the first of those lines.
   */
  slot: css.class({
    position: 'relative',
    color: 'transparent',
    // An outline, not a border: an inline border takes width, and the mirror must wrap exactly as the field does.
    outlineWidth: '1px',
    outlineStyle: 'solid',
    outlineColor: 'border',
    outlineOffset: '-1px',
    borderRadius: 'xs',
    backgroundColor: 'bg-hover',
    boxDecorationBreak: 'clone',
    '&[data-state="unknown"]': { outlineStyle: 'dashed', backgroundColor: 'transparent' },
  }),
  cover: css.class({
    position: 'absolute',
    inset: 0,
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    minWidth: 0,
    paddingInline: 0.5,
    color: 'fg',
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    '&[data-state="unknown"]': { color: 'fg-subtle' },
    '&[data-state="pending"]': { color: 'fg-muted' },
  }),
  icon: css.class({ flex: 'none', color: 'fg-muted' }),
  tile: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '16px',
    height: '16px',
    borderRadius: 'xs',
    fontSize: '2xs',
    fontWeight: 'semibold',
    lineHeight: 'none',
  }),
  tileMark: css.class({ width: '12px', height: '12px' }),
  label: css.class({ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }),
  detail: css.class({ flex: '0 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', color: 'fg-muted', fontSize: 'sm' }),
  /** A composer thread chip's short id, in the room its token leaves after the title: it gives way before the title. */
  shortId: css.class({ flex: '0 100 auto', minWidth: 0, overflow: 'hidden', color: 'fg-subtle', fontFamily: 'mono', fontSize: 'xs' }),
}

const basename = (path: string) => {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  return trimmed.slice(trimmed.lastIndexOf('/') + 1)
}

const folderOf = (path: string) => {
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  return trimmed.includes('/') ? trimmed.slice(0, trimmed.lastIndexOf('/')) : ''
}

const icon = (mask: string): FaceMark => ({ _tag: 'Icon', mask })

/** A thread id as a person can tell it apart: its first eight characters, as `mao threads list` prints it. */
const shortId = (id: string) => id.slice(0, 8)

const stateOf = (label: MentionLabel | undefined): FaceState => {
  if (label === undefined) return 'pending'
  return label.found ? 'known' : 'unknown'
}

/** What one reference's chip shows, from what a lookup learned (`undefined` while it is out). */
const faceOf = (mention: Mention, label: MentionLabel | undefined): MentionFace => {
  const state = stateOf(label)
  const named = label?.found === true ? label.label : ''
  const base = { kind: mention.kind, target: mention.target, state, detail: '' }
  switch (mention.kind) {
    case 'file': {
      const folder = mention.target.endsWith('/')
      // A path needs no lookup: the token is the path, and the agent loop says when it cannot read it.
      return {
        ...base,
        state: 'known',
        label: folder ? `${basename(mention.target)}/` : basename(mention.target),
        detail: folderOf(mention.target),
        tip: mention.target,
        mark: icon(folder ? mentionMasks.folder : mentionMasks.file),
      }
    }
    case 'thread':
      return {
        ...base,
        // Pending: the id as `mao threads list` prints it; nothing answered: the whole raw id, so it can be looked up.
        label: named !== '' ? named : state === 'unknown' ? mention.target : shortId(mention.target),
        tip: named === '' ? `Thread ${mention.target}` : `${named} · ${mention.target}`,
        mark: icon(iconMasks.chat),
      }
    case 'agent': {
      const name = named === '' ? mention.target : named
      const tone = AgentTones.of({ handle: mention.target, tone: label?.tone ?? null })
      const glyph = Object.entries(glyphMasks).find(([glyphName]) => glyphName === label?.glyph)?.[1] ?? ''
      return {
        ...base,
        label: name,
        tip: `@${mention.target}`,
        mark:
          state === 'unknown'
            ? icon(mentionMasks.bot)
            : { _tag: 'Tile', tile: AgentTones.tiles[tone] ?? '', mask: glyph, letter: name.slice(0, 1).toUpperCase() },
      }
    }
    case 'skill':
      // A skill names itself; the lookup only says whether the installation still has it.
      return { ...base, state: state === 'pending' ? 'known' : state, label: mention.target, tip: `Skill ${mention.target}`, mark: icon(mentionMasks.skill) }
    case 'backlog':
      return {
        ...base,
        label: named === '' ? `b:${mention.target}` : named,
        detail: named === '' ? '' : `b:${mention.target}`,
        tip: `Backlog item b:${mention.target}`,
        mark: icon(mentionMasks.backlog),
      }
    default:
      // A plugin's own kind: its token names its target, as a skill's does.
      return { ...base, state: 'known', label: mention.target, tip: `${mention.kind} ${mention.target}`, mark: icon(iconMasks.dots) }
  }
}

const span = (className: string, text = '') => {
  const node = document.createElement('span')
  node.className = className
  node.textContent = text
  return node
}

/** A face's mark, label and muted detail as DOM nodes: what the composer's cover holds. */
const faceNodes = (face: MentionFace): ReadonlyArray<Node> => {
  const mark =
    face.mark._tag === 'Icon'
      ? span(`${face.mark.mask} ${chipStyles.icon}`)
      : span(`${chipStyles.tile} ${face.mark.tile}`, face.mark.mask === '' ? face.mark.letter : '')
  mark.setAttribute('aria-hidden', 'true')
  if (face.mark._tag === 'Tile' && face.mark.mask !== '') mark.append(span(`${face.mark.mask} ${chipStyles.tileMark}`))
  return [mark, span(chipStyles.label, face.label), ...(face.detail === '' ? [] : [span(chipStyles.detail, face.detail)])]
}

/**
 * The composer's cover: the face, and for a thread it named, the short id muted after the title ("Fix login 249ee3bb"),
 * Linear's issue chip. The chip is the token's width, and a thread token is mostly its uuid: the id fills that room.
 */
const coverNodes = (face: MentionFace): ReadonlyArray<Node> =>
  face.kind === 'thread' && face.state === 'known' ? [...faceNodes(face), span(chipStyles.shortId, shortId(face.target))] : faceNodes(face)

/** How a reference reads as a chip, wherever a page draws one. */
export class MentionChips {
  /** The key a label is learned and kept under. */
  static readonly key = (mention: Mention): string => `${mention.kind}:${mention.target}`
  static readonly faceOf = faceOf
  static readonly coverNodes = coverNodes
}
