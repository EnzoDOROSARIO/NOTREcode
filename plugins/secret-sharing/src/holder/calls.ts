import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { type KeyRequest, KeyRequestRefused } from './shapes.ts'

/** The plugin's side of the key holder: it passes the call on and says who asked. It never holds a key. */
export const makeHolderCalls = (socket: string | undefined) => {
  const connect =
    socket === undefined
      ? Effect.fail(
          new KeyRequestRefused({
            reason: 'holder-missing',
            message: 'this machine has no key holder',
            hint: 'The person who runs it starts one and names its socket in the `secret-sharing.keyHolder` setting.',
          }),
        )
      : Effect.flatMap(
          // The socket client is Node's; an installation without a holder never loads it.
          Effect.promise(() => import('./node.ts')),
          module => module.connectHolder(socket),
        )
  const lost = () =>
    Effect.fail(
      new KeyRequestRefused({
        reason: 'holder-missing',
        message: 'the key holder does not answer on its socket',
        hint: 'Ask the person who runs this machine to start the key holder. A request may already have been sent: look before you repeat one that changes something.',
      }),
    )

  return {
    request: (input: typeof KeyRequest.Type) =>
      Effect.gen(function* () {
        const { participant, scope } = yield* CurrentInvocation
        const holder = yield* connect

        return yield* holder.request({ ...input, run: `${participant.id}${scope.thread === undefined ? '' : ` in ${scope.thread}`}`.slice(0, 200) })
      }).pipe(Effect.scoped, Effect.catchTag('RpcClientError', lost)),
    keys: (input: { readonly limit?: number }) =>
      Effect.flatMap(connect, holder => holder.overview({ limit: input.limit ?? 50 })).pipe(Effect.scoped, Effect.catchTag('RpcClientError', lost)),
    stop: () =>
      Effect.flatMap(connect, holder => holder.stop()).pipe(Effect.scoped, Effect.catchTag('RpcClientError', lost), Effect.as({ stopped: true as const })),
  }
}
