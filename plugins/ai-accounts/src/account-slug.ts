import { AccountNames } from './account-names.ts'
import type { AccountKind } from './contracts.ts'

/**
 * The default account id: `<provider>-<label slug>`, so an account is named for what it is (`claude-a`, `claude-r`,
 * `opencode-go-mathias`) instead of for the route it was imported from. The label is the display name without the
 * provider's own words ("Claude A" → `claude-a`, "GitHub Copilot 1" → `copilot-1`), or the instance id's label when a
 * row carries no name. A collision takes a numeric suffix (`claude-a-1`), so an import of two rows never has to fail
 * on a name. One rule, used by the DSH import, `accounts.add` and the id migration.
 */

/** The provider an account's id starts with: the kind for a CLI login, the models provider for an API key. */
const providerOf = (account: { readonly kind: AccountKind; readonly provider: string | null }): string =>
  account.kind === 'api' ? (account.provider ?? 'api') : account.kind

/** Lower-case words joined by single dashes, at most 48 characters so a numeric suffix still fits an account id. */
const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/-{2,}/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48)

/** The provider's name as its maker writes it, and what a display name may lead with (`GitHub Copilot` for a copilot login). */
const labelFor = (account: { readonly kind: AccountKind; readonly provider: string | null }) =>
  account.kind === 'copilot' ? [AccountNames.provider(account), 'GitHub Copilot'] : [AccountNames.provider(account)]

/** `label` without the provider's own leading words: "Claude A" → "a", "GitHub Copilot 1" → "1", "CodexEmiAlex" → "EmiAlex". */
const withoutProvider = (label: string, providerLabels: ReadonlyArray<string>) => {
  for (const providerLabel of providerLabels) {
    const words = providerLabel
      .toLowerCase()
      .split(/[^a-z0-9]+/u)
      .filter(word => word !== '')
      .join('[\\s_-]*')
    if (words === '') continue
    const stripped = label.replace(new RegExp(`^\\s*${words}[\\s_-]*`, 'iu'), '')
    if (stripped !== label) return stripped
  }
  return label
}

/** The account id `<provider>-<label slug>`; the provider alone when the label says nothing beyond it. */
const of = (options: { readonly provider: string; readonly label: string | undefined }) => {
  const words = slugify(options.label ?? '')
  return words === '' ? options.provider : `${options.provider}-${words}`
}

/**
 * The label a default id is built from: the display name when it is a name, else the source id without its provider
 * words and route hash (`claude_work_c956…` → `work`, `codex-alex2` → `alex2`).
 */
const labelOf = (options: {
  readonly displayName: string | null
  readonly source: string | undefined
  readonly account: { readonly kind: AccountKind; readonly provider: string | null }
}) => {
  const spoken = labelFor(options.account)
  const displayName = options.displayName === null ? '' : options.displayName.trim()
  if (displayName !== '' && !AccountNames.describes(displayName)) return withoutProvider(displayName, spoken)
  const source = (options.source ?? '').replace(/_[0-9a-f]{32}$/u, '')
  return source === '' ? '' : withoutProvider(source, spoken)
}

/** The first free id: the base itself, else `<base>-1`, `<base>-2`… */
const unique = (base: string, taken: ReadonlySet<string>) => {
  if (!taken.has(base)) return base
  for (let suffix = 1; ; suffix += 1) {
    const candidate = `${base}-${suffix}`
    if (!taken.has(candidate)) return candidate
  }
}

export const AccountSlug = { of, labelOf, providerOf, unique } as const
