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

  {
    _tag: 'Tool',
    operation: 'harness.versions',
    cli: { capabilities: ['ai-accounts'] },
    render: {
      _tag: 'Table',
      columns: [
        { label: 'CLI', value: '{provider}' },
        { label: 'INSTALLED', value: '{version|default:-} ({installedState})' },
        { label: 'OWNER', value: '{installOwner}' },
        { label: 'LATEST', value: '{latest|default:-} ({latestState}[[, {latestTrust}]][[, {latestCompatibility}]])' },
        { label: 'PATH', value: '{resolvedPath|default:-}' },
      ],
      after: [{ status: 'Use --refresh for public registry metadata; --json shows path evidence, shadowed copies and recovery hints.' }],
    },
  },

  {
    _tag: 'Tool',
    operation: 'harness.updatePlan',
    cli: { path: ['harness', 'plan'], capabilities: ['ai-accounts'] },
    render: {
      _tag: 'Text',
      lines: [
        { each: 'targets', lines: ['{provider}\t{state}\t{fromVersion|default:-} → {targetVersion|default:-}\t{installOwner}'] },
        { each: 'targets', where: { field: 'state', equals: 'ready' }, lines: ['  {provider}: {hint}'] },
        { each: 'targets', where: { field: 'state', equals: 'manual' }, lines: ['  {provider}: {hint}'] },
        {
          status:
            'plan {planId} (expires {expiresAt|time}): `notre harness update --plan-id {planId} --yes` runs the ready rows; --json shows the exact argv, its effects, how to undo it and what a manual row needs instead.',
        },
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'harness.update',
    destructive: true,
    cli: { path: ['harness', 'update'], capabilities: ['ai-accounts'] },
    render: {
      _tag: 'Text',
      lines: [
        { each: 'outcomes', lines: ['{provider}\t{state}\t{fromVersion|default:-} → {targetVersion|default:-}\tverified {verifiedVersion|default:-}'] },
        { each: 'outcomes', where: { field: 'state', equals: 'failed' }, lines: ['  {provider}: {message} {hint}'] },
        { each: 'outcomes', where: { field: 'state', equals: 'busy' }, lines: ['  {provider}: {hint}'] },
        { each: 'outcomes', where: { field: 'state', equals: 'manual' }, lines: ['  {provider}: {hint}'] },
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'harness.grants',
    render: {
      _tag: 'Text',
      lines: [
        { status: 'machine {machineId}' },
        {
          each: 'grants',
          lines: ['{grantId}\t{recipient}\texpires {expiresAt|time}\t{providers|default:every CLI|join:,}[[\trevoked {revokedAt|time}]][[  ({note})]]'],
          empty: 'no machine may ask this installation to update its CLIs; `notre harness grant --recipient <principal> --yes` allows one.',
        },
      ],
    },
  },

  { _tag: 'Tool', operation: 'harness.grant', destructive: true },

  { _tag: 'Tool', operation: 'harness.grantRevoke', destructive: true },

  {
    _tag: 'Tool',
    operation: 'harness.peers',
    render: {
      _tag: 'Text',
      lines: [
        {
          each: '',
          lines: ['{peerId}\t{kind}\t{principal}\t{machineId}[[\t{note}]]'],
          empty:
            'no machine is enrolled; `notre harness peer-enroll --url ws://HOST:PORT --token-ref secret:ALIAS` names one this installation may ask to update itself.',
        },
      ],
    },
  },

  { _tag: 'Tool', operation: 'harness.peerEnroll', destructive: true },

  { _tag: 'Tool', operation: 'harness.peerRemove', destructive: true },

  {
    _tag: 'Tool',
    operation: 'harness.receipts',
    render: {
      _tag: 'Text',
      lines: [
        { each: '', lines: ['{receiptId}\t{state}\t{peerId} ({machineId})\t{finishedAt|time}\t{planId}'] },
        { each: 'outcomes', lines: ['  {provider}\t{state}\t{fromVersion|default:-} → {verifiedVersion|default:-}'] },
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'harness.fleetPlan',
    cli: { path: ['harness', 'plan', 'fleet'], capabilities: ['ai-accounts'] },
    render: {
      _tag: 'Text',
      lines: [
        { each: 'machines', lines: ['{peerId}\t{state}\tgrant {grant}\t{summary.ready} ready / {summary.current} current\t{planId|default:-}'] },
        { each: 'machines', where: { field: 'state', equals: 'no-grant' }, lines: ['  {peerId}: {hint}'] },
        { each: 'machines', where: { field: 'state', equals: 'unreachable' }, lines: ['  {peerId}: {hint}'] },
        { status: 'plan {planId} (expires {expiresAt|time}): `notre harness update fleet --plan-id {planId} --yes` asks each ready machine to update itself.' },
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'harness.fleetUpdate',
    destructive: true,
    cli: { path: ['harness', 'update', 'fleet'], capabilities: ['ai-accounts'] },
    render: {
      _tag: 'Text',
      lines: [
        { each: 'outcomes', lines: ['{peerId}\t{state}\t{message}'] },
        { each: 'outcomes', where: { field: 'state', equals: 'refused' }, lines: ['  {peerId}: {hint}'] },
        { each: 'outcomes', where: { field: 'state', equals: 'unknown-outcome' }, lines: ['  {peerId}: {hint}'] },
        { status: 'batch {batchId}: `notre harness receipts` keeps what every machine did.' },
      ],
    },
  },

  {
    _tag: 'Tool',
    operation: 'releases.verify',
    render: {
      _tag: 'Text',
      lines: [
        { status: '{trusted|yes:trusted}{trusted|no:not trusted}: digest {sums}, attestation {attestation}' },
        { status: '{artifact}: SHA-256 {digest}[[ (SHA256SUMS: {expectedDigest})]]' },
        { status: '{evidence}' },
        { status: '{hint}' },
      ],
    },
  },

  {
    _tag: 'Internal',
    operation: 'agent.external.rateLimits',
    reason: 'agent runtimes report rate limits of a wrapped official CLI; accounts.quota is the exposed read',
  },

  { _tag: 'Internal', operation: 'agent.external.accountFailed', reason: 'agent runtimes report a refused account; accounts.status is the exposed read' },

  { _tag: 'Internal', operation: 'models.payers', reason: 'model routing seam: the accounts a route may try, read through models.routes' },

  { _tag: 'Internal', operation: 'models.account', reason: 'model routing seam: which account pays for one call (references only)' },
]

/** The harness catalog’s ai-accounts rows, moved next to the plugin that owns them (composition wave 6c). */
