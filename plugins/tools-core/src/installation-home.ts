import { KernelHandle } from '@notrecode/kernel/kernel-service'
import { Effect, type Option, Schema } from 'effect'

/** `runtime.info`'s home, as far as this plugin asks: the folder of the installation it runs in. */
const RuntimeHome = Schema.Struct({ home: Schema.String })

/** This installation's home, from `runtime.info`; none in a kernel without the runtime. */
export const installationHome: Effect.Effect<Option.Option<string>> = Effect.flatMap(KernelHandle, handle =>
  handle.current.pipe(
    Effect.flatMap(kernel =>
      kernel.invokeEncoded('runtime.info', {}).pipe(
        Effect.flatMap(output => Schema.decodeUnknownEffect(RuntimeHome)(output)),
        Effect.map(found => found.home),
      ),
    ),
    Effect.option,
  ),
)
