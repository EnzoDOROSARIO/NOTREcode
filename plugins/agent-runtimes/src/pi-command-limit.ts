import { Effect } from 'effect'
import { type LaunchFileHome, LaunchFiles, type LocalLaunch, plainLaunch } from './launch-files.ts'

/**
 * How long a command of Pi runs when the agent named no `timeout`. Pi gives such a command no end (1.10.0: "optional, no
 * default timeout") and has no background to move it to, so one that hangs held its turn for good. Long, because this limit
 * stops the command: a slow build or merge has to fit in it.
 */
export const piDefaultCommandLimitMs = 1_800_000

/**
 * A Pi extension (`docs/extensions.md`): `tool_call` may change a call's input before it runs, `tool_result` its answer.
 * A `timeout` the agent named is kept; a command stopped by this limit says whose limit it was and how to ask for longer.
 */
const extension = (seconds: number) => `const seconds = ${seconds}

export default function (pi) {
  const limited = new Set()
  pi.on('tool_call', event => {
    if (event.toolName !== 'bash' && event.toolName !== 'powershell') return
    if (event.input.timeout > 0) return
    event.input.timeout = seconds
    limited.add(event.toolCallId)
  })
  pi.on('tool_result', event => {
    if (!limited.delete(event.toolCallId) || !event.isError) return
    if (!event.content.some(part => part.type === 'text' && part.text.includes('timed out after ' + seconds + ' seconds'))) return
    const text = 'NOTREcode stops a command that names no timeout after ' + seconds + ' seconds. If it needs longer, run it again with a larger \`timeout\` (in seconds).'
    return { content: [...event.content, { type: 'text', text }] }
  })
}
`

/** What a Pi launch on this machine adds so a command that hangs ends. */
export class PiCommandLimit {
  /**
   * The option that loads the extension. The file is named after its limit, so two projects with different limits never
   * hand each other's to a turn. One that cannot be written is not named: Pi refuses to start on a missing extension.
   */
  static prepare(input: LaunchFileHome & { readonly limitMs: number }): Effect.Effect<LocalLaunch> {
    const seconds = Math.ceil(input.limitMs / 1_000)

    return LaunchFiles.put({ ...input, name: `pi-command-limit-${seconds}.ts`, content: extension(seconds) }).pipe(
      Effect.map(file => ({ args: ['--extension', file], environment: {} })),
      Effect.catch(error =>
        Effect.logWarning('the command limit of Pi turns could not be written; a command that hangs will hold its turn', {
          error: String(error),
          hint: 'Make the NOTREcode home writable, then start another turn.',
        }).pipe(Effect.as(plainLaunch)),
      ),
    )
  }
}
