// A stand-in for `opencode run --format json --standalone`: it prints recorded event lines so the runtime, its parsing,
// message posting, usage, session resume, cancel and refusal path are tested without the real CLI (it spends the user's
// OpenCode Go subscription). Mode comes from argv (`--fake-hang`); the protocol's own flags are still passed through.
const argv = process.argv.slice(2)
const flag = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : null
}
const write = line => process.stdout.write(`${JSON.stringify(line)}\n`)
const time = () => 1_764_000_000_000

// The account's profile, as ai-accounts selects it: one set of XDG directories per account.
const profile = process.env.XDG_CONFIG_HOME ?? 'default'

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
    `prompt:${prompt} session:${flag('--session') ?? 'none'} dir:${directory} profile:${profile} auto:${argv.includes('--auto')} config:${process.env.OPENCODE_CONFIG_DIR ?? 'global'} claude-prompt:${process.env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT ?? 'on'} mcp:${process.env.OPENCODE_CONFIG_CONTENT ?? 'none'}`,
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

if (argv.includes('--fake-hang')) {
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
  process.stdin.on('end', () => run(input.trim()))
}
