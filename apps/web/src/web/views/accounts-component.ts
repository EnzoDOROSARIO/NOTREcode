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
} from '@maocode/ai-accounts/contracts'
import { Context, Effect, Schema } from 'effect'
import { inlineError, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'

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

const resetText = (millis: number): string =>
  `resets ${new Date(millis).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`

const styles = {
  kinds: css.class({ display: 'flex', flexDirection: 'column', gap: 2, margin: 0, padding: 0, listStyle: 'none' }),
  kind: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    paddingBlock: 1.5,
    paddingInline: 2,
    phone: { paddingInline: 1.5 },
  }),
  kindHead: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }),
  kindName: css.class({ fontSize: 'md', fontWeight: 'medium' }),
  banner: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 2,
    flexWrap: 'wrap',
    paddingBlock: 1.25,
    paddingInline: 2,
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    fontSize: 'md',
  }),
  account: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border', paddingTop: 1.5 },
  }),
  row: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  name: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'md' }),
  meta: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    height: '26px',
    paddingInline: 1,
    borderRadius: 'full',
    fontSize: 'xs',
    fontWeight: 'medium',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    '&[data-auth="signed in"]': { backgroundColor: 'success-subtle', color: 'success-ink' },
    '&[data-auth="signed out"]': { backgroundColor: 'danger-subtle', color: 'danger-ink' },
  }),
  windows: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  window: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'xs', color: 'fg-muted' }),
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
})

export const AccountsMessage = UiSchema.TaggedEnum({
  Loaded: { logins: Schema.Array(DetectedLogin), accounts: Schema.Array(AccountView), instructions: Schema.Array(LoginInstructions) },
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
})
type AccountsMessage = typeof AccountsMessage.Type

const failed = (error: unknown) => Effect.succeed(AccountsMessage.Failed({ message: describeError(error) }))

type Kernel = Context.Service.Shape<typeof KernelClient>

