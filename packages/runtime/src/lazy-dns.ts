import { Context, Effect, Layer } from 'effect'
import { Dns } from 'effect/net'

/**
 * A `Dns` service that builds `inner` on its first lookup, in the scope the layer was built in. The URL guards of the
 * artifacts and web-tools built-ins hold one, and `NodeDns.layer` creates a c-ares resolver when built (56 ms on an
 * M4 at load 40, 350 ms in a CPU profile of `notre accounts add`): a command that never fetches a URL pays for none.
 */
export const lazyDns = (inner: () => Promise<Layer.Layer<Dns.Dns>>) =>
  Layer.effect(
    Dns.Dns,
    Effect.gen(function* () {
      const scope = yield* Effect.scope
      const service = yield* Effect.cached(
        Effect.promise(inner).pipe(
          Effect.flatMap(layer => Layer.buildWithScope(layer, scope)),
          Effect.map(context => Context.get(context, Dns.Dns)),
        ),
      )

      return Dns.Dns.of({
        lookup: (host: Parameters<Dns.Dns['Service']['lookup']>[0], options?: Dns.LookupOptions) => Effect.flatMap(service, dns => dns.lookup(host, options)),
        resolve: (name, type) => Effect.flatMap(service, dns => dns.resolve(name, type)),
        reverse: address => Effect.flatMap(service, dns => dns.reverse(address)),
      })
    }),
  )

/** The platform resolver, built on first use. */
export const nodeDns = lazyDns(() => import('@effect/platform-node/NodeDns').then(module => module.layer))
