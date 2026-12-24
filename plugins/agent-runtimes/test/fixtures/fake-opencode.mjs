// A stand-in for `opencode run --format json --standalone`: it prints recorded event lines so the runtime, its parsing,
// message posting, usage, session resume, cancel and refusal path are tested without the real CLI (it spends the user's
// OpenCode Go subscription). Mode comes from argv (`--fake-hang`); the protocol's own flags are still passed through.
//
// `serve --stdio` is OpenCode's own server (`serve` below), for `run --server <url>`: a message joins the turn through its
// inbox. `--fake-no-serve` is an OpenCode whose server does not start. A prompt that says `long command` runs one until it
// is moved to the background, a message is read at the step after it, and three more words choose what goes otherwise:
// `stuck` (nothing moves it), `leaving` (the turn ends as the message arrives), `failing` (it fails as the message arrives).
/* oxlint-disable no-restricted-imports -- a child script tests spawn, with no Effect runtime */
import { createServer } from 'node:http'
/* oxlint-enable no-restricted-imports */

const argv = process.argv.slice(2)
const flag = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : null
}
const write = line => process.stdout.write(`${JSON.stringify(line)}\n`)
const time = () => 1_764_000_000_000

// The account's profile, as ai-accounts selects it: one set of XDG directories per account.
const profile = process.env.XDG_CONFIG_HOME ?? 'default'

// A test may ask it to name the argv it received, as `fake-cli.mjs` does.
const echoes = argv.includes('--fake-echo-argv') ? ` argv:[${argv.join(' ')}]` : ''

/** opencode picks its directory from `PWD`, not from the process cwd: that is the trap this fixture reproduces. */
const directory = process.env.PWD ?? process.cwd()

const head = sessionID => {
  write({ type: 'step_start', timestamp: time(), sessionID, part: { id: 'prt-step', sessionID, messageID: 'msg-1', type: 'step-start' } })
  write({
    type: 'reasoning',
    timestamp: time(),
    sessionID,
    part: { id: 'prt-think', sessionID, messageID: 'msg-1', type: 'reasoning', text: 'weighing the request', time: { start: 1, end: 2 } },
  })
}

const answer = (sessionID, text) =>
  write({
    type: 'text',
    timestamp: time(),
    sessionID,
    part: { id: `prt-${text.length}`, sessionID, messageID: 'msg-1', type: 'text', text, time: { start: 1, end: 2 } },
  })

const run = prompt => {
  const sessionID = flag('--session') ?? 'ses-1'
  if (prompt.includes('usage-limit')) {
    head(sessionID)
    write({ type: 'error', timestamp: time(), sessionID, error: { type: 'unknown', message: 'OpenCode Go usage limit reached' } })
    process.exitCode = 1
    return
  }
  head(sessionID)
  write({
    type: 'tool_use',
    timestamp: time(),
    sessionID,
    part: {
      partID: 'prt-tool',
      sessionID,
      messageID: 'msg-1',
      type: 'tool',
      id: 'call-1',
      tool: 'bash',
      state: { status: 'completed', input: { command: 'ls' }, output: 'README.md', title: 'bash', metadata: {}, time: { start: 1, end: 2 } },
    },
  })
  answer(
    sessionID,
    `prompt:${prompt} session:${flag('--session') ?? 'none'} dir:${directory} profile:${profile} auto:${argv.includes('--auto')} config:${process.env.OPENCODE_CONFIG_DIR ?? 'global'} claude-prompt:${process.env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT ?? 'on'} beside:${flag('--server') !== null} mcp:${process.env.OPENCODE_CONFIG_CONTENT ?? 'none'}${echoes}`,
  )
  answer(sessionID, 'done')
  write({
    type: 'step_finish',
    timestamp: time(),
    sessionID,
    part: {
      id: 'prt-finish',
      sessionID,
      messageID: 'msg-1',
      type: 'step-finish',
      reason: 'stop',
      snapshot: 'snap-1',
      cost: 0.0123,
      tokens: { input: 120, output: 30, reasoning: 5, cache: { read: 20, write: 10 } },
    },
  })
}

const authorization = `Basic ${btoa(`opencode:${process.env.OPENCODE_PASSWORD ?? ''}`)}`

