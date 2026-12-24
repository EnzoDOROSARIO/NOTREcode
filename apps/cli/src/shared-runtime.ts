import type { Kernel, KernelShape } from '@notrecode/kernel/kernel-service'
import type { Runtime, RuntimeShape, Secrets } from '@notrecode/runtime'
import { Context } from 'effect'

/**
 * Its own module, with type-only imports, because `cli.ts` reads `SharedRuntime` on every command: importing it from
 * `runtime.ts` put the whole `@notrecode/runtime` graph (every built-in's contracts, the transport, `node:http`) in front of
 * every command's dispatch, `--help` included.
 */
export interface CliServices {
  readonly kernel: KernelShape
  readonly runtime: RuntimeShape
  readonly project: string
}

/**
 * A runtime that is already up (the REPL's). Commands run inside it reuse its kernel instead of booting a second one:
 * a second boot would run `runs.recover` and could resume the REPL's own in-flight run as if it were stranded.
 */
export interface SharedRuntimeShape {
  readonly services: CliServices
  readonly context: Context.Context<Kernel | Runtime | Secrets>
  /**
   * Whether it drives the runs it starts. The runtime a manifest rewrite left open does not: beside a live server it leaves
   * them to that server, so a command that must keep its turn here boots its own.
   */
  readonly drivesRuns: boolean
}

export const SharedRuntime = Context.Reference<SharedRuntimeShape | undefined>('notrecode/cli/SharedRuntime', { defaultValue: () => undefined })
