import { Effect, Option, Terminal } from 'effect'

/**
 * One line from the user's terminal, trimmed and lowercased. `None` is a closed terminal (Ctrl-D, a stdin that went away),
 * which is not an empty answer: a caller that read it as `''` would admit on EOF or spin forever, so every caller must
 * treat it as a stop.
 */
export const readTerminalLine = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  return yield* terminal.readLine.pipe(
    Effect.map(line => Option.some(line.trim().toLowerCase())),
    Effect.catchTag('QuitError', () => Effect.succeed(Option.none())),
  )
})
