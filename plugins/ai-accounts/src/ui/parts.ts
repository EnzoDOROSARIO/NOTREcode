import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { type AccountKind, type AccountView, noLocalProfile } from '../contracts.ts'
import type { AccountModelRow } from '../panel-contracts.ts'

/**
 * The AI accounts panel's parts any page can draw (`@maocode/ai-accounts/ui-parts`; not under `./ui/`, which the shell loads as islands): the provider mark, an account's
 * status, the account card of DSH's account rail, a model row a page shows to pick a model for a
 * setting, and the switch. Each takes the page's `h` and the message a press sends, so the page keeps its own state.
 * Ported from `@dshfiles/ai-accounts` 0.1.0 (MIT): `panel-primitives.tsx` (`ProviderGlyph`), `account-group.tsx`,
 * `native-providers-list.tsx`, `account-connection-status.ts`.
 */

// The marks, as DSH's `ProviderGlyph` draws them: a mask painted in the maker's colour; neutral brands take the text
// colour. Each call is literal, so the YumCSS extractor folds it.
const glyph = {
  display: 'inline-flex',
  flex: 'none',
  width: '12px',
  height: '12px',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const
const marks = {
  claude: css.class(glyph, {
    backgroundColor: 'maker-anthropic',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg stroke='black' stroke-linecap='round' stroke-width='2.4'%3E%3Cpath d='M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4'/%3E%3C/g%3E%3C/svg%3E")`,
  }),
  codex: css.class(glyph, {
    backgroundColor: 'maker-openai',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.8956zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z' fill='black' fill-rule='evenodd'/%3E%3C/svg%3E")`,
  }),
  opencode: css.class(glyph, {
    backgroundColor: 'currentColor',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='-72 -42 384 384'%3E%3Cpath d='M180 240H60V120H180V240Z' fill='black' fill-opacity='.45'/%3E%3Cpath d='M180 60H60V240H180V60ZM240 300H0V0H240V300Z' fill='black'/%3E%3C/svg%3E")`,
  }),
  mistral: css.class(glyph, {
    backgroundColor: 'maker-mistral',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 5 5'%3E%3Cpath d='M0 0h1v5H0zM4 0h1v5H4zM1 1h1v1H1zM3 1h1v1H3zM2 2h1v1H2zM1 2h1v1H1zM3 2h1v1H3z' fill='black'/%3E%3C/svg%3E")`,
  }),
  vibe: css.class(glyph, {
    backgroundColor: 'maker-mistral',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M3 5h18v14H3z' fill='none' stroke='black' stroke-width='1.8'/%3E%3Cpath d='m7 10 2.5 2L7 14M12.5 14H17' fill='none' stroke='black' stroke-linecap='round' stroke-width='1.8'/%3E%3C/svg%3E")`,
  }),
  copilot: css.class(glyph, {
    backgroundColor: 'currentColor',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.4.7-4.1-1.4-4.1-1.4-.6-1.4-1.4-1.8-1.4-1.8-1.1-.8.1-.8.1-.8 1.2.1 1.9 1.3 1.9 1.3 1.1 1.9 2.8 1.3 3.5 1 .1-.8.4-1.3.8-1.6-2.7-.3-5.6-1.4-5.6-6a4.7 4.7 0 0 1 1.2-3.2c-.1-.3-.5-1.6.1-3.2 0 0 1-.3 3.3 1.2a11.4 11.4 0 0 1 6 0C17.1 4.9 18.1 5.2 18.1 5.2c.6 1.6.2 2.9.1 3.2a4.7 4.7 0 0 1 1.2 3.2c0 4.6-2.8 5.6-5.5 5.9.4.4.8 1.1.8 2.2v3.4c0 .3.2.7.8.6A12 12 0 0 0 12 .3Z'/%3E%3C/svg%3E")`,
  }),
  deepseek: css.class(glyph, {
    backgroundColor: 'maker-deepseek',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='black' d='M23.7 4.6c-.3-.1-.4.1-.5.3l-.3.3c-.8.8-1.6 1.3-2.7 1.3-1.6-.1-3 .4-4.2 1.7-.3-1.6-1.2-2.5-2.5-3.1-.7-.3-1.4-.6-1.9-1.3-.3-.5-.4-1-.6-1.5-.1-.3-.2-.6-.6-.7-.4 0-.5.3-.7.6-.6 1.2-.9 2.4-.8 3.7.1 2.9 1.3 5.2 3.7 6.8.3.2.3.4.3.6l-.5 1.6c-.1.4-.3.4-.6.3a9.6 9.6 0 0 1-3.1-2.1c-1.5-1.5-2.9-3.1-4.6-4.4l-1.2-.8c-1.7-1.6.2-3 .7-3.2.5-.2.2-.8-1.3-.8S1.5 4 1 4.2c-.8-.2-1.6-.2-2.5-.1l.1.1C1.2 4.5 3 5.6 4.5 7.3c1.6 1.8 3.3 3.5 5.3 4.9 2.5 1.7 5.4 2.6 8.4 2.4 3.4-.2 5.6-2 6.6-5.2.3-1.1.4-2.1.2-3.2-.2-.6-.6-1.1-1.3-1.6z'/%3E%3C/svg%3E")`,
  }),
  key: css.class(glyph, {
    backgroundColor: 'currentColor',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='7.5' cy='15.5' r='5.5'/%3E%3Cpath d='m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3'/%3E%3C/g%3E%3C/svg%3E")`,
  }),
  cube: css.class(glyph, {
    backgroundColor: 'currentColor',
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cg fill='none' stroke='black' stroke-width='1.8' stroke-linejoin='round'%3E%3Cpath d='M12 2 3 7v10l9 5 9-5V7z'/%3E%3Cpath d='m3 7 9 5 9-5M12 12v10'/%3E%3C/g%3E%3C/svg%3E")`,
  }),
}

// DSH's list tile (r7-img3): the brand's square with its mark in white; neutral brands on the ink tile. The tile
// resizes and repaints the mark it holds, which outranks the mark's own single class.
const tileBase = {
  display: 'inline-flex',
  flex: 'none',
  alignItems: 'center',
  justifyContent: 'center',
  width: '32px',
  height: '32px',
  borderRadius: 'md',
  '& > [data-mark]': { width: '18px', height: '18px', backgroundColor: 'accent-fg' },
} as const
const tiles = {
  claude: css.class(tileBase, { backgroundColor: 'maker-anthropic' }),
  codex: css.class(tileBase, { backgroundColor: 'bg-inverse' }),
  opencode: css.class(tileBase, { backgroundColor: 'accent' }),
  mistral: css.class(tileBase, { backgroundColor: 'maker-mistral' }),
  vibe: css.class(tileBase, { backgroundColor: 'maker-mistral' }),
  copilot: css.class(tileBase, { backgroundColor: 'bg-inverse' }),
  deepseek: css.class(tileBase, { backgroundColor: 'maker-deepseek' }),
  key: css.class(tileBase, { backgroundColor: 'bg-inverse' }),
  cube: css.class(tileBase, { backgroundColor: 'bg-muted', '& > [data-mark]': { width: '18px', height: '18px', backgroundColor: 'fg-muted' } }),
}

type Brand = keyof typeof marks

/** The mark an account or a provider shows: its CLI's, an API key's provider's, else a key (a provider with none: a cube). */
const brandOf = (input: { readonly kind?: AccountKind; readonly provider?: string | null }): Brand => {
  const provider = input.provider ?? ''
  const byProvider = new Map<string, Brand>([
    ['anthropic', 'claude'],
    ['openai', 'codex'],
    ['mistral', 'mistral'],
    ['deepseek', 'deepseek'],
    ['opencode-go', 'opencode'],
  ])
  if (input.kind === undefined) return byProvider.get(provider) ?? 'cube'
  if (input.kind === 'api') return byProvider.get(provider) ?? 'key'
  return input.kind
}

const kindLabels = {
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode Go',
  copilot: 'GitHub Copilot',
  vibe: 'Vibe CLI',
  api: 'API key',
} satisfies Record<AccountKind, string>

/** A provider's mark: the 12 px glyph beside a name, or DSH's 32 px tile at the head of a card. */
const providerMark = <M>(
  h: Html.Tags<M>,
  input: { readonly kind?: AccountKind; readonly provider?: string | null; readonly size: 'glyph' | 'tile'; readonly label: string },
) => {
  const brand = brandOf(input)
  if (input.size === 'glyph') return h.span.class(marks[brand]).attr('data-mark', brand).attr('role', 'img').attr('aria-label', input.label)
  return h.span
    .class(tiles[brand])
    .attr('data-tile', brand)
    .attr('role', 'img')
    .attr('aria-label', input.label)
    .children(h.span.class(marks[brand]).attr('data-mark', brand).attr('aria-hidden', 'true'))
}

/** DSH's health of an account: one dot, and words only when it is not healthy. */
/** A month, day and time in the reader's locale: when an account was checked or a window resets. */
const momentText = (millis: number): string =>
  new Date(millis).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

type AccountHealth = 'healthy' | 'limited' | 'down' | 'unchecked' | 'checking'

interface AccountStatus {
  readonly health: AccountHealth
  /** `Connected`, `Limit reached`, `Sign-in expired`, `Unconfirmed`, `No local profile`, `Not checked`, `Checking…`. */
  readonly label: string
  /** What the card's second line says after the plan: the login method, else what the last check knows. */
  readonly identity: string
  /** The last check's own words (its recovery path), for the status's tooltip. */
  readonly detail: string | null
}

/**
 * Port of DSH's `AccountConnection.status`, over the recorded readings `accounts.list` answers. A check that ran but
 * could not confirm the sign-in is `Unconfirmed`, never `Not checked` (owner round 13), and nothing claims credentials
 * the reading never saw.
 */
const accountStatus = (view: AccountView): AccountStatus => {
  const auth = view.auth
  const method = auth?.method ?? null
  const detail = auth?.detail ?? null
  // Nothing to probe on this machine: the account offers to adopt the login here instead (`Adopt this login`).
  if (method === noLocalProfile) return { health: 'unchecked', label: 'No local profile', identity: 'No local profile', detail }
  if (auth?.state === 'unauthenticated') return { health: 'down', label: 'Sign-in expired', identity: method ?? 'Not signed in', detail }
  const signedIn = auth?.state === 'authenticated' || (view.account.kind === 'api' && view.account.secret !== null)
  if (view.quota?.exhausted === true) return { health: 'limited', label: 'Limit reached', identity: method ?? 'Signed in', detail: view.quota.reason ?? detail }
  if (signedIn) return { health: 'healthy', label: 'Connected', identity: method ?? (view.account.kind === 'api' ? 'API key' : 'Signed in'), detail }
  if (auth?.state === 'unknown') return { health: 'unchecked', label: 'Unconfirmed', identity: method ?? 'Sign-in unconfirmed', detail }
  return { health: 'unchecked', label: 'Not checked', identity: 'Not checked yet', detail }
}

/** The status while a check runs: shown at once, so the press is never seconds of nothing. */
const checkingStatus = (status: AccountStatus): AccountStatus => ({ ...status, health: 'checking', label: 'Checking…' })

const dotStyles = {
  dot: css.class({
    display: 'inline-flex',
    flex: 'none',
    width: '8px',
    height: '8px',
    borderRadius: 'full',
    backgroundColor: 'fg-subtle',
    '&[data-health="healthy"]': { backgroundColor: 'success' },
    '&[data-health="limited"]': { backgroundColor: 'warning' },
    '&[data-health="down"]': { backgroundColor: 'danger' },
    '&[data-health="checking"]': { backgroundColor: 'accent' },
  }),
  words: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    fontSize: '2xs',
    color: 'fg-muted',
    '&[data-health="limited"]': { color: 'warning-ink' },
    '&[data-health="down"]': { color: 'danger-ink' },
  }),
}

