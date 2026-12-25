import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { RuntimeConfig } from '@notrecode/runtime-contracts/services'
import { Effect } from 'effect'
import { SecretSharingOptions } from './settings.ts'

/**
 * The `secret-sharing` built-in entry, as data (see `@notrecode/drop/builtin` for why it lives in the package). Off by
 * default: an installation shares nothing until the owner enables it and approves a grant.
 */
export const secretSharingBuiltin = {
  id: 'secret-sharing',
  description:
    'Share a secret:ALIAS with another of your machines for one kind of run: you approve each grant, a run resolves it sealed to itself, its output is masked, and every read is audited.',
  enabledByDefault: false,
  config: SecretSharingOptions,
  manifest: {
    tags: ['security', 'remote'] as const,
    area: 'data' as const,
    name: 'Secret sharing',
    capabilities: {
      operations: [
        'secrets.grants.*',
        'secrets.share.*',
        'secrets.audit',
        'secrets.machines',
        'secrets.run',
        'secrets.request',
        'secrets.keys',
        'secrets.stop',
      ],
      permissions: ['secrets', 'process'] as const,
    },
  },
  // Read by the runtime whether or not the entry is enabled; the plugin module stays unloaded.
  notificationKinds: async () => (await import('./notification.ts')).secretSharingNotificationKinds,
  load: async (config: SecretSharingOptions) => {
    const { makeSecretSharingPlugin } = await import('./plugin.ts')
    const contracts = await import('./contracts.ts')
    const exposure = whenLoaded(
      exposeTools({
        name: 'secret-sharing',
        entries: [
          {
            _tag: 'Tool',
            operation: contracts.secretsGrantsList.id,
            title: 'Secret grants',
            cli: { path: ['secrets', 'grants'] },
            render: {
              _tag: 'Text',
              lines: [
                {
                  each: 'grants',
                  empty: 'No secret is shared. Propose one with `notre secrets grants propose <ALIAS> --machine <did:key:…> --scope <run kind>`.',
                  lines: ['{id|pad:22}{secret|pad:24}{state|pad:10}{scope|pad:10}[[{machineLabel} ]]{machine}'],
                },
              ],
            },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsGrantsPropose.id,
            title: 'Propose a secret grant',
            cli: { path: ['secrets', 'grants', 'propose'], positional: ['secret'] },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsGrantsApprove.id,
            title: 'Approve a secret grant',
            cli: { path: ['secrets', 'grants', 'approve'], positional: ['id'] },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsGrantsRevoke.id,
            title: 'Revoke a secret grant',
            destructive: true,
            cli: { path: ['secrets', 'grants', 'revoke'], positional: ['id'] },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsAudit.id,
            title: 'Secret resolutions',
            cli: { path: ['secrets', 'audit'] },
            render: {
              _tag: 'Text',
              lines: [
                {
                  each: 'entries',
                  empty: 'No machine has asked for a secret yet.',
                  lines: ['{at|time}  {secret|pad:24}{outcome|pad:9}{scope|pad:10}{machine}[[  {reason}]]'],
                },
              ],
            },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsMachines.id,
            title: 'Machines a secret could be shared with',
            cli: { path: ['secrets', 'machines'] },
            render: {
              _tag: 'Text',
              lines: [
                {
                  each: '',
                  empty: 'No machine to share with yet: join a worker with notre worker join, or have a peer share something with this installation.',
                  lines: ['{name|pad:24}{kind|pad:8}[[{online|yes:online  }]][[{did}]]'],
                },
              ],
            },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsRun.id,
            title: 'Run with shared secrets',
            cli: { path: ['secrets', 'run'] },
            render: { _tag: 'Text', lines: ['{stdout|chomp}', '[[{stderr|chomp}]]', { status: 'exit {exitCode} · lease {lease}[[ · stopped: {stoppedBy}]]' }] },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsRequest.id,
            title: 'Send a request with a key',
            cli: { path: ['secrets', 'request'], positional: ['key', 'method', 'url'] },
            render: { _tag: 'Text', lines: ['{body|chomp}', { status: 'status {status}[[ · {contentType}]]' }] },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsKeys.id,
            title: 'Keys agents can use',
            cli: { path: ['secrets', 'keys'] },
          },
          {
            _tag: 'Tool',
            operation: contracts.secretsStop.id,
            title: 'Stop all use of keys',
            cli: { path: ['secrets', 'stop'] },
            render: { _tag: 'Text', lines: ['All use of keys is stopped, also after a restart. A person ends it with the key holder’s resume command.'] },
          },
          {
            _tag: 'Internal',
            operation: contracts.secretsShareResolve.id,
            reason: 'peer-facing: another machine resolves a run’s secrets over the signed peer channel',
          },
          { _tag: 'Internal', operation: contracts.secretsShareLease.id, reason: 'peer-facing: a worker checks that its run lease is still live' },
        ],
      }),
    )
    return [
      definePlugin({
        ...makeSecretSharingPlugin(config),
        setup: Effect.gen(function* () {
          const machineOwner = (yield* RuntimeConfig).participant.id

          return [...(yield* makeSecretSharingPlugin({ ...config, machineOwner }).setup), exposure]
        }),
      }),
    ]
  },
}
