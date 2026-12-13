import type { Participant } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { Context, Effect } from 'effect'
import { type CliFailure, failure } from './errors.ts'

/**
 * What a command that serves another program over its own stdio needs from the profile it boots: this process's kernel
 * (a prompt an editor sends must run here, with the tools and the project of this machine), the project that boot
 * resolved, and the participant its calls run as.
 */
export interface CliKernelShape {
  readonly kernel: KernelShape
  readonly project: string
  readonly participant: Participant
}

/**
 * The profile this process booted, for a command that cannot reach it through `Caller`: `Caller` names *where* a call
 * runs, and a transport (ACP, MCP) that serves a program on its own stdin/stdout posts its calls from that program's loop,
 * which is this process when the command runs here. Absent when the command was told to run elsewhere (`--remote`):
 * read it through `cliKernel`, which explains that in the command's own words.
 *
 * A `Context.Reference` with no value by default, so a command that never reads it is unaffected: nothing is built,
 * booted or failed for a command that does not ask.
 */
export const CliKernel = Context.Reference<CliKernelShape | undefined>('notrecode/cli/CliKernel', { defaultValue: () => undefined })

/**
 * This process's kernel, project and participant, or the one refusal for a command that declared it serves the program
 * that started it: a server elsewhere has no loop to post its calls from, so the answer names the flag to drop instead of
 * failing deeper with a missing kernel.
 */
export const cliKernel: Effect.Effect<CliKernelShape, CliFailure> = Effect.flatMap(CliKernel, found =>
  found === undefined
    ? Effect.fail(
        failure(
          'this command runs only in this process — drop --remote',
          'It serves the program that started it on this process’s stdin and stdout, so it must run on the machine that program spawned it on: run it without `--remote`.',
        ),
      )
    : Effect.succeed(found),
)