/** The status dot: alone while healthy (its words for assistive tech), with its words in its colour otherwise. */
const statusDot = <M>(h: Html.Tags<M>, status: AccountStatus, options: { readonly words: 'always' | 'unhealthy' }) => {
  const dot = h.span.class(dotStyles.dot).attr('data-health', status.health).attr('aria-hidden', 'true')
  const words = h.span
    .class(dotStyles.words)
    .attr('data-health', status.health)
    .attr('data-status', status.label)
    .attr('title', status.detail ?? undefined)
  if (options.words === 'unhealthy' && (status.health === 'healthy' || status.health === 'unchecked'))
    return words.attr('aria-label', status.label).children(dot)
  return words.attr('role', status.health === 'checking' ? 'status' : undefined).children(dot, status.label)
}

const cardStyles = {
  card: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minWidth: 0,
    paddingBlock: 1.5,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    transitionProperty: 'border-color, background-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
    _hover: { borderColor: 'border-strong' },
    '&[aria-current="true"]': { borderColor: 'selected-edge', backgroundColor: 'bg-active' },
  }),
  select: css.class({
    display: 'flex',
    flex: '1 1 auto',
    alignItems: 'center',
    gap: 1.5,
    minWidth: 0,
    minHeight: '32px',
    padding: 0,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    phone: { minHeight: '44px' },
  }),
  text: css.class({ display: 'flex', flex: '1 1 auto', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  name: css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'sm', fontWeight: 'medium' }),
  meta: css.class({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '2xs', color: 'fg-muted' }),
}

