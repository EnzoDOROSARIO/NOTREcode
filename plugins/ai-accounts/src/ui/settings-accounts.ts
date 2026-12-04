import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import {
  type Account,
  AccountKind,
  AccountView,
  accountsAdd,
  accountsAdopt,
  accountsDetect,
  accountsList,
  accountsLogin,
  accountsQuota,
  accountsStatus,
  DetectedLogin,
  LoginInstructions,
  type QuotaWindow,
} from '../contracts.ts'
import { accountsImportFrom, ImportResult, type ImportRow } from '../import-contracts.ts'
import type { IslandModule } from '@maocode/web-plugin'
import { Context, Effect, Schema } from 'effect'
import { copyText, CopyUnavailable } from '@maocode/web-plugin/clipboard'
import { AccountParts } from './parts.ts'
import { inlineError, settingsPanel } from '@maocode/web-plugin/design'
import { css } from '@maocode/design/css'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { buttonClasses } from '@maocode/web-plugin/button-classes'

/**
 * Settings › Accounts as an Effect UI component: the CLI logins detected on this machine, one row per account with its
 * sign-in state and quota, the exact command that signs it in, and the forms that add an account or an API key. It reads
 * and writes through `accounts.*` only, so the browser never runs a provider CLI and never sees a token
 * (`plans/onboarding.md`, chunk I).
 */

const CliKind = Schema.Literals(['claude', 'codex', 'opencode', 'copilot', 'vibe'])
type CliKind = typeof CliKind.Type

/** The order `accounts.detect` reports logins in, with the label each row uses. */
const cliKinds: ReadonlyArray<CliKind> = ['claude', 'codex', 'opencode', 'copilot', 'vibe']

const kindLabels = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  copilot: 'GitHub Copilot CLI',
  vibe: 'Mistral Vibe',
  api: 'API key',
} satisfies Record<AccountKind, string>

const authText = (view: AccountView): 'signed in' | 'signed out' | 'unchecked' => {
  if (view.auth === null) return 'unchecked'
  if (view.auth.state === 'authenticated') return 'signed in'
  if (view.auth.state === 'unauthenticated') return 'signed out'
  return 'unchecked'
}

/** The env reference an API-key account resolves: the value stays in the server's environment, never here. */
const secretExport = (account: Account): string => `export MAOCODE_SECRET_${(account.secret ?? 'secret:API_KEY').slice('secret:'.length)}=…`

/** The one line to run, in a terminal where this CLI lives; the browser never runs it. */
const loginLine = (account: Account, instructions: LoginInstructions | undefined): string =>
  account.kind === 'api' ? secretExport(account) : (instructions?.shell ?? '')

const resetText = (millis: number): string => `resets ${AccountParts.momentText(millis)}`

/** What is left of a money window, which is the number a cap is actually about; nothing without an amount. */
const leftText = (used: number | undefined, limit: number | undefined, currency: string | undefined): string =>
  used === undefined || limit === undefined || currency === undefined ? '' : `${Math.max(0, limit - used).toFixed(2)} ${currency} left`

/** Why routing skips the account and what lifts it: the reset, a top-up, or another account. */
const exhaustedText = (until: number | null): string =>
  `Quota spent, so routing skips this account${until === null ? '' : ` until ${AccountParts.momentText(until)}`}. Wait for the reset, top up, or add another account.`

