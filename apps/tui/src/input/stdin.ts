import { Effect, Queue, Stream } from 'effect'

/**
 * The process's raw stdin as one byte chunk per `data` event, for the TUI's own decoder (`raw.ts`).
 *
 * Node's readline keypress parser drops the escape sequence of keys it cannot name, and the kitty keyboard protocol
 * relies on those sequences. Raw mode also turns Ctrl+C into a byte the TUI handles itself, so the terminal never
 * ends its input on a key the TUI owns. The scope restores the previous raw-mode flag.
 */
export const processInput: Stream.Stream<string> = Stream.callback<string>(queue =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const stdin = process.stdin
      const wasRaw = stdin.isRaw ?? false
      stdin.setEncoding('utf8')
      stdin.setRawMode?.(true)
      stdin.resume()
      const onData = (chunk: string) => Queue.offerUnsafe(queue, chunk)
      const onEnd = () => Queue.endUnsafe(queue)
      stdin.on('data', onData)
      stdin.once('end', onEnd)
      return () => {
        stdin.off('data', onData)
        stdin.off('end', onEnd)
        stdin.setRawMode?.(wasRaw)
        stdin.pause()
      }
    }),
    cleanup => Effect.sync(cleanup),
  ),
)