/**
 * One account as DSH's rail draws it: the tile, the name, `provider · identity`, one status dot (words when it is not
 * healthy) and the page's own trailing control (`actions`, a ⋯ menu in the panel, a switch in Settings).
 */
const accountCard = <M>(
  h: Html.Tags<M>,
  input: {
    readonly view: AccountView
    readonly selected: boolean
    readonly onSelect: M
    readonly actions?: View.Children<M>
    /** `plan`: the second line is the identity (the panel); `provider`: `Provider · identity` (Settings). */
    readonly detail: 'plan' | 'provider'
  },
) => {
  const account = input.view.account
  const status = accountStatus(input.view)
  const meta = input.detail === 'provider' ? `${kindLabels[account.kind]} · ${status.identity}` : status.identity
  return h.li
    .key(account.id)
    .class(cardStyles.card)
    .attr('data-account-card', account.id)
    .attr('data-health', status.health)
    .attr('aria-current', input.selected ? 'true' : undefined)
    .children(
      h.button
        .attr('type', 'button')
        .attr('data-account-select', account.id)
        .attr('aria-label', `Select ${account.displayName}`)
        .attr('aria-current', input.selected ? 'true' : undefined)
        .class(cardStyles.select)
        .on('click', input.onSelect)
        .children(
          providerMark(h, { kind: account.kind, provider: account.provider, size: 'tile', label: kindLabels[account.kind] }),
          h.span.class(cardStyles.text).children(h.span.class(cardStyles.name).children(account.displayName), h.span.class(cardStyles.meta).children(meta)),
        ),
      statusDot(h, status, { words: 'unhealthy' }),
      ...(input.actions ?? []),
    )
}

