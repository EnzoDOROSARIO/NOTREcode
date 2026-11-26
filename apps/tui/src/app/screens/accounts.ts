import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

const AuthStatus = Schema.Struct({
  state: Schema.Literals(['authenticated', 'unauthenticated', 'unknown']),
  method: Schema.NullOr(Schema.String),
  detail: Schema.String,
})

const QuotaWindow = Schema.Struct({
  label: Schema.String,
  kind: Schema.String,
  usedPercent: Schema.Number,
  resetsAt: Schema.NullOr(Schema.Int),
})

const Quota = Schema.Struct({
  state: Schema.Literals(['known', 'unknown']),
  windows: Schema.Array(QuotaWindow),
  exhausted: Schema.Boolean,
  remainingPercent: Schema.NullOr(Schema.Number),
  reason: Schema.NullOr(Schema.String),
})

const AccountView = Schema.Struct({
  account: Schema.Struct({
    id: Schema.String,
    kind: Schema.String,
    displayName: Schema.String,
    host: Schema.String,
    enabled: Schema.Boolean,
  }),
  auth: Schema.NullOr(AuthStatus),
  quota: Schema.NullOr(Quota),
})

const LoginInstructions = Schema.Struct({
  account: Schema.String,
  host: Schema.String,
  command: Schema.Array(Schema.String),
  shell: Schema.String,
  instructions: Schema.String,
})

const Adopted = Schema.Struct({
  adopted: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String, displayName: Schema.String })),
  skipped: Schema.Array(Schema.Struct({ profileDir: Schema.String, reason: Schema.String })),
})

const RowKey = Schema.Struct({ account: Schema.String })

const accountOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).account

/** Signed in, signed out, not checked yet, or switched off: the one thing an account row is read for. */
const stateOf = (view: Schema.Schema.Type<typeof AccountView>) => {
  if (!view.account.enabled) return { glyph: '○', text: 'disabled' }
  if (view.auth === null) return { glyph: '?', text: 'status not checked' }
  if (view.auth.state === 'authenticated') return { glyph: '✓', text: 'signed in' }
  if (view.auth.state === 'unauthenticated') return { glyph: '✗', text: 'signed out' }
  return { glyph: '?', text: 'status unknown' }
}

/** What the last quota read said, in one phrase: the fullest plan window's remaining share. */
const quotaText = (view: Schema.Schema.Type<typeof AccountView>) => {
  if (view.quota === null) return 'quota not read'
  if (view.quota.state === 'unknown') return 'quota unknown'
  if (view.quota.exhausted) return 'quota spent'
  if (view.quota.remainingPercent === null) return 'quota read'
  return `${Math.round(view.quota.remainingPercent)}% left`
}

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(AccountView), output).map(view => ({
    key: view.account.id,
    label: `${stateOf(view).glyph} ${view.account.displayName}`,
    detail: `${view.account.kind} · ${stateOf(view).text} · ${quotaText(view)}`,
    section: view.account.enabled ? 'enabled' : 'disabled',
    data: { account: view.account.id },
  }))

/** The command to copy: the provider's own CLI, inside this account's profile, then what to do next. */
const loginText = (output: Schema.Json): string => {
  const login = ScreenSpecs.decode(LoginInstructions, output)
  return [
    `${login.account} · ${login.host}`,
    '',
    ...(login.command.length === 0 ? ['an API-key account: its secret holds the key, so there is nothing to sign in to'] : ['paste this line:', login.shell]),
    '',
    login.instructions,
  ].join('\n')
}

/** What adopting the logins already on this machine did, and why it left the rest alone. */
const adoptText = (output: Schema.Json): string => {
  const result = ScreenSpecs.decode(Adopted, output)
  return [
    `${result.adopted.length} adopted · ${result.skipped.length} skipped`,
    ...result.adopted.map(account => `${account.id} · ${account.kind} · ${account.displayName}`),
    ...result.skipped.map(skip => `${skip.profileDir}: ${skip.reason}`),
    ...(result.adopted.length + result.skipped.length === 0 ? ['no CLI login found on this machine: sign one in with its own CLI, then adopt again'] : []),
  ].join('\n')
}

/** The AI accounts with their signed-in state and plan quota: `l` shows the command to sign one in, `a` adopts the logins already here. */
export const accountsScreen: ScreenSpec = {
  id: 'accounts',
  title: 'Accounts',
  slash: 'accounts',
  load: { operation: 'accounts.list', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'l',
      label: 'Login',
      operation: 'accounts.login',
      input: row => ({ account: accountOf(row), mode: 'instructions' }),
      confirm: false,
      after: 'result',
      format: loginText,
    },
    {
      key: 'a',
      label: 'Adopt logins',
      operation: 'accounts.adopt',
      input: () => ({}),
      confirm: true,
      after: 'result',
      format: adoptText,
    },
  ],
}
