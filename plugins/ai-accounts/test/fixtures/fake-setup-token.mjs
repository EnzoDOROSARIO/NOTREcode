#!/usr/bin/env node
// A stand-in for the `claude` binary at the one command the mint adapter runs, so a test can drive the real adapter
// through the real spawner without a subscription: it stands where the trusted configured binary stands, and the adapter
// passes it exactly `setup-token`.
//
// It answers from the environment, because the adapter hands a child an argument list and an environment and nothing
// else:
//   FAKE_MINT_MODE               ok | two-tokens | partial | no-token | nonzero | oversized | hang
//   FAKE_MINT_TOKEN              the token `ok` prints
//   FAKE_MINT_EXPECT_CONFIG_DIR  the pinned CLAUDE_CONFIG_DIR the adapter has to pass; "" accepts any
//
// Before answering it refuses what a real CLI would not be handed: anything but the bare `setup-token` argument (exit 9),
// a configuration directory other than the pinned one (exit 8) and any of the three credential overrides the adapter has
// to scrub (exit 7). A test that gets an answer therefore knows what reached the child, and a test that expects one of
// those refusals proves the check bites.
const mode = process.env.FAKE_MINT_MODE ?? 'ok'
const token = process.env.FAKE_MINT_TOKEN ?? ''
const expectedConfigDir = process.env.FAKE_MINT_EXPECT_CONFIG_DIR ?? null

/** Credentials that outrank the token this command mints: an inherited one would test someone else's login. */
const overriddenNames = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN']

const refuse = (exitCode, why) => {
  process.stderr.write(`${why}\n`)
  process.exit(exitCode)
}

const argv = process.argv.slice(2)
if (argv.length !== 1 || argv[0] !== 'setup-token') refuse(9, `argv is ${JSON.stringify(argv)}, not ["setup-token"]`)
if (expectedConfigDir !== null && expectedConfigDir !== '' && process.env.CLAUDE_CONFIG_DIR !== expectedConfigDir)
  refuse(8, 'CLAUDE_CONFIG_DIR is not the pinned configuration directory')
const inherited = overriddenNames.filter(name => process.env[name] !== undefined)
if (inherited.length > 0) refuse(7, `an ambient credential reached the CLI: ${inherited.join(', ')}`)
if (token === '') refuse(2, 'FAKE_MINT_TOKEN is empty')

/** The browser hand-off and the one approved line, as the command prints them before the token itself. */
const approved = [
  'Welcome to Claude Code',
  '',
  'Browser didn’t open? Use the URL below to sign in:',
  '',
  'https://claude.ai/oauth/authorize?code=true&client_id=fixture&state=fixture',
  '',
  'Paste code here if prompted >',
  '',
  '✓ Long-lived authentication token created successfully!',
  '',
].join('\n')

// A child whose reader has already given up gets EPIPE, which is the point of `oversized` and never a test failure.
process.stdout.on('error', () => {})

if (mode === 'ok') {
  process.stdout.write(`${approved}\n${token}\n\n`)
  process.stdout.write('Store this token securely and set it as CLAUDE_CODE_OAUTH_TOKEN where you need it.\n')
} else if (mode === 'two-tokens') {
  // Two complete tokens: the adapter has to refuse instead of picking one.
  process.stdout.write(`${approved}\n${token}\n${token}second\n`)
} else if (mode === 'partial') {
  // A token cut short, as a real approval never prints it.
  process.stdout.write(`${approved}\nsk-ant-oat01-cut\n`)
} else if (mode === 'no-token') {
  // A clean exit whose output carries no token at all.
  process.stdout.write(`${approved}\n`)
} else if (mode === 'nonzero') {
  process.stdout.write(`${approved}\n`)
  refuse(1, 'Error: not signed in. Run `claude auth login` first.')
} else if (mode === 'oversized') {
  process.stdout.write('x'.repeat(128 * 1024))
} else if (mode === 'hang') {
  // A command that waits for an approval nobody gives: it answers only to a signal, so a test waits on the process
  // table instead of on time.
  process.on('SIGTERM', () => process.exit(0))
  setInterval(() => {}, 1000)
} else {
  refuse(2, `unknown mode ${mode}`)
}