const switchStyles = {
  target: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _disabled: { cursor: 'default', opacity: 0.6 },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    phone: { minHeight: '44px', minWidth: '44px' },
    touch: { minHeight: '44px', minWidth: '44px' },
  }),
  track: css.class({
    position: 'relative',
    flex: 'none',
    width: '32px',
    height: '18px',
    borderRadius: 'full',
    backgroundColor: 'border-strong',
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
    '&::after': {
      content: '""',
      position: 'absolute',
      top: '2px',
      left: '2px',
      width: '14px',
      height: '14px',
      borderRadius: 'round',
      backgroundColor: 'bg-raised',
      boxShadow: 'control',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
      transitionTimingFunction: 'out',
    },
    '[aria-checked="true"] > &': { backgroundColor: 'control-on', '&::after': { transform: 'translateX(14px)' } },
  }),
}

/** The settings switch (a 32 × 18 track) with its words before it, as DSH's "Show this account" reads. */
const switchControl = <M>(
  h: Html.Tags<M>,
  input: {
    readonly id: string
    readonly label: string
    readonly checked: boolean
    readonly onToggle: M
    readonly disabled?: boolean
    readonly showLabel: boolean
  },
) =>
  h.button
    .attr('type', 'button')
    .attr('role', 'switch')
    .attr('id', input.id)
    .attr('aria-checked', String(input.checked))
    .attr('aria-label', input.label)
    .attr('disabled', input.disabled === true ? '' : undefined)
    .class(switchStyles.target)
    .on('click', input.onToggle)
    .children(...(input.showLabel ? [input.label] : []), h.span.class(switchStyles.track).attr('aria-hidden', 'true'))

