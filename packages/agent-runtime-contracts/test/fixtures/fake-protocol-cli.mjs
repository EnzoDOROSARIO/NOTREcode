#!/usr/bin/env node
// The executable `fakeProtocol` stands for: one JSON line per event, the prompt as an argument. It is the smallest
// protocol an external runtime can drive, and what a provider copies before wiring its own CLI in.
//
//   node fake-protocol-cli.mjs --prompt "hello" [--resume <session>]
//   {"session":"sess-1"}
//   {"text":"fake-cli heard: hello"}
//
// Both keys are optional in a line (`fakeProtocol.parseLine` decodes either alone), and a line that is not JSON is not
// an event. The prompt may also arrive on stdin, for a runtime that prefers piping it.
const argv = process.argv.slice(2)
const flag = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? (argv[index + 1] ?? null) : null
}

const write = event => process.stdout.write(`${JSON.stringify(event)}\n`)

const answer = prompt => {
  write({ session: flag('--resume') ?? 'fake-session' })
  write({ text: `fake-cli heard: ${prompt}` })
}

const prompt = flag('--prompt')
if (prompt === null) {
  let input = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    input += chunk
  })
  process.stdin.on('end', () => answer(input.trim()))
} else {
  answer(prompt)
}
