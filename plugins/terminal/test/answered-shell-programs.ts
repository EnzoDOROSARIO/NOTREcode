import { Effect, Sink, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'

/**
 * `ps` and `sh` answered from memory, for unit tests of what the terminal reader decides from their answers (AGENTS.md,
 * Toolchain 6). `answered-shell-programs.test.ts` runs the same cases against the real programs. A command nobody answers
 * fails the test: it never reads as an ordinary failure.
 */

interface AskedProgram {
  readonly program: string
  readonly args: ReadonlyArray<string>
}

interface ProgramAnswer {
  readonly code?: number
  readonly stdout?: string
  readonly stderr?: string
}

/** What a program prints and exits with when asked; `undefined` when this test does not answer it. */
export type Answering = (asked: AskedProgram) => ProgramAnswer | undefined

/** A spawner that answers the programs this test answers and records every command it was asked to start. */
export const answeredShellPrograms = (answering: Answering) => {
  const asked: Array<AskedProgram> = []
  const spawner = ChildProcessSpawner.make(command => {
    if (command._tag !== 'StandardCommand') return Effect.die(new Error('a pipeline is not answered from memory: use the real programs'))
    const question: AskedProgram = { program: command.command, args: command.args.map(String) }
    asked.push(question)
    const answer = answering(question)
    if (answer === undefined) return Effect.die(new Error(`${question.program} ${question.args.join(' ')}: no answer from memory. Answer it in this test.`))
    const out = Stream.encodeText(Stream.make(answer.stdout ?? ''))
    const err = Stream.encodeText(Stream.make(answer.stderr ?? ''))
    const exitCode = ChildProcessSpawner.ExitCode(answer.code ?? 0)

    return Effect.succeed(
      ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(exitCode),
        exitStatus: Effect.succeed({ _tag: 'Exited', code: exitCode }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout: out,
        stderr: err,
        all: Stream.merge(out, err),
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      }),
    )
  })

  return { spawner, asked }
}
