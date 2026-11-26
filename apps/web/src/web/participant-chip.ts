import type { Html, HtmlBuilder } from 'foldkit/html'
import { css } from './design/css.ts'

/**
 * How a message author is drawn: the initials circle (or the cached avatar) and the kind badge. The fields are the
 * subset of `participants.resolve`'s `Profile` a renderer needs, decoded at the call site: this module imports no
 * package the plugin owns, so the web app renders names whether or not the plugin is installed.
 *
 * A human carries no badge (the timeline says nothing where nothing needs saying); an agent, a paired device, a peer
 * installation and a service do. Initials and a per-id color are always available, so a client without the avatar shows
 * the same circled initials instead of an empty box.
 */

/** The kinds `participants.resolve` answers (`ProfileKind`); the human one draws no badge. */
type AuthorKind = 'human' | 'agent' | 'device' | 'peer' | 'service'

/** The palette the design preset ships a hue token for; the plugin stores the same three names. */
type AuthorColor = 'cobalt' | 'green' | 'ink'

/** The resolved author a renderer draws: name, kind badge, initials and the fallback color, plus the avatar once cached. */
export interface AuthorName {
  readonly name: string
  readonly kind: AuthorKind
  readonly initials: string
  readonly color: AuthorColor
  /** The avatar as a `data:` URL, read from `participants.avatar` and kept on the page; absent renders the initials. */
  readonly avatar?: string | undefined
}

/** The badge word for a kind; a human draws none, so the timeline does not label the person talking. */
const badgeOf = (kind: AuthorKind): string | undefined => (kind === 'human' ? undefined : kind)

const chip = css.class({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  width: '24px',
  height: '24px',
  borderRadius: 'full',
  fontSize: '2xs',
  fontWeight: 'semibold',
  letterSpacing: 'open',
  overflow: 'hidden',
})

/** One background and foreground pair per palette entry: the `-subtle`/`-ink` pairs keep 4.5:1 in both schemes. */
const tint = {
  cobalt: css.class({ background: 'accent-subtle', color: 'accent-ink' }),
  green: css.class({ background: 'success-subtle', color: 'success-ink' }),
  ink: css.class({ background: 'bg-muted', color: 'fg' }),
} satisfies Record<AuthorColor, string>

const avatar = css.class({ width: 'full', height: 'full', objectFit: 'cover' })

const row = css.class({ display: 'inline-flex', alignItems: 'center', gap: 1.5, minWidth: 0 })

const nameStyle = css.class({ color: 'fg-muted', fontSize: '2xs', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' })

const badge = css.class({
  color: 'fg-subtle',
  fontSize: '3xs',
  letterSpacing: 'open',
  borderColor: 'border',
  borderWidth: 'px',
  borderRadius: 'xs',
  paddingInline: 0.75,
  paddingBlock: 0.25,
  textTransform: 'uppercase',
})

/**
 * The author line above a message: circled initials (or the cached avatar), the label the timeline composed, and the
 * kind badge. `aria-label` carries the participant's own name, so a screen reader never reads the initials as words.
 */
export const authorChip = <Message>(h: HtmlBuilder<Message>, options: { readonly author: AuthorName; readonly label: string }): Html => {
  const word = badgeOf(options.author.kind)
  return h.span(
    [h.Class(row), h.DataAttribute('part', 'author')],
    [
      h.span(
        [h.Class(`${chip} ${tint[options.author.color]}`), h.AriaLabel(options.author.name), h.DataAttribute('kind', options.author.kind)],
        options.author.avatar === undefined ? [options.author.initials] : [h.img([h.Class(avatar), h.Src(options.author.avatar), h.Alt('')])],
      ),
      h.span([h.Class(nameStyle)], [options.label]),
      ...(word === undefined ? [] : [h.span([h.Class(badge)], [word])]),
    ],
  )
}
