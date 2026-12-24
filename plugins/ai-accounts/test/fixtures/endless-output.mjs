// A CLI whose output is not shaped like a status reply: the probe must bound what it keeps, not trust the child to end a
// line. argv: <mode>.
//   no-newline: 8 MiB of one line, then a newline, then exit.
//   lines:      64 lines of 256 KiB each, then exit.
//   endless:    keeps writing with no newline until the caller's timeout kills it.
//   answer:     one line of 100,000 characters, the size of a real usage reply, then waits.
//   framed:     two Content-Length messages with no newline, the second cut into two writes and holding a multi-byte
//               character, then waits: only a reader that splits on the length sees them.
const mode = process.argv[2]
const write = bytes => process.stdout.write(Buffer.alloc(bytes, 0x78))

if (mode === 'no-newline') {
  write(8 * 1024 * 1024)
  process.stdout.write('\n')
} else if (mode === 'lines') {
  for (let index = 0; index < 64; index += 1) {
    write(256 * 1024)
    process.stdout.write('\n')
  }
} else if (mode === 'endless') {
  setInterval(() => write(64 * 1024), 0)
} else if (mode === 'answer') {
  process.stdout.write(`${JSON.stringify({ id: 1, sessions: 'x'.repeat(100_000) })}\n`)
  process.stdin.resume()
} else if (mode === 'framed') {
  const frame = body => Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
  const second = frame('{"id":1,"name":"é"}')
  process.stdout.write(Buffer.concat([frame('{"method":"hello"}'), second.subarray(0, -4)]))
  process.stdin.once('data', () => process.stdout.write(second.subarray(-4)))
} else {
  process.stderr.write(`unknown mode ${mode}\n`)
  process.exitCode = 2
}