/** `272k`, `1M`: a token count the way DSH's context column writes it. */
const formatTokens = (tokens: number): string => (tokens >= 1_000_000 ? `${Number((tokens / 1_000_000).toFixed(1))}M` : `${Math.round(tokens / 1000)}k`)

/** `High`, `Medium`: an effort id with its capital, as DSH's selects list them. */
const effortLabel = (effort: string): string => `${effort.slice(0, 1).toUpperCase()}${effort.slice(1)}`

const rowStyles = {
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '36px',
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-selected="true"]': { backgroundColor: 'bg-active' },
    phone: { minHeight: '44px' },
  }),
  star: css.class({ flex: 'none', width: '12px', color: 'fg-subtle', '&[data-favorite="true"]': { color: 'warning' } }),
  name: css.class({ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 'medium' }),
  facts: css.class({ flex: 'none', color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
}

/**
 * One model of an account as a page shows it to pick a model for a setting: the star, the provider's mark, the name and
 * its effort and window, one press to pick it. The data is `accounts.modelSettings`' row.
 */
const modelRow = <M>(h: Html.Tags<M>, input: { readonly row: AccountModelRow; readonly kind: AccountKind; readonly selected: boolean; readonly onPick: M }) => {
  const row = input.row
  const effort = row.effort ?? row.autoEffort
  const window = row.contextWindowOverride ?? row.contextWindow
  const facts = [effort === null ? null : effortLabel(effort), window === null ? null : formatTokens(window)].filter(fact => fact !== null).join(' · ')
  return h.button
    .attr('type', 'button')
    .attr('role', 'option')
    .attr('aria-selected', String(input.selected))
    .attr('data-model-row', row.id)
    .class(rowStyles.row)
    .on('click', input.onPick)
    .children(
      h.span
        .class(rowStyles.star)
        .attr('data-favorite', String(row.favorite))
        .attr('aria-hidden', 'true')
        .children(row.favorite ? '★' : ''),
      providerMark(h, { kind: input.kind, size: 'glyph', label: kindLabels[input.kind] }),
      h.span.class(rowStyles.name).children(row.id),
      h.span.class(rowStyles.facts).children(facts),
    )
}

export class AccountParts {
  static readonly kindLabels = kindLabels
  static readonly providerMark = providerMark
  static readonly momentText = momentText
  static readonly accountStatus = accountStatus
  static readonly checkingStatus = checkingStatus
  static readonly statusDot = statusDot
  static readonly accountCard = accountCard
  static readonly switchControl = switchControl
  static readonly formatTokens = formatTokens
  static readonly effortLabel = effortLabel
  static readonly modelRow = modelRow
}
