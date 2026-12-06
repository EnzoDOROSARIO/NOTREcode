import { Cause, Console, Formatter, Logger, type LogLevel } from 'effect'
import { cliErrors } from './errors.ts'

/** The CLI's word for a level, as its own `error:` lines read. */
const wordOf = (level: LogLevel.LogLevel) => {
  if (level === 'Warn') return 'warning'
  return level === 'Error' || level === 'Fatal' ? 'error' : level.toLowerCase()
}

/** Each failure and defect of the cause, said once: `relay.url is not set. Set one with …`. */
const causeText = (cause: Cause.Cause<unknown>) =>
  [...new Set(cause.reasons.flatMap(reason => (Cause.isFailReason(reason) || Cause.isDieReason(reason) ? [cliErrors.summarize(reason)] : [])))].join('; ')

/**
 * The CLI's logger. A record that reaches a person's terminal (WARN and above, `runCli` sets the level) is one line in the
 * CLI's own voice — `warning: <what happened> (<what failed>. <its hint>)` — never Effect's default record, whose
 * timestamp, fiber id and cause dump put a stack trace in normal output (golden rule 11). `--verbose` keeps the default
 * record whole, stack included, for whoever debugs.
 */
export const cliLogger = (options: { readonly verbose: boolean }): Logger.Logger<unknown, void> =>
  options.verbose
    ? Logger.defaultLogger
    : Logger.make(record => {
        const parts = Array.isArray(record.message) ? record.message : [record.message]
        const said = parts.map(part => (typeof part === 'string' ? part : Formatter.format(part))).join(' ')
        const failure = causeText(record.cause)
        const text = `${wordOf(record.logLevel)}: ${said}${failure === '' ? '' : ` (${failure})`}`
        const console = record.fiber.getRef(Console.Console)
        if (record.fiber.getRef(Logger.LogToStderr)) console.error(text)
        else console.log(text)
      })
