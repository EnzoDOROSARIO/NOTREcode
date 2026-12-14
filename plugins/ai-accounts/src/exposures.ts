import type { Exposure } from '@notrecode/runtime-contracts/exposure'

/** Every accounts operation on every channel, moved next to the plugin that owns them (composition wave 6c). */
export const entries: ReadonlyArray<Exposure> = [
  {
    _tag: 'Tool',
    operation: 'accounts.list',
    // `accounts` is an everyday `notre --help` entry: ai-accounts says so here, on its own exposure.
    cli: { capabilities: ['ai-accounts'], featured: true },
    render: {
      _tag: 'Table',
      columns: [
        { label: 'ACCOUNT', value: '{account.id}' },
        { label: 'KIND', value: '{account.kind}' },
        { label: 'HOST', value: '{account.host}' },
        { label: 'ON', value: '{account.enabled|yes:on}{account.enabled|no:off}' },
        { label: 'AUTH', value: '{auth.state|default:unchecked}' },
        { label: 'LEFT', value: '{quota.remainingPercent|default:-}' },
      ],
      empty: 'no accounts; `notre setup` adopts the CLI logins it finds, or add one with `notre accounts add --kind <kind>`.',
      after: [{ status: '[[{@count|unless:0} account(s); `notre accounts status <id>` checks a login, `notre models list` shows which models they serve]]' }],
    },
  },

  {
    _tag: 'Tool',
    operation: 'accounts.add',
    // It stores an account and never signs in, so the human answer is the row it added and the next command its live status calls for.
    render: {
      _tag: 'Text',
      lines: ['added {id}\t{kind}\t{host}', '{runtimesEnabled|yes:agent runtimes turned on}', '[[next: {next}]]'],
    },
  },

  { _tag: 'Tool', operation: 'accounts.login' },

  {
    _tag: 'Tool',
    operation: 'accounts.status',
    render: { _tag: 'Text', lines: ['{account}\t{state}[[ ({method})]][[ — {detail}]]'] },
  },

  {
    _tag: 'Tool',
    operation: 'accounts.quota',
    render: {
      _tag: 'Text',
      lines: [
        '{account}\t{state}[[ · {plan}]][[ · {remainingPercent}% left]]{exhausted|yes: · exhausted}[[ — {reason}]]',
        { each: 'windows', lines: ['  {label}: {usedPercent}% used[[ · resets {resetsAt|time}]]'] },
      ],
    },
  },

  { _tag: 'Tool', operation: 'accounts.enable' },

  { _tag: 'Tool', operation: 'accounts.disable' },

  { _tag: 'Tool', operation: 'accounts.remove', destructive: true },

  { _tag: 'Tool', operation: 'accounts.refresh' },

  {
    _tag: 'Tool',
    operation: 'accounts.detect',
    render: {
      _tag: 'Text',
      lines: [
        { each: 'logins', lines: ['{kind}\t{profileDir} — {hint}'], empty: 'no CLI profiles found; run notre setup to add an account' },
        '[[next: notre accounts adopt ({pending|unless:0} available)]]',
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'accounts.adopt',
    render: {
      _tag: 'Text',
      lines: [
        { each: 'adopted', lines: ['adopted {id}\t{kind}'], empty: 'no new logins adopted' },
        { each: 'skipped', lines: ['skipped {profileDir} — {reason}'] },
        '{runtimesEnabled|yes:agent runtimes turned on}',
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'accounts.mergeHomes',
    render: {
      _tag: 'Text',
      lines: [
        { each: 'groups', lines: ['{profileDir}\tkeeps {kept}\tfolds {folded|join}'], empty: 'every CLI home is one account' },
        '[[folded into the kept ids; {files} config file(s) rewritten{applied|yes:x|guard}{groups|guard}]]',
        '[[next: notre accounts merge-homes --yes{applied|no:x|guard}{groups|guard}]]',
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'accounts.update',
    cli: { positional: ['account'] },
    render: { _tag: 'Text', lines: ['updated {id}\t{displayName}\textra usage {allowExtraUsage|yes:on}{allowExtraUsage|no:off}'] },
  },

  { _tag: 'Tool', operation: 'accounts.declare' },

  { _tag: 'Internal', operation: 'accounts.watch', reason: 'subscription: the account views follow it to read again; accounts.list is the exposed read' },

  { _tag: 'Internal', operation: 'accounts.markRefused', reason: 'model routing seam: a provider adapter marks an account refused' },

  { _tag: 'Internal', operation: 'accounts.observeRateLimits', reason: 'model routing seam: provider adapters feed observed rate limits' },

  { _tag: 'Internal', operation: 'accounts.rank', reason: 'model routing seam: ranks accounts for one call' },

  { _tag: 'Internal', operation: 'accounts.select', reason: 'model routing seam: picks the account a call runs as' },
]
