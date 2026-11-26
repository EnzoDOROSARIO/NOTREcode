/**
 * A thread's title from the message that starts it: its first line, short enough for a list. Its own module because the
 * REPL loop, `mao chat` and `mao -p` all title threads, and the loop must not import `./chat.ts` (that pulls the runtime
 * into a thin client through `withCliRuntime`).
 */
export const titleOf = (message: string) => {
  const line = message.trim().split('\n')[0] ?? ''
  const title = line.length === 0 ? 'untitled' : line
  return title.length <= 60 ? title : `${title.slice(0, 57)}...`
}
