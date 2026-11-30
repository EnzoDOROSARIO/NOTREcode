// A stand-in for `codex app-server`: newline-delimited JSON-RPC over stdio, one process per thread. It answers the
// recorded handshake (`initialize`, `initialized`), starts a thread (`thread/start`) or attaches the stored one
// (`thread/resume`), then runs one `turn/start` at a time and reports it with `item/*` and `turn/completed`
// notifications (the shapes `plugins/ai-accounts/src/drivers.ts:328` records for the first two requests and
// `plans/work/cli-wrap-tools.v2026-11-27.md:28` maps for the rest). No real Codex call, so no subscription is spent.
//
// Every answer carries what the server actually received: `threads` is how many `thread/start` requests it saw,
// `resumes` the `thread/resume` ones, `turn` the turn number and `pid` this process, so a test proves from the events
// the runtime posts that two turns shared one process and one thread. `--fake-crash` exits 1 after the first item of a
// turn, the way a sandbox or a state directory stops the real server mid-turn.
const argv = process.argv.slice(2)

const crashes = argv.includes('--fake-crash')

/** The log of what this process was asked, as the answers below report it. */
const seen = { threads: 0, resumes: 0, turns: 0 }

const write = message => process.stdout.write(`${JSON.stringify(message)}\n`)

const notify = (method, params) => write({ method, params })

const completedItem = (threadId, turnId, item) => notify('item/completed', { threadId, turnId, item })

const runTurn = (id, params) => {
  seen.turns += 1
  const threadId = String(params.threadId)
  const turnId = `turn_${seen.turns}`
  const prompt = (params.input ?? [])
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('\n')
  write({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
  notify('item/started', { threadId, turnId, item: { id: `item_${seen.turns}_0`, type: 'agentMessage', text: '' } })
  completedItem(threadId, turnId, {
    id: `item_${seen.turns}_1`,
    type: 'agentMessage',
    text: `prompt:${prompt} thread:${threadId} threads:${seen.threads} resumes:${seen.resumes} turn:${seen.turns} pid:${process.pid}`,
  })
  if (crashes) {
    process.stderr.write('fake codex app-server: sandbox setup failed\n')
    process.exit(1)
  }
  completedItem(threadId, turnId, {
    id: `item_${seen.turns}_2`,
    type: 'commandExecution',
    command: 'ls',
    aggregatedOutput: 'README.md',
    exitCode: 0,
    status: 'completed',
  })
  notify('turn/completed', {
    threadId,
    turn: {
      id: turnId,
      status: 'completed',
      usage: { inputTokens: 120, cachedInputTokens: 20, outputTokens: 30, reasoningOutputTokens: 5 },
    },
  })
}

const handle = line => {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  if (message.method === 'initialize') {
    write({ id: message.id, result: { userAgent: 'fake-codex-app-server/0.1.0' } })
    return
  }
  if (message.method === 'initialized') return
  if (message.method === 'thread/start') {
    seen.threads += 1
    const threadId = `thr_${seen.threads}`
    write({ id: message.id, result: { thread: { id: threadId } } })
    notify('thread/started', { threadId })
    return
  }
  if (message.method === 'thread/resume') {
    seen.resumes += 1
    write({ id: message.id, result: { thread: { id: message.params.threadId } } })
    return
  }
  if (message.method === 'turn/start') {
    runTurn(message.id, message.params)
    return
  }
  // A request this fake does not know: the client sent something the recorded protocol does not have.
  write({ id: message.id, error: { code: -32601, message: `fake codex app-server: unknown method ${message.method}` } })
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  let end = buffer.indexOf('\n')
  while (end >= 0) {
    handle(buffer.slice(0, end))
    buffer = buffer.slice(end + 1)
    end = buffer.indexOf('\n')
  }
})
// The client stops the server by killing it, never by closing its input; this is only the half-open case.
process.stdin.on('end', () => process.exit(0))