const styles = {
  // One bordered list, a hairline between kinds: DSH's settings rows and Linear's integrations, not a card per CLI.
  kinds: css.class({
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    listStyle: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
  }),
  kind: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 1.5,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  kindHead: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1.5,
    flexWrap: 'wrap',
    minHeight: '32px',
    phone: { minHeight: '44px' },
  }),
  kindName: css.class({ fontSize: 'md', fontWeight: 'medium' }),
  toolbar: css.class({ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }),
  disclosure: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    minHeight: '28px',
    paddingInline: 0.75,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { minHeight: '44px' },
  }),
  banner: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 2,
    flexWrap: 'wrap',
    paddingBlock: 1,
    paddingInline: 1.5,
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    fontSize: 'sm',
  }),
  account: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'dashed', borderTopColor: 'border', paddingTop: 1 },
  }),
  row: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  name: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'md' }),
  meta: css.class({ color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
  // A state dot and a word, as DSH's account rows read: no pill.
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    fontSize: 'xs',
    color: 'fg-muted',
    '&::before': { content: '""', width: '6px', height: '6px', borderRadius: 'full', backgroundColor: 'fg-subtle' },
    '&[data-auth="signed in"]::before': { backgroundColor: 'success' },
    '&[data-auth="signed out"]::before': { backgroundColor: 'danger' },
  }),
  windows: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  window: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'xs', color: 'fg-muted' }),
  left: css.class({ color: 'fg' }),
  meter: css.class({ height: '6px', borderRadius: 'full', backgroundColor: 'bg-muted', overflow: 'hidden' }),
  fill: css.class({
    height: '100%',
    backgroundColor: 'accent',
    '&[data-state="alert"]': { backgroundColor: 'warning' },
    '&[data-state="exhausted"]': { backgroundColor: 'danger' },
  }),
  shell: css.class({
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    fontFamily: 'mono',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }),
  form: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    paddingBlock: 1.5,
    paddingInline: 2,
  }),
  fields: css.class({ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'flex-end', phone: { flexDirection: 'column', alignItems: 'stretch' } }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, flex: '1 1 12rem', fontSize: 'xs', color: 'fg-muted' }),
  input: css.class({
    width: '100%',
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontSize: 'md',
    phone: { minHeight: '44px' },
  }),
}

const AccountsModel = Schema.Struct({
  logins: Schema.Array(DetectedLogin),
  accounts: Schema.Array(AccountView),
  /** The sign-in instructions last read per account id: the shell line the user copies, or an API key's env reference. */
  instructions: Schema.Record(Schema.String, LoginInstructions),
  /** The add panel shows the CLI kinds and the API-key form. */
  adding: Schema.Boolean,
  provider: Schema.String,
  alias: Schema.String,
  /** The account whose login line was copied last, so its row can say so. */
  copied: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
  /** The accounts whose sign-in details are open: presentation state, read as data like every other. */
  opened: Schema.Array(Schema.String),
  /** What DSH already signed in, as the last preview read it; null when there is no DSH store or the caller may not read it. */
  dsh: Schema.NullOr(ImportResult),
  /** The DSH review panel is open. */
  reviewing: Schema.Boolean,
})

export const AccountsMessage = UiSchema.TaggedEnum({
  Loaded: {
    logins: Schema.Array(DetectedLogin),
    accounts: Schema.Array(AccountView),
    instructions: Schema.Array(LoginInstructions),
    dsh: Schema.optionalKey(Schema.NullOr(ImportResult)),
  },
  Failed: { message: Schema.String },
  /** Adopting detected logins, adding a CLI account and reading its instructions end here: the rows reload afterwards. */
  Added: { instructions: Schema.Array(LoginInstructions) },
  ClickedAddPanel: {},
  ClickedAdopt: { kinds: Schema.Array(CliKind) },
  ClickedAdd: { kind: AccountKind },
  ClickedCheck: { account: Schema.String },
  ClickedAddApiKey: {},
  ClickedCopy: { account: Schema.String, shell: Schema.String },
  Copied: { account: Schema.String },
  TypedProvider: { value: Schema.String },
  TypedAlias: { value: Schema.String },
  /** An account's Details disclosure was pressed: its sign-in prose shown, or hidden again. */
  ToggledDetails: { account: Schema.String },
  /** Open AI accounts: the panel holding each account's usage, models and settings, instead of a copy of it here. */
  ClickedOpenPanel: {},
  ClickedImportReview: {},
  ClickedImportApply: {},
  /** The accounts DSH signed in were created: the rows reload, and the review closes. */
  Imported: {},
})
type AccountsMessage = typeof AccountsMessage.Type

/**
 * What a write tells its host: an account was adopted, added or checked, so a first-run step that reads it can re-check.
 * The Settings section ignores it (its own rows are the DOM); the first-run card reloads its checklist on it.
 */
export const AccountsEvents = UiSchema.TaggedEnum({
  Changed: {},
  /** The page's own `IslandEvents.OpenPanel`: Settings opens the AI accounts panel on it. */
  OpenPanel: { kind: Schema.String, params: Schema.Record(Schema.String, Schema.Json) },
})

