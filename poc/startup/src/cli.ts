#!/usr/bin/env node
import { Kernel, makeKernel } from '@maocode/kernel'
import { Cause, Effect, Exit } from 'effect'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from './commands.ts'
import { makeThreadsPlugin } from './threads-plugin.ts'

// ESM evaluates every static import before this line, so this mark is the module-load cost.
const importedAt = performance.now()

// node:sqlite still emits an ExperimentalWarning on Node 24; a CLI must not print it on every call.
const [defaultWarningListener] = process.listeners('warning')
if (defaultWarningListener !== undefined) {
  process.off('warning', defaultWarningListener)
  process.on('warning', warning => {
    if (warning.name === 'ExperimentalWarning' && warning.message.includes('SQLite')) return
    defaultWarningListener(warning)
  })
}

const home = process.env['MAO_HOME'] ?? join(homedir(), '.maocode-poc')
mkdirSync(home, { recursive: true })

let kernelReadyAt = 0
const program = Effect.scoped(
  Effect.gen(function* () {
    const kernel = yield* makeKernel([makeThreadsPlugin({ databasePath: join(home, 'threads.db') })])
    kernelReadyAt = performance.now()
    return yield* Effect.provideService(runCommand(process.argv.slice(2)), Kernel, kernel)
  }),
)

const exit = await Effect.runPromiseExit(program)
const commandDoneAt = performance.now()
if (Exit.isSuccess(exit)) {
  if (exit.value.length > 0) process.stdout.write(`${exit.value.join('\n')}\n`)
} else {
  const error = Cause.squash(exit.cause)
  const hint = typeof error === 'object' && error !== null && 'hint' in error ? `\nhint: ${String(error.hint)}` : ''
  process.stderr.write(`error: ${error instanceof Error ? error.message : Cause.pretty(exit.cause)}${hint}\n`)
  process.exitCode = 1
}
if (process.env['MAO_PROFILE'] === '1') {
  const profile = { importedAt, kernelReadyAt, commandDoneAt, rssBytes: process.memoryUsage().rss }
  process.stderr.write(`mao-profile ${JSON.stringify(profile)}\n`)
}