/** The server: one session, its inbox and the command it runs. The CLI asks a turn of it on `/fake/run`, line by line. */
const serve = () => {
  const listeners = new Set()
  const inbox = []
  let turn = null
  const emit = (type, data) => {
    for (const listener of listeners) listener.write(`data: ${JSON.stringify({ type, data })}\n\n`)
  }
  const print = line => turn.output.write(`${JSON.stringify({ timestamp: time(), sessionID: turn.sessionID, ...line })}\n`)
  const says = text =>
    print({ type: 'text', part: { id: `prt-${text}`, sessionID: turn.sessionID, messageID: 'msg-1', type: 'text', text, time: { start: 1, end: 2 } } })
  const commandEnds = (type, output) => {
    emit(type, { sessionID: turn.sessionID, id: 'call-long' })
    print({
      type: 'tool_use',
      part: {
        partID: 'prt-long',
        sessionID: turn.sessionID,
        messageID: 'msg-1',
        type: 'tool',
        id: 'call-long',
        tool: 'bash',
        state: { status: 'completed', input: { command: 'sleep 600' }, output, title: 'bash', metadata: {}, time: { start: 1, end: 2 } },
      },
    })
  }
  const ends = (type, exit) => {
    emit(type, { sessionID: turn.sessionID })
    turn.output.end(`${JSON.stringify({ exit })}\n`)
    turn = null
  }
  const readsInbox = () => {
    for (const message of inbox.splice(0)) {
      emit('session.inbox.delivered', { sessionID: turn.sessionID, inboxID: message.id })
      says(`read:${message.text}`)
    }
  }
  const starts = (output, { sessionID, prompt }) => {
    turn = { output, sessionID, prompt }
    emit('session.execution.started', { sessionID })
    emit('session.tool.called', { sessionID, id: 'call-long' })
    says('the command runs')
  }
  const steered = message => {
    inbox.push(message)
    if (turn?.prompt.includes('leaving')) ends('session.execution.succeeded', 0)
    else if (turn?.prompt.includes('failing')) {
      print({ type: 'error', error: { type: 'unknown', message: 'the model went away' } })
      ends('session.execution.failed', 1)
    }
  }
  const moves = () => {
    if (turn === null || turn.prompt.includes('stuck')) return
    commandEnds('session.tool.success', 'moved to the background')
    readsInbox()
    ends('session.execution.succeeded', 0)
  }
  const stops = resume => {
    if (turn === null) return
    commandEnds('session.tool.failed', 'stopped')
    emit('session.execution.interrupted', { sessionID: turn.sessionID })
    const goesOn = resume && inbox.length > 0
    if (goesOn) {
      emit('session.execution.started', { sessionID: turn.sessionID })
      readsInbox()
    }
    // OpenCode reports the stop as the turn's failure, also when the session went on after it.
    print({ type: 'error', error: { type: 'aborted', message: 'the session was interrupted' } })
    if (goesOn) ends('session.execution.succeeded', 1)
    else {
      turn.output.end(`${JSON.stringify({ exit: 1 })}\n`)
      turn = null
    }
  }
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== authorization) return response.writeHead(401).end()
    const url = new URL(request.url, 'http://localhost')
    const route = `${request.method} ${url.pathname.replace(/^\/api\/session\/[^/]+/, '')}`
    if (route === 'GET /api/event') {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write(`data: ${JSON.stringify({ type: 'server.connected', data: {} })}\n\n`)
      listeners.add(response)
      return response.on('close', () => listeners.delete(response))
    }
    let body = ''
    for await (const chunk of request) body += chunk
    if (route === 'POST /fake/run') return starts(response, JSON.parse(body))
    if (route === 'POST /prompt') steered(JSON.parse(body))
    else if (route === 'POST /background') moves()
    else if (route === 'POST /interrupt') stops(url.searchParams.get('resume') === 'true')
    else if (route.startsWith('DELETE /inbox/')) {
      const at = inbox.findIndex(message => route.endsWith(message.id))
      if (at >= 0) inbox.splice(at, 1)
    } else return response.writeHead(404).end()
    return response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
  })
  server.listen(0, '127.0.0.1', () => write({ url: `http://127.0.0.1:${server.address().port}` }))
  process.stdin.on('end', () => process.exit(0))
  process.stdin.resume()
}

/** `run --server <url>`: it prints what the server's session does and ends with it. */
const runBeside = async (url, prompt) => {
  const sessionID = flag('--session') ?? 'ses-1'
  head(sessionID)
  const response = await fetch(`${url}/fake/run`, { method: 'POST', headers: { authorization }, body: JSON.stringify({ sessionID, prompt }) })
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of response.body) {
    const lines = `${rest}${decoder.decode(chunk, { stream: true })}`.split('\n')
    rest = lines.pop()
    for (const line of lines) {
      const printed = JSON.parse(line)
      if (printed.exit === undefined) write(printed)
      else process.exitCode = printed.exit
    }
  }
}

if (argv.includes('serve')) {
  if (argv.includes('--fake-no-serve')) process.exitCode = 1
  else serve()
} else if (argv.includes('--fake-hang')) {
  head('ses-hang')
  answer('ses-hang', 'working')
  // opencode cancels its session on SIGTERM and exits: keep running until the runtime kills the process group.
  process.on('SIGTERM', () => process.exit(0))
  setInterval(() => {}, 1_000)
} else {
  let input = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    input += chunk
  })
  process.stdin.on('end', () => {
    const prompt = input.trim()
    if (prompt.includes('long command') && flag('--server') !== null) void runBeside(flag('--server'), prompt)
    else run(prompt)
  })
}