const failed = (error: unknown) => Effect.succeed(AccountsMessage.Failed({ message: describeError(error) }))

type Kernel = Context.Service.Shape<typeof KernelClient>

/** The logins on this machine, the stored accounts, and the sign-in line of every account not signed in yet. */
const readAccounts = (client: Kernel) =>
  Effect.gen(function* () {
    // The DSH preview reads one bounded metadata file and is refused to anyone but the owner: no store, no banner.
    const [detection, accounts, dsh] = yield* Effect.all([
      client.invoke(accountsDetect, {}),
      client.invoke(accountsList, {}),
      client.invoke(accountsImportFrom, { source: 'dsh' }).pipe(Effect.orElseSucceed(() => null)),
    ])
    const instructions = yield* Effect.forEach(
      accounts.filter(view => view.auth?.state !== 'authenticated'),
      view => client.invoke(accountsLogin, { account: view.account.id }),
      { concurrency: 'unbounded' },
    )
    return AccountsMessage.Loaded({ logins: detection.logins, accounts, instructions, dsh })
  }).pipe(Effect.catch(error => failed(error)))

export class LoadAccounts extends Command.Service<LoadAccounts>()('accounts/LoadAccounts', {
  args: {},
  success: AccountsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () => readAccounts(client)
    }),
  )
}

/** Adopt each login, record its status, and read the sign-in line of any that still needs one. */
export class AdoptLogins extends Command.Service<AdoptLogins>()('accounts/AdoptLogins', {
  args: { kinds: Schema.Array(CliKind) },
  success: AccountsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ kinds }: { readonly kinds: ReadonlyArray<CliKind> }) =>
        Effect.gen(function* () {
          const { adopted } = yield* client.invoke(accountsAdopt, { kinds })
          const instructions = yield* Effect.forEach(
            adopted,
            account =>
              Effect.gen(function* () {
                yield* client.invoke(accountsStatus, { account: account.id })
                return yield* client.invoke(accountsLogin, { account: account.id })
              }),
            { concurrency: 'unbounded' },
          )
          return AccountsMessage.Added({ instructions })
        }).pipe(Effect.catch(error => failed(error)))
    }),
  )
}

/** `accounts.add { kind }` (a private 0700 profile), then the line that signs it in. */
export class AddAccount extends Command.Service<AddAccount>()('accounts/AddAccount', {
  args: { kind: AccountKind },
  success: AccountsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ kind }: { readonly kind: AccountKind }) =>
        Effect.gen(function* () {
          const account = yield* client.invoke(accountsAdd, { kind })
          return AccountsMessage.Added({ instructions: [yield* client.invoke(accountsLogin, { account: account.id })] })
        }).pipe(Effect.catch(error => failed(error)))
    }),
  )
}

/** An API-key account stores the `secret:ALIAS` reference and its provider prefix; the key itself never comes here. */
class AddApiKey extends Command.Service<AddApiKey>()('accounts/AddApiKey', {
  args: { provider: Schema.String, alias: Schema.String },
  success: AccountsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ provider, alias }: { readonly provider: string; readonly alias: string }) =>
        Effect.gen(function* () {
          const account = yield* client.invoke(accountsAdd, { kind: 'api', provider, secret: `secret:${alias}` })
          return AccountsMessage.Added({ instructions: [yield* client.invoke(accountsLogin, { account: account.id })] })
        }).pipe(Effect.catch(error => failed(error)))
    }),
  )
}

/** "Check again": the CLI's status, then its quota, then the rows read both back. */
export class CheckAccount extends Command.Service<CheckAccount>()('accounts/CheckAccount', {
  args: { account: Schema.String },
  success: AccountsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ account }: { readonly account: string }) =>
        Effect.gen(function* () {
          yield* client.invoke(accountsStatus, { account })
          yield* client.invoke(accountsQuota, { account })
          return yield* readAccounts(client)
        }).pipe(Effect.catch(error => failed(error)))
    }),
  )
}

