import type { View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { type Brand, BrandMarks } from '@maocode/web-plugin/provider-icon'
import { type AccountKind, type AccountView, noLocalProfile } from '../contracts.ts'
import type { AccountModelRow } from '../panel-contracts.ts'

/**
 * The AI accounts panel's parts any page can draw (`@maocode/ai-accounts/ui-parts`; not under `./ui/`, which the shell loads as islands): the provider mark, an account's
 * status, the account card of DSH's account rail, a model row a page shows to pick a model for a
 * setting, and the switch. Each takes the page's `h` and the message a press sends, so the page keeps its own state.
 * Ported from `@dshfiles/ai-accounts` 0.1.0 (MIT): `panel-primitives.tsx` (`ProviderGlyph`), `account-group.tsx`,
 * `native-providers-list.tsx`, `account-connection-status.ts`.
 */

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
  opencode: css.class(tileBase, { backgroundColor: 'maker-opencode' }),
  mistral: css.class(tileBase, { backgroundColor: 'maker-mistral' }),
  vibe: css.class(tileBase, { backgroundColor: 'maker-mistral' }),
  copilot: css.class(tileBase, { backgroundColor: 'bg-inverse' }),
  google: css.class(tileBase, { backgroundColor: 'maker-google' }),
  deepseek: css.class(tileBase, { backgroundColor: 'maker-deepseek' }),
  openrouter: css.class(tileBase, { backgroundColor: 'bg-inverse' }),
  key: css.class(tileBase, { backgroundColor: 'bg-inverse' }),
  cube: css.class(tileBase, { backgroundColor: 'bg-muted', '& > [data-mark]': { width: '18px', height: '18px', backgroundColor: 'fg-muted' } }),
} satisfies Record<Brand, string>

/** The mark an account or a provider shows: its CLI's, an API key's provider's, else a key (a provider with none: a cube). */
const accountBrand = (input: { readonly kind?: AccountKind; readonly provider?: string | null }): Brand =>
  BrandMarks.of(input) ?? (input.kind === undefined ? 'cube' : 'key')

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
  const brand = accountBrand(input)
  if (input.size === 'glyph') return BrandMarks.mark(h, { brand, size: 'sm', label: input.label })
  return h.span
    .class(tiles[brand])
    .attr('data-tile', brand)
    .attr('role', 'img')
    .attr('aria-label', input.label)
    .children(BrandMarks.mark(h, { brand, size: 'sm' }))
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
    .attr('data-tip', status.detail ?? undefined)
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
