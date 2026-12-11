// A fake warm `claude -p --input-format stream-json`, shaped after the claude-live captures (two-turns.ndjson): it answers
// every user line it reads with an init, an assistant echo and a result naming that line's uuid
// (`user_message_uuids`), and exits when its stdin closes. Unlike fake-claude.mjs it is not bound to one recording, so a
// test can drive any number of turns, reaps and resumes.
//
// FAKE_CLI_SPAWNS=<file>  one line per start: the pid and the arguments (a resume shows as `--resume <id>`)
// FAKE_WARM_GATE=<file>   when set, each result waits until this file exists (a turn held running)
/* oxlint-disable no-restricted-imports -- a child script tests spawn, with no Effect runtime */
import { appendFileSync, existsSync, watch } from 'node:fs'
import { basename, dirname } from 'node:path'

const spawns = process.env.FAKE_CLI_SPAWNS
if (spawns !== undefined) appendFileSync(spawns, `${process.pid} ${process.argv.slice(2).join(' ')}\n`)
const resumed = process.argv.indexOf('--resume')
const session = resumed >= 0 ? process.argv[resumed + 1] : 'warm-1'
const write = line => process.stdout.write(`${JSON.stringify(line)}\n`)
const gate = process.env.FAKE_WARM_GATE
// Waits on the gate's directory, so a held turn ends the moment the test writes the file.
const opened = () =>
  gate === undefined || existsSync(gate)
    ? Promise.resolve()
    : new Promise(resolve => {
        const watcher = watch(dirname(gate), (_, name) => {
          if (name !== basename(gate) || !existsSync(gate)) return
          watcher.close()
          resolve()
        })
        if (existsSync(gate)) {
          watcher.close()
          resolve()
        }
      })

let buffer = ''
let chain = Promise.resolve()
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let at
  while ((at = buffer.indexOf('\n')) >= 0) {
    const line = JSON.parse(buffer.slice(0, at))
    buffer = buffer.slice(at + 1)
    if (line.type !== 'user') continue
    const text = line.message.content.find(block => block.type === 'text')?.text ?? ''
    chain = chain.then(async () => {
      write({ type: 'system', subtype: 'init', session_id: session, model: 'claude-opus-5-5' })
      write({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text: `echo: ${text}` }] } })
      await opened()
      write({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'done',
        session_id: session,
        user_message_uuids: [line.uuid],
        model_usage_since_last_result: { 'claude-opus-5-5': { inputTokens: 10, outputTokens: 5, costUSD: 0.0001 } },
      })
    })
  }
})
process.stdin.on('end', () => chain.then(() => process.exit(0)))