/** `accounts.importFrom { source: 'dsh', apply: true }`: each DSH account on the CLI home DSH already signed in. */
export class ImportFromDsh extends Command.Service<ImportFromDsh>()('accounts/ImportFromDsh', {
  args: {},
  success: AccountsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(accountsImportFrom, { source: 'dsh', apply: true }).pipe(
          Effect.as(AccountsMessage.Imported()),
          Effect.catch(error => failed(error)),
        )
    }),
  )
}

/** Copy the exact line: the component writes only the text it shows. */
export class CopyShell extends Command.Service<CopyShell>()('accounts/CopyShell', {
  args: { account: Schema.String, shell: Schema.String },
  success: AccountsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ account, shell }: { readonly account: string; readonly shell: string }): Effect.Effect<AccountsMessage> =>
      copyText(shell).pipe(
        Effect.flatMap(copied =>
          copied
            ? Effect.succeed<AccountsMessage>(AccountsMessage.Copied({ account }))
            : Effect.succeed<AccountsMessage>(
                AccountsMessage.Failed({
                  message: describeError(new CopyUnavailable({ message: 'could not copy the line', hint: 'Select the line and copy it by hand.' })),
                }),
              ),
        ),
      ),
    ),
  )
}

const AccountsDef = Html.component({
  name: 'Accounts',
  /**
   * The id prefix this drawing owns: `accounts` in Settings, `onboarding-accounts` inside the first-run card, so two
   * live drawings never share an element id. Optional because a Settings island mounts with no props.
   */
  props: Schema.Struct({ scope: Schema.optionalKey(Schema.String) }),
  model: AccountsModel,
  message: AccountsMessage,
  events: AccountsEvents,
})

const isPending = (login: DetectedLogin) => login.adoptable && login.account === null

type H = Html.Tags<AccountsMessage>

const windowBar = (h: H, { label, usedPercent, resetsAt, used, limit, currency }: QuotaWindow) => {
  const amounts = used === undefined || limit === undefined || currency === undefined ? '' : ` · ${used.toFixed(2)} / ${limit.toFixed(2)} ${currency}`
  const left = leftText(used, limit, currency)
  return h.div.class(styles.window).children(
    h.span.children(`${label}${amounts} · ${Math.round(usedPercent)}% used${resetsAt === null ? '' : ` · ${resetText(resetsAt)}`}`),
    left === '' ? null : h.span.class(styles.left).children(left),
    h.div.class(styles.meter).children(
      h.div
        .class(styles.fill)
        .attr('data-state', usedPercent >= 100 ? 'exhausted' : usedPercent >= 80 ? 'alert' : 'ok')
        .attr('style', `width: ${Math.min(100, Math.max(0, usedPercent))}%`),
    ),
  )
}

