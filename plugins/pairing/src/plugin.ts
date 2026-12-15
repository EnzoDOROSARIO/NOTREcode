import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Stream } from 'effect'
import {
  pairingAccept,
  pairingDecide,
  pairingMethods,
  pairingOffer,
  pairingRequests,
  PairingUnknownMethod,
  pairingWatch,
  type PairingMethod,
} from './contracts.ts'

/**
 * Pairing, contracts only: this plugin ships no method. It answers `pairing.methods` with what method plugins appended,
 * and turns a call naming a method nothing installed implements into `PairingUnknownMethod` (naming the installed ones)
 * instead of the kernel's bare "no implementation applies".
 *
 * Dispatch convention for a method plugin, and the reason this plugin's fallbacks use `strength: 'default'`:
 *
 * 1. append its row with `contribute(pairingMethods).finalize({ map: methods => [...methods, row] })` (like `runs.kinds`);
 * 2. append its pending requests with a `finalize` on `pairing.requests`;
 * 3. implement its method-scoped operations with `strength: 'normal'` and `match: { keys: [id] }` (like `pools.rank` per
 *    policy). A matched impl shadows this plugin's fallback; when no key matches, only the fallback applies, so the
 *    refusal is typed. `strength: 'default'` on a method impl would be an `ImplConflict` with the fallback.
 */

/** The `Internal` classification of `pairing.watch`: a client follows one offer with it, tools are unary calls. */
const watchReason = 'subscription: a client follows one offer; `pairing.requests` is the exposed read'

const unknownMethod = (method: string, known: ReadonlyArray<string>) =>
  new PairingUnknownMethod({
    method,
    known: [...known].sort(),
    message: `no pairing method ${method} is installed; installed: ${known.length === 0 ? 'none' : [...known].sort().join(', ')}`,
  })

/** Why a method-scoped call cannot run: the methods installed right now. */
const refuse = (method: string) =>
  Effect.flatMap(Kernel, kernel =>
    Effect.flatMap(
      Effect.map(kernel.invoke(pairingMethods, {}), methods => methods.map(each => each.id)),
      known => Effect.fail(unknownMethod(method, known)),
    ),
  )

const exposures = exposeTools({
  name: 'pairing',
  entries: [
    {
      _tag: 'Tool',
      operation: pairingMethods.id,
      title: 'Pairing methods',
      cli: { capabilities: [] },
      render: {
        _tag: 'Text',
        lines: [
          {
            each: '',
            lines: ['{id}\t{label}\t{presents|join:, }\t{needsOwnerDecision|map:true=owner decides,false=open}'],
            empty: 'no pairing method is installed; enable the relay (link, code) or assist (invite).',
          },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: pairingOffer.id,
      title: 'Offer a pairing',
      cli: { positional: ['method'], capabilities: [] },
      render: {
        _tag: 'Text',
        lines: [
          'offer {id} by {method}, valid until {expiresAt|time}',
          { each: 'present', lines: ['{kind}\t{value}'] },
          '[[{reach|count} carrier(s) a joiner may race]]',
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: pairingAccept.id,
      title: 'Accept a pairing offer',
      cli: { positional: ['method', 'value'], capabilities: [] },
      render: { _tag: 'Text', lines: ['paired with {installation} as device {deviceId}; compare code {sas}; path {path.kind}'] },
    },
    {
      _tag: 'Tool',
      operation: pairingRequests.id,
      title: 'Pairing requests',
      render: {
        _tag: 'Text',
        lines: [
          {
            each: '',
            lines: ['{method}\t{name}\t{code|default:no code}\t{createdAt|time}'],
            empty: 'no pairing request is waiting.',
          },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: pairingDecide.id,
      title: 'Decide a pairing request',
      cli: { positional: ['request'], capabilities: [] },
      render: { _tag: 'Text', lines: ['{decision} {request.name} ({request.method})[[ · device {deviceId}]]'] },
    },
    { _tag: 'Internal', operation: pairingWatch.id, reason: watchReason },
  ],
})

export interface PairingOptions {
  /**
   * Methods this plugin itself knows. Empty by default: a method lives in the plugin that can run it (relay: `link`,
   * `code`; assist: `invite`), so the kernel does not learn what a carrier is.
   */
  readonly methods?: ReadonlyArray<PairingMethod>
}

export const pairingPlugin = (options: PairingOptions = {}) => {
  const methods: ReadonlyArray<PairingMethod> = options.methods ?? []
  return definePlugin({
    id: 'pairing',
    version: '1.0.0',
    operations: [pairingMethods, pairingOffer, pairingAccept, pairingRequests, pairingDecide, pairingWatch],
    setup: Effect.succeed([
      contribute(pairingMethods).impl({ name: 'methods', strength: 'default', run: () => Effect.succeed([...methods]) }),
      contribute(pairingRequests).impl({ name: 'requests', strength: 'default', run: () => Effect.succeed([]) }),
      contribute(pairingOffer).impl({ name: 'no-method', strength: 'default', run: input => refuse(input.method) }),
      contribute(pairingAccept).impl({ name: 'no-method', strength: 'default', run: input => refuse(input.method) }),
      contribute(pairingDecide).impl({ name: 'no-method', strength: 'default', run: input => refuse(input.method) }),
      contribute(pairingWatch).impl({ name: 'no-method', strength: 'default', run: input => Stream.fromEffect(refuse(input.method)) }),
      whenLoaded(exposures),
    ]),
  })
}