/** The logins on this machine, the stored accounts, and the sign-in line of every account not signed in yet. */
const readAccounts = (client: Kernel) =>
  Effect.gen(function* () {
    const [detection, accounts] = yield* Effect.all([client.invoke(accountsDetect, {}), client.invoke(accountsList, {})])
    const instructions = yield* Effect.forEach(
      accounts.filter(view => view.auth?.state !== 'authenticated'),
      view => client.invoke(accountsLogin, { account: view.account.id }),
      { concurrency: 'unbounded' },
    )
    return AccountsMessage.Loaded({ logins: detection.logins, accounts, instructions })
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

/** Copying is unavailable and the line has to be selected by hand. */
class CopyUnavailable extends Schema.TaggedError<CopyUnavailable>()('CopyUnavailable', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The pre-clipboard path, which is all a page served over plain HTTP from a phone or LAN address has. */
const legacyCopy = (text: string): boolean => {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const copied = document.execCommand('copy')
  area.remove()
  return copied
}

/** The exact text the row shows, onto the clipboard; `false` when neither path works. */
const copyText = (text: string): Effect.Effect<boolean> =>
  Effect.suspend((): Effect.Effect<boolean> => {
    // SAFETY: `navigator.clipboard` is missing outside a secure context, which the `undefined` branch below handles.
    // oxlint-disable-next-line maocode/no-secure-context-api -- guarded: a page without a secure context takes the textarea fallback below
    const clipboard = navigator.clipboard as Clipboard | undefined
    if (clipboard === undefined) return Effect.sync(() => legacyCopy(text))
    return Effect.tryPromise({
      try: () => clipboard.writeText(text).then(() => true),
      catch: cause =>
        new CopyUnavailable({
          message: cause instanceof Error ? cause.message : 'the clipboard write failed',
          hint: 'Select the line and copy it by hand.',
        }),
    }).pipe(Effect.catch(() => Effect.succeed(legacyCopy(text))))
  })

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
  model: AccountsModel,
  message: AccountsMessage,
})

const isPending = (login: DetectedLogin) => login.adoptable && login.account === null

type H = Html.Tags<AccountsMessage>

/** One quota window: a bar of what is used, with its reset time. */
const windowBar = (h: H, label: string, usedPercent: number, resetsAt: number | null) =>
  h.div.class(styles.window).children(
    h.span.children(`${label} · ${Math.round(usedPercent)}% used${resetsAt === null ? '' : ` · ${resetText(resetsAt)}`}`),
    h.div.class(styles.meter).children(
      h.div
        .class(styles.fill)
        .attr('data-state', usedPercent >= 100 ? 'exhausted' : usedPercent >= 80 ? 'alert' : 'ok')
        .attr('style', `width: ${Math.min(100, Math.max(0, usedPercent))}%`),
    ),
  )

export const AccountsNoDeps = AccountsDef.make({
  init: $ =>
    $.set({ logins: [], accounts: [], instructions: {}, adding: false, provider: '', alias: '', copied: '', busy: false, error: '' }).run(LoadAccounts.make()),
  update: {
    Loaded: ($, { logins, accounts, instructions }) =>
      $.evolve({
        logins,
        accounts,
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
      }).run(LoadAccounts.make()),
    ClickedAddPanel: $ => $.evolve({ adding: open => !open, error: '' }),
    ClickedAdopt: ($, { kinds }) => $.evolve({ busy: true }).run(AdoptLogins.make({ kinds })),
    ClickedAdd: ($, { kind }) => $.evolve({ busy: true, adding: false }).run(AddAccount.make({ kind })),
    ClickedAddApiKey: $ => $.evolve({ busy: true }).run(AddApiKey.make({ provider: $.model.provider.trim(), alias: $.model.alias.trim() })),
    ClickedCheck: ($, { account }) => $.evolve({ busy: true, copied: '' }).run(CheckAccount.make({ account })),
    ClickedCopy: ($, { account, shell }) => $.run(CopyShell.make({ account, shell })),
    Copied: ($, { account }) => $.evolve({ copied: account }),
    TypedProvider: ($, { value }) => $.evolve({ provider: value }),
    TypedAlias: ($, { value }) => $.evolve({ alias: value }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const pending = model.logins.filter(isPending)
    const empty = model.logins.length === 0 && model.accounts.length === 0
    const accountRow = (view: AccountView) => {
      const account = view.account
      const line = loginLine(account, model.instructions[account.id])
      const state = authText(view)
      const windows = view.quota?.windows ?? []
      return h.div
        .attr('data-account', account.id)
        .attr('data-auth', state)
        .class(styles.account)
        .children(
          h.div
            .class(styles.row)
            .children(
              h.div
                .class(styles.name)
                .children(
                  h.span.children(account.displayName),
                  h.span.class(styles.meta).children(`${kindLabels[account.kind]} · ${account.id}${account.host === 'local' ? '' : ` · ${account.host}`}`),
                ),
              h.span.attr('id', `accounts-auth-${account.id}`).attr('data-auth', state).class(styles.chip).children(state),
            ),
          windows.length === 0
            ? h.p
                .attr('id', `accounts-quota-${account.id}`)
                .class(styles.note)
                .children(view.quota === null ? '' : (view.quota.reason ?? 'This CLI exposes no usage window.'))
            : h.div
                .attr('id', `accounts-quota-${account.id}`)
                .class(styles.windows)
                .children(...windows.map(window => windowBar(h, window.label, window.usedPercent, window.resetsAt))),
          line === ''
            ? null
            : h.div
                .class(styles.field)
                .children(
                  h.pre.class(styles.shell).children(h.code.attr('id', `accounts-login-${account.id}`).children(line)),
                  h.p.class(styles.note).children(model.instructions[account.id]?.instructions ?? ''),
                ),
          h.div.class(styles.actions).children(
            line === ''
              ? null
              : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedCopy({ account: account.id, shell: line }) })
                  .attr('id', `accounts-copy-${account.id}`)
                  .class(buttonClasses.secondarySm)
                  .children(model.copied === account.id ? 'Copied' : 'Copy'),
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedCheck({ account: account.id }) })
              .attr('id', `accounts-check-${account.id}`)
              .class(buttonClasses.secondarySm)
              .children('Check again'),
          ),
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
                  .attr('id', `accounts-adopt-${kind}`)
                  .class(buttonClasses.primarySm)
                  .children('Use this login')
              : mine.length === 0
                ? Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAdd({ kind }) })
                    .attr('id', `accounts-add-${kind}`)
                    .class(buttonClasses.secondarySm)
                    .children(`Add ${kindLabels[kind]}`)
                : null,
          ),
          ...mine.map(accountRow),
          hint === undefined ? null : h.p.attr('data-hint', kind).class(styles.note).children(hint.hint),
        )
    }
    const apiAccounts = model.accounts.filter(view => view.account.kind === 'api')
    return h.section
      .attr('id', 'accounts')
      .class(settingsPanel)
      .children(
        pending.length === 0
          ? null
          : h.div.class(styles.banner).children(
              h.span.children(pending.length === 1 ? '1 CLI login found on this machine.' : `${pending.length} CLI logins found on this machine.`),
              pending.length > 1
                ? Button(h, {
                    props: { type: 'button', disabled: model.busy },
                    onPress: AccountsMessage.ClickedAdopt({ kinds: pending.map(login => login.kind) }),
                  })
                    .attr('id', 'accounts-adopt-all')
                    .class(buttonClasses.primarySm)
                    .children(`Use all ${pending.length}`)
                : null,
            ),
        empty
          ? h.div.attr('id', 'accounts-empty').children(
              h.p.class(styles.note).children('No AI account yet: add the CLI login you already use, or an API key.'),
              Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAddPanel() })
                .attr('id', 'accounts-add')
                .class(buttonClasses.primarySm)
                .children('Add an account'),
            )
          : h.ul
              .attr('id', 'accounts-kinds')
              .class(styles.kinds)
              .children(...cliKinds.map(kindRow)),
        apiAccounts.length === 0
          ? null
          : h.div
              .attr('id', 'accounts-api')
              .class(styles.kind)
              .children(h.div.class(styles.kindHead).children(h.span.class(styles.kindName).children(kindLabels.api)), ...apiAccounts.map(accountRow)),
        model.adding
          ? h.div
              .attr('id', 'accounts-add-panel')
              .class(styles.form)
              .children(
                h.div.class(styles.actions).children(
                  ...cliKinds.map(kind =>
                    Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAdd({ kind }) })
                      .attr('id', `accounts-new-${kind}`)
                      .class(buttonClasses.secondarySm)
                      .children(`Add ${kindLabels[kind]}`),
                  ),
                ),
                h.div.class(styles.fields).children(
                  h.label.class(styles.field).children(
                    'Provider',
                    h.input
                      .attr('id', 'accounts-api-provider')
                      .attr('type', 'text')
                      .attr('aria-label', 'Provider')
                      .attr('placeholder', 'anthropic')
                      .value(model.provider)
                      .on('input', ({ value }) => AccountsMessage.TypedProvider({ value })),
                  ),
                  h.label.class(styles.field).children(
                    'Secret alias',
                    h.input
                      .attr('id', 'accounts-api-alias')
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
                    .attr('id', 'accounts-add-api-key')
                    .class(buttonClasses.secondarySm)
                    .children('Add an API key'),
                ),
              )
          : empty
            ? null
            : h.div.class(styles.actions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AccountsMessage.ClickedAddPanel() })
                  .attr('id', 'accounts-add')
                  .class(buttonClasses.secondarySm)
                  .children('Add an account'),
              ),
        model.error === '' ? h.p.attr('id', 'accounts-error') : h.p.attrs({ id: 'accounts-error', role: 'alert' }).class(inlineError).children(model.error),
      )
  },
})

/** Accounts on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Accounts = AccountsNoDeps.pipe(
  Component.provide([LoadAccounts.layer, AdoptLogins.layer, AddAccount.layer, AddApiKey.layer, CheckAccount.layer, CopyShell.layer]),
)

/** The island reports nothing to the page: every action ends in its own DOM. */
export const AccountsEvents = Schema.Never