export const AccountsNoDeps = AccountsDef.make({
  init: $ =>
    $.set({
      logins: [],
      accounts: [],
      instructions: {},
      adding: false,
      provider: '',
      alias: '',
      copied: '',
      busy: false,
      error: '',
      opened: [],
      dsh: null,
      reviewing: false,
    }).run(LoadAccounts.make()),
  update: {
    Loaded: ($, { logins, accounts, instructions, dsh }) =>
      $.evolve({
        logins,
        accounts,
        dsh: dsh ?? null,
        // A load is the full truth: a sign-in that succeeded drops the line it no longer needs.
        instructions: Object.fromEntries(instructions.map(instruction => [instruction.account, instruction])),
        busy: false,
        error: '',
      }),
    Added: ($, { instructions }) =>
      $.evolve({
        instructions: current => ({ ...current, ...Object.fromEntries(instructions.map(instruction => [instruction.account, instruction])) }),
        adding: false,
        provider: '',
        alias: '',
        busy: false,
        error: '',
      })
        .emit(AccountsEvents.Changed())
        .run(LoadAccounts.make()),
    ClickedAddPanel: $ => $.evolve({ adding: open => !open, error: '' }),
    ClickedAdopt: ($, { kinds }) => $.evolve({ busy: true }).run(AdoptLogins.make({ kinds })),
    ClickedAdd: ($, { kind }) => $.evolve({ busy: true, adding: false }).run(AddAccount.make({ kind })),
    ClickedAddApiKey: $ => $.evolve({ busy: true }).run(AddApiKey.make({ provider: $.model.provider.trim(), alias: $.model.alias.trim() })),
    ClickedCheck: ($, { account }) => $.evolve({ busy: true, copied: '' }).run(CheckAccount.make({ account })),
    ClickedCopy: ($, { account, shell }) => $.run(CopyShell.make({ account, shell })),
    Copied: ($, { account }) => $.evolve({ copied: account }),
    TypedProvider: ($, { value }) => $.evolve({ provider: value }),
    TypedAlias: ($, { value }) => $.evolve({ alias: value }),
    ToggledDetails: ($, { account }) => $.evolve({ opened: open => (open.includes(account) ? open.filter(each => each !== account) : [...open, account]) }),
    ClickedOpenPanel: $ => $.emit(AccountsEvents.OpenPanel({ kind: 'ai-accounts', params: {} })),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ClickedImportReview: $ => $.evolve({ reviewing: open => !open, error: '' }),
    ClickedImportApply: $ => $.evolve({ busy: true }).run(ImportFromDsh.make()),
    Imported: $ => $.evolve({ busy: false, reviewing: false, error: '' }).emit(AccountsEvents.Changed()).run(LoadAccounts.make()),
  },
  view: (h, model) => {
    const scope = h.props.scope ?? 'accounts'
    const id = (name: string) => `${scope}-${name}`
    const pending = model.logins.filter(isPending)
    const empty = model.logins.length === 0 && model.accounts.length === 0
    const accountRow = (view: AccountView) => {
      const account = view.account
      const line = loginLine(account, model.instructions[account.id])
      const state = authText(view)
      const windows = view.quota?.windows ?? []
      const prose = line === '' ? '' : (model.instructions[account.id]?.instructions ?? '')
      const open = model.opened.includes(account.id)
      return h.div
        .attr('data-account', account.id)
        .attr('data-auth', state)
        .class(styles.account)
        .children(
          h.div.class(styles.row).children(
            h.div
              .class(styles.name)
              .children(
                h.span.children(account.displayName),
                h.span.class(styles.meta).children(`${kindLabels[account.kind]} · ${account.id}${account.host === 'local' ? '' : ` · ${account.host}`}`),
              ),
            h.span
              .attr('id', id(`auth-${account.id}`))
              .attr('data-auth', state)
              .class(styles.chip)
              .children(state),
          ),
          windows.length === 0
            ? h.p
                .attr('id', id(`quota-${account.id}`))
                .class(styles.note)
                .children(view.quota === null ? '' : (view.quota.reason ?? 'This CLI exposes no usage window.'))
            : h.div
                .attr('id', id(`quota-${account.id}`))
                .class(styles.windows)
                .children(
                  ...windows.map(window => windowBar(h, window)),
                  view.quota?.reason == null ? null : h.p.class(styles.note).children(view.quota.reason),
                ),
          view.quota?.exhausted === true
            ? h.p
                .attr('id', id(`exhausted-${account.id}`))
                .attr('data-state', 'exhausted')
                .class(styles.note)
                .children(exhaustedText(view.quota.exhaustedUntil))
            : null,
          line === '' ? null : h.pre.class(styles.shell).children(h.code.attr('id', id(`login-${account.id}`)).children(line)),
          h.div.class(styles.actions).children(
            line === ''
              ? null
              : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedCopy({ account: account.id, shell: line }) })
                  .attr('id', id(`copy-${account.id}`))
                  .class(buttonClasses.secondarySm)
                  .children(model.copied === account.id ? 'Copied' : 'Copy'),
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedCheck({ account: account.id }) })
              .attr('id', id(`check-${account.id}`))
              .class(buttonClasses.secondarySm)
              .children('Check again'),
            // Linear's "How to fix": the long sign-in prose waits behind a quiet disclosure; the line above is the action.
            prose === ''
              ? null
              : h.button
                  .attr('type', 'button')
                  .attr('id', id(`details-${account.id}`))
                  .attr('aria-expanded', String(open))
                  .class(styles.disclosure)
                  .on('click', () => AccountsMessage.ToggledDetails({ account: account.id }))
                  .children('Details'),
          ),
          open && prose !== ''
            ? h.p
                .attr('id', id(`details-body-${account.id}`))
                .class(styles.note)
                .children(prose)
            : null,
        )
    }
    const kindRow = (kind: CliKind) => {
      const detected = pending.filter(login => login.kind === kind)
      const mine = model.accounts.filter(view => view.account.kind === kind)
      const hint = model.logins.find(login => login.kind === kind && !login.adoptable)
      return h.li
        .attr('data-kind', kind)
        .class(styles.kind)
        .children(
          h.div.class(styles.kindHead).children(
            h.span.class(styles.kindName).children(kindLabels[kind]),
            detected.length > 0
              ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAdopt({ kinds: [kind] }) })
                  .attr('id', id(`adopt-${kind}`))
                  .class(buttonClasses.primarySm)
                  .children('Use this login')
              : mine.length === 0
                ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAdd({ kind }) })
                    .attr('id', id(`add-${kind}`))
                    .class(buttonClasses.secondarySm)
                    .children(`Add ${kindLabels[kind]}`)
                : null,
          ),
          ...mine.map(accountRow),
          hint === undefined ? null : h.p.attr('data-hint', kind).class(styles.note).children(hint.hint),
        )
    }
    const apiAccounts = model.accounts.filter(view => view.account.kind === 'api')
    const dshRows = model.dsh?.rows ?? []
    const importable = dshRows.filter(row => row.action === 'home' || row.action === 'secret')
    const staying = dshRows.filter(row => row.action === 'skipped')
    const dshRow = (row: ImportRow) =>
      h.li
        .attr('data-dsh-row', row.sourceId)
        .class(styles.account)
        .children(
          h.div
            .class(styles.name)
            .children(
              h.span.children(row.displayName ?? row.sourceId),
              h.span.class(styles.meta).children(`${row.kind === null ? row.sourceKind : kindLabels[row.kind]} · ${row.account ?? row.sourceId}`),
              h.span.class(styles.meta).children(row.target ?? ''),
            ),
        )
    const stayingRow = (row: ImportRow) =>
      h.li
        .attr('data-dsh-row', row.sourceId)
        .class(styles.account)
        .children(
          h.div
            .class(styles.name)
            .children(
              h.span.children(`${row.displayName ?? row.sourceId} · ${row.sourceKind}`),
              h.span.class(styles.meta).children(row.reason ?? ''),
              h.span.class(styles.meta).children(row.hint ?? ''),
            ),
        )
    return h.section
      .attr('id', scope)
      .class(settingsPanel)
      .children(
        scope !== 'accounts' || empty
          ? null
          : h.div.class(styles.toolbar).children(
              Button(h, { props: { type: 'button' }, onPress: AccountsMessage.ClickedOpenPanel() })
                .attr('id', id('open-panel'))
                .class(buttonClasses.secondarySm)
                .children('Open AI accounts'),
            ),
        pending.length === 0
          ? null
          : h.div.class(styles.banner).children(
              h.span.children(pending.length === 1 ? '1 CLI login found on this machine.' : `${pending.length} CLI logins found on this machine.`),
              pending.length > 1
                ? Button(h, {
                    props: { type: 'button', disabled: model.busy },
                    onPress: AccountsMessage.ClickedAdopt({ kinds: pending.map(login => login.kind) }),
                  })
                    .attr('id', id('adopt-all'))
                    .class(buttonClasses.primarySm)
                    .children(`Use all ${pending.length}`)
                : null,
            ),
        importable.length === 0
          ? null
          : h.div.class(styles.banner).children(
              h.span.children(importable.length === 1 ? 'DSH has 1 signed-in account.' : `DSH has ${importable.length} signed-in accounts.`),
              Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedImportReview() })
                .attr('id', id('import-dsh'))
                .attr('aria-expanded', model.reviewing ? 'true' : 'false')
                .attr('aria-controls', id('import-dsh-review'))
                .class(model.reviewing ? buttonClasses.secondarySm : buttonClasses.primarySm)
                .children('Import from DSH'),
            ),
        model.reviewing && importable.length > 0
          ? h.div
              .attr('id', id('import-dsh-review'))
              .class(styles.form)
              .children(
                h.ul.class(styles.kinds).children(...importable.map(dshRow)),
                staying.length === 0
                  ? null
                  : h.details.children(
                      h.summary.class(styles.note).children(staying.length === 1 ? '1 stays in DSH' : `${staying.length} stay in DSH`),
                      h.ul.class(styles.kinds).children(...staying.map(stayingRow)),
                    ),
                h.div.class(styles.actions).children(
                  Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedImportApply() })
                    .attr('id', id('import-dsh-apply'))
                    .class(buttonClasses.primarySm)
                    .children(importable.length === 1 ? 'Import 1 account' : `Import ${importable.length} accounts`),
                  Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedImportReview() })
                    .attr('id', id('import-dsh-cancel'))
                    .class(buttonClasses.secondarySm)
                    .children('Cancel'),
                ),
              )
          : null,
        empty
          ? h.div.attr('id', id('empty')).children(
              h.p.class(styles.note).children('No AI account yet: add the CLI login you already use, or an API key.'),
              Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAddPanel() })
                .attr('id', id('add'))
                .class(buttonClasses.primarySm)
                .children('Add an account'),
            )
          : h.ul
              .attr('id', id('kinds'))
              .class(styles.kinds)
              .children(
                ...cliKinds
                  .filter(kind => model.accounts.some(view => view.account.kind === kind) || model.logins.some(login => login.kind === kind))
                  .map(kindRow),
                apiAccounts.length === 0
                  ? null
                  : h.li
                      .attr('id', id('api'))
                      .attr('data-kind', 'api')
                      .class(styles.kind)
                      .children(h.div.class(styles.kindHead).children(h.span.class(styles.kindName).children(kindLabels.api)), ...apiAccounts.map(accountRow)),
              ),
        model.adding
          ? h.div
              .attr('id', id('add-panel'))
              .class(styles.form)
              .children(
                h.div.class(styles.actions).children(
                  ...cliKinds.map(kind =>
                    Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAdd({ kind }) })
                      .attr('id', id(`new-${kind}`))
                      .class(buttonClasses.secondarySm)
                      .children(`Add ${kindLabels[kind]}`),
                  ),
                ),
                h.div.class(styles.fields).children(
                  h.label.class(styles.field).children(
                    'Provider',
                    h.input
                      .attr('id', id('api-provider'))
                      .attr('type', 'text')
                      .attr('aria-label', 'Provider')
                      .attr('placeholder', 'anthropic')
                      .value(model.provider)
                      .on('input', ({ value }) => AccountsMessage.TypedProvider({ value })),
                  ),
                  h.label.class(styles.field).children(
                    'Secret alias',
                    h.input
                      .attr('id', id('api-alias'))
                      .attr('type', 'text')
                      .attr('aria-label', 'Secret alias')
                      .attr('placeholder', 'ANTHROPIC_API_KEY')
                      .value(model.alias)
                      .on('input', ({ value }) => AccountsMessage.TypedAlias({ value })),
                  ),
                  Button(h, {
                    props: { type: 'button', disabled: model.busy || model.provider.trim() === '' || model.alias.trim() === '' },
                    onPress: AccountsMessage.ClickedAddApiKey(),
                  })
                    .attr('id', id('add-api-key'))
                    .class(buttonClasses.secondarySm)
                    .children('Add an API key'),
                ),
              )
          : empty
            ? null
            : h.div.class(styles.actions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAddPanel() })
                  .attr('id', id('add'))
                  .class(buttonClasses.secondarySm)
                  .children('Add an account'),
              ),
        model.error === ''
          ? h.p.attr('id', id('error'))
          : h.p
              .attrs({ id: id('error'), role: 'alert' })
              .class(inlineError)
              .children(model.error),
      )
  },
})

/** Accounts on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Accounts = AccountsNoDeps.pipe(
  Component.provide([LoadAccounts.layer, AdoptLogins.layer, AddAccount.layer, AddApiKey.layer, CheckAccount.layer, CopyShell.layer, ImportFromDsh.layer]),
)

/** Settings › Accounts as the island its `SettingsSection` loads (`@maocode/ai-accounts/ui/accounts`). */
export default { component: Accounts, events: AccountsEvents } satisfies IslandModule<typeof AccountsEvents.Type>
