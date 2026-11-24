// A stand-in for the official subscription CLIs (`claude`, `codex`, `opencode`, `copilot`). It answers the exact
// commands ai-accounts runs (auth status, login status, auth list, Claude's get_usage control request, Codex app-server's
// account/rateLimits/read) from a fixture, per profile. It only knows which account it serves through the profile
// environment variable, so a correct answer proves the profile isolation. No real CLI runs in tests: they would touch
// the user's subscriptions.
//
// argv: --as <kind> --fixture <json> <the driver's own args…>
// The fixture maps a profile directory's basename to { loggedIn, method, fiveHour, sevenDay, resetsAt, extra, primary, secondary }.
const argv = process.argv.slice(2)
const flag = name => {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : undefined
}
const kind = flag('--as')
const fixture = JSON.parse(flag('--fixture') ?? '{}')
const rest = argv.slice(argv.indexOf('--fixture') + 2)
const write = line => process.stdout.write(`${JSON.stringify(line)}\n`)

const profileDir = {
  claude: process.env.CLAUDE_CONFIG_DIR,
  codex: process.env.CODEX_HOME,
  opencode: process.env.XDG_CONFIG_HOME?.replace(/\/config$/, ''),
  copilot: process.env.COPILOT_HOME,
}[kind]
const profile = profileDir === undefined ? undefined : fixture[profileDir.split('/').filter(Boolean).at(-1)]

/** Calls `onLine` per stdin line; stdin stays open (the caller kills the process once it has its answer). */
const readLines = onLine => {
  let buffer = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', chunk => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline)
      buffer = buffer.slice(newline + 1)
      if (line.trim() !== '') onLine(JSON.parse(line))
      newline = buffer.indexOf('\n')
    }
  })
}

const claude = () => {
  if (rest[0] === 'auth' && rest[1] === 'status') {
    write({
      loggedIn: profile?.loggedIn === true,
      authMethod: profile?.loggedIn ? (profile.method ?? 'claude.ai') : 'none',
      configDirectory: profileDir ?? null,
    })
    return
  }
  if (rest[0] === 'auth' && rest[1] === 'login') return
  if (rest.includes('--input-format')) {
    readLines(message => {
      if (message.type !== 'control_request' || message.request?.subtype !== 'get_usage') return
      if (profile?.loggedIn !== true) {
        write({ type: 'control_response', response: { subtype: 'error', request_id: message.request_id, error: 'Not logged in · Please run /login' } })
        return
      }
      setTimeout(() => answerUsage(message), profile.usageDelayMs ?? 0)
    })
    return
  }
  process.stderr.write(`fake claude: unexpected args ${rest.join(' ')}\n`)
  process.exitCode = 2
}

const answerUsage = message =>
  write({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: message.request_id,
      response: {
        subscription_type: 'max',
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: profile.fiveHour ?? 0, resets_at: profile.resetsAt ?? null },
          seven_day: { utilization: profile.sevenDay ?? 0, resets_at: profile.resetsAt ?? null },
          seven_day_opus: null,
          extra_usage: profile.extra ?? null,
          model_scoped: [{ display_name: 'Fable', utilization: 100, resets_at: profile.resetsAt ?? null }],
        },
      },
    },
  })

const codex = () => {
  if (rest[0] === 'login' && rest[1] === 'status') {
    if (profile?.loggedIn === true) process.stderr.write(`Logged in using ${profile.method ?? 'ChatGPT'}\n`)
    else {
      process.stderr.write('Not logged in\n')
      process.exitCode = 1
    }
    return
  }
  if (rest[0] === 'login') return
  if (rest[0] === 'app-server') {
    readLines(message => {
      if (message.id === 1) write({ id: 1, result: { userAgent: 'fake-codex' } })
      if (message.id !== 2) return
      if (profile?.loggedIn !== true) {
        write({ id: 2, error: { code: -32600, message: 'not signed in' } })
        return
      }
      write({
        id: 2,
        result: {
          rateLimits: {
            limitId: 'codex',
            planType: profile.plan ?? 'plus',
            primary: { usedPercent: profile.primary ?? 0, resetsAt: profile.resetsAtSeconds ?? null, windowDurationMins: 300 },
            secondary: { usedPercent: profile.secondary ?? 0, resetsAt: profile.resetsAtSeconds ?? null, windowDurationMins: 10080 },
          },
        },
      })
    })
    return
  }
  process.stderr.write(`fake codex: unexpected args ${rest.join(' ')}\n`)
  process.exitCode = 2
}

const opencode = () => {
  if (rest[0] === 'auth' && rest[1] === 'list') {
    process.stdout.write(profile?.loggedIn === true ? '● OpenCode Go api\n' : 'No authenticated integrations\n')
    return
  }
  if (rest[0] === 'auth' && rest[1] === 'login') return
  process.exitCode = 2
}

if (kind === 'claude') claude()
else if (kind === 'codex') codex()
else if (kind === 'opencode') opencode()
else if (kind === 'copilot' && rest[0] === 'login') process.exitCode = 0
else {
  process.stderr.write(`fake cli: unknown kind ${kind}\n`)
  process.exitCode = 2
}
