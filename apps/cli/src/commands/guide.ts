import { Effect } from 'effect'
import { commandAliases, type AliasConfig } from '../command-aliases.ts'
import { commandGroups, type CommandEntry, visibleCommands } from '../command-table.ts'
import { contributedGuide } from '../contributed-help.gen.ts'
import { cliErrors } from '../errors.ts'
import { generatedFor } from '../exposed/load.ts'
import { exposedPlan } from '../exposed/plan.ts'
import { Output, render } from '../output.ts'

/** Concept chapters (BB's `guide`): what the pieces are and how they fit, not a flag reference. */
interface ChapterTexts {
  readonly [chapter: string]: string
}

const coreChapters: ChapterTexts = {
  start: `Getting started, five minutes, no account needed to look around: a first message names how to connect a model.

  notre setup                          trust, a login or API key, the default model, approvals (--yes unattended)
  notre                                the REPL: type a message, press Enter
  notre chat "<prompt>"                one turn on a new thread, streamed here
  notre -p "<prompt>"                 one headless turn, then exit
  notre serve                          the web UI at its address, with a one-use login link (notre web login mints more)
  notre pair                           a phone or another device (needs a relay: relay.url and relay.appUrl)
  notre share <thread> --with <did>    another installation (needs federation enabled)

From a checkout, build the served page first: node apps/web/src/build.ts (a release binary carries it).
Full pages: docs/start/quick-start.md and docs/start/concepts.md in the checkout.`,
  overview: `First run? \`notre guide start\` walks install → setup → first turn → web UI → invite someone.

NOTREcode is a plugin-first harness. Every behavior is an operation in a registry; the CLI, the web UI, agents
and peers all call the same operations. \`notre\` is a thin boundary: it parses argv, boots a runtime profile, calls
operations and renders what comes back.

  notre                     the interactive REPL on a terminal (help otherwise)
  notre chat "<prompt>"     one turn on a new thread, streamed here
  notre -p "<prompt>"       one headless turn (text, json or stream-json)
  notre <group> <command>   one-shot commands; \`notre guide commands\` lists them all
  notre ops describe <id>   the exact input/output/error schema of any operation`,
  profiles: `A profile is one person's saved settings and plugin switches, with a name. \`minimal\` is the defaults every
installation runs; \`full\` turns on every first-party plugin that makes sense for one person; your own (\`mine\`) is what
that person saved. Layers: defaults → installation → profile → project → thread.

  notre profiles list                    the built-in ones, yours, and what each changes
  notre profiles create mine --from-current  save what you set up as a profile
  notre profiles use mine               select it (--this-project for one project only)
  notre profiles show mine               the document, its extends chain, every setting it changes
  notre profiles export mine             a notreprofile1. string another person imports

A project can carry each collaborator's profile as a shared base under their home copy of the same name; \`extends\`
builds one profile on another.`,
  threads: `A thread is a durable conversation: messages from people, agents and tools, in order (seq). A thread belongs to
a project (the directory you ran \`notre\` in, or NOTRECODE_PROJECT). Threads survive every process: the REPL, \`notre -p\`
and the web UI read the same ones.

  notre threads list [--limit n --cursor c]   newest first, one page at a time
  notre threads new "<title>"                 create one
  notre threads show [<id>]                   one thread and its newest messages ($NOTRE_THREAD_ID by default)
  notre -c -p "<prompt>"                      continue the latest thread of this project
  notre -p --resume <id> "<prompt>"           continue a specific thread
  notre -r                                    pick one of this project's recent threads (arrow keys or a digit, Enter)
  notre -r <id>                               continue a given thread; a unique id prefix is enough`,
  runs: `A run is durable work with a journal: an agent turn is a run of kind agent.turn. Runs park when a tool call needs
approval (waitingApproval) and resume when someone answers, from any process. Closing a terminal never loses a run.

  notre runs list [--state s --kind k --thread t --limit n] | show <id> | watch [<id>] [--after <cursor>]
  notre runs approve <id> | reject <id> [--reason] | cancel <id> | pause <id> | resume <id> [--re-pin] | retry <id> [--re-pin]
  notre runs kinds                            the run kinds plugins registered`,
  agents: `An agent is a configured system prompt, model, tool allowlist and approval mode
(plugins.builtin.agent-loop.config.agents). The default agent always exists. Pick one with --agent (headless,
chat) or /agent in the REPL. \`notre agents list\` and \`notre agents show <id>\` show them with the tools each may call.`,
  models: `Models come from provider accounts you add with \`notre setup\` or \`notre accounts add\` (plugins.builtin.models.config.accounts; every apiKey is a
secret:ALIAS reference resolved from the environment). Pick one with --model provider/model or /model in the REPL.
\`notre models list [--provider <id>]\` shows what is available. NOTRECODE_SCRIPTED_MODEL=<file.json> replays a scripted model
(tests and demos, no API key).`,
  workspaces: `With the workspace built-in, each thread can own a JJ workspace beside the project; its file and shell
tools then resolve inside it. \`notre chat new "<text>" --workspace\` or \`notre -p --workspace\` creates one with the
thread; \`notre workspaces list\` shows them; \`notre workspaces integrate <thread>\` lands the work on its base.`,
  plugins: `Plugins contribute to operations (admit, prepare, around, impl, finalize, observe). Installation and project
*.plugin.ts files load once per command (watched by \`notre serve\`). Every loaded version is recorded:
\`notre plugins history\`, and \`notre plugins revert <id>\` serves an earlier one again.`,
  ops: `The registry is the CLI. Everything a command does is reachable directly:

  notre ops list [--kind query|mutation|stream|subscription]
  notre ops describe <id>               JSON Schema of input, output and error
  notre ops run <id> '<json>'           one call; '-' or --input - reads the JSON from stdin
  notre ops watch <id> '<json>'         a stream, one JSON line per element
  notre ops explain <id> ['<json>']     which plugin implements it, every guard and decorator, and why`,
  mcp: `\`notre mcp serve\` speaks MCP over stdio, so an MCP client starts it as a child process: the tools it serves are
the ones exposed by the installation that process runs in (its NOTRECODE_HOME, project and config), and every write an MCP
caller runs follows that installation's approval policy (plugins.builtin.mcp.config.callerWrites, approvals.mode).

  claude mcp add notrecode -- notre mcp serve   register this installation with Claude Code
  notre help mcp                              the mcp commands, their flags, and the HTTP endpoint \`notre serve\` mounts
  notre tools                                 what is exposed, the same list a client sees

A client discovers tools with \`tools/list\`; when the surface is progressive some tools are deferred and reached through
\`tools.search\`, \`tools.describe\` and \`tools.call\`, so one \`tools/list\` answer need not list every exposed tool.`,
  config: `Configuration lives in $NOTRECODE_HOME/config.json (installation, default ~/.notrecode) and
<project>/.notrecode/config.json (project; it may tighten, never widen trust). Secrets are secret:ALIAS references,
resolved from NOTRECODE_SECRET_<ALIAS> at boot and never printed.`,
  serve: `\`notre serve [--host] [--port]\` binds the transport (WebSocket + HTTP) with the runtime's server profile. With
no server.tokens, a loopback or tailnet bind mints the owner token itself (secret:SERVER_OWNER in NOTRECODE_HOME/secrets,
mode 0600, never printed); a public bind refuses and names the fix. Plugin files are watched and hot-reloaded there.
Fleet and federation commands talk to it.`,
  page: `Driving an open web UI tab (WebMCP) starts with a person: pairing is human-confirmed, on purpose.

  1. In the NOTREcode tab you mean, click Pair WebMCP: the strip shows a pairing id (five minutes, dies with the tab).
  2. notre page tools --remote --pairing <id>                 what that tab registered
  3. notre page call page.state --remote --pairing <id>       read it; any listed tool takes --input '<json>'
  4. Revoke WebMCP in the strip, or close the tab, to end it.

--remote is this installation's running \`notre serve\`; --server <name> a paired one. Approving, sending and accepting a
review are not page tools: the person clicks them. Nobody at the browser? Use Playwright on a scratch instance (the
verify-notrecode skill's shot and smoke); unattended pairing on a real profile is not offered.`,
  fleet: `fleet.enabled turns \`notre serve\` into a coordinator. \`notre fleet enroll\` prints a \`notre worker join\` line for
another machine; \`notre tests run <files…>\` shards test files across workers.`,
  federation: `federation.enabled lets installations share single threads with signed capabilities:
\`notre federation id\`, \`notre share <thread> --with <did>\`, \`notre accept '<invitation>'\`, \`notre threads remote list\`.`,
  json: `Scripting contract (schemaVersion 1):

  success   --json prints the bare operation output on stdout (no wrapper; \`notre ops describe <id>\` has the schema).
            Streams print JSONL, one element per line. --quiet drops human output, never JSON or errors.
  failure   stderr gets {"schemaVersion":1,"ok":false,"error":{"code","message","hint"}} with --json; a readable
            "error:"/"hint:" pair otherwise. stdout stays empty or holds only what succeeded before the failure.
  exit      0 ok · 1 failure · 2 usage (unknown_command, unknown_option, missing_required, unexpected_argument,
            invalid_value) · 4 not_found · 5 not_applied · 130 cancelled/interrupted`,
  headless: `\`notre -p "<prompt>"\` (or \`printf … | notre -p\`) runs one turn and exits (Claude Code's -p contract).

  --output-format text          the answer on stdout, progress on stderr
  --output-format json          one object: {type:"result", subtype, is_error, result, structured_output?,
                                session_id, threadId, runId, state, num_turns, duration_ms, usage, total_cost_usd}
  --output-format stream-json   JSONL: {type:"system",subtype:"init"} → step_start, delta, tool_call, tool_result,
                                approval, compacted, run, step_finish, turn_finish … → {type:"result"}.
                                Every line has seq (strictly increasing), at, session_id, threadId, runId.
  -c / --resume [id]            continue the latest thread here / a given thread (a unique prefix is
                                enough; no id continues the latest, and the REPL picks on a terminal)
  --agent, --model, --workspace, --permission-mode ask|auto-edit|full-auto
  --yes                         approve parked tool calls; without it a non-terminal run stops with a hint
  --json-schema '<schema>'      the final answer must be JSON matching it → structured_output
  --include-partial-messages    stream-json also carries reasoning_delta and run_activity lines
  @path in the prompt           attaches that file's content
Ctrl-C interrupts the turn (agent.interrupt), waits for it to end cancelled, and exits 130.`,
  repl: `Bare \`notre\` on a terminal opens the REPL (\`notre repl\` forces it, e.g. with piped stdin). Type a message to run a
turn; text streams as it arrives. \`notre repl -c\` continues the most recent thread, \`notre repl -r\` picks one (arrow keys or
a digit, Enter), \`notre repl -r <id>\` opens a given one. Slash commands: /new /threads /switch /model /agent /approve /reject /stop
/compact /status /help /exit, plus every command as /<command> (/runs list, /ops describe threads.list).
!<cmd> runs a shell command in the project; @path attaches a file. Ctrl-C interrupts a running turn; at the prompt,
press it twice to leave (or Ctrl-D, /exit). History lives in $NOTRECODE_HOME/history. Nothing is lost on exit: threads
and runs are durable, \`notre runs list\` shows a turn you left running.`,
  env: `Inside an agent turn, every shell command gets NOTRE_THREAD_ID, NOTRE_RUN_ID, NOTRE_PROJECT, NOTRE_WORKSPACE, NOTRE_HOME and
NOTRE_CLI, so a nested \`$NOTRE_CLI threads show\` targets the turn's thread without flags. Commands that take a thread or
run id default to NOTRE_THREAD_ID / NOTRE_RUN_ID, and \`notre ops run\` fills a \`thread\` a query or \`fleet.run\` leaves out (never
another mutation's); NOTRE_PROJECT is the project when NOTRECODE_PROJECT is unset.
NOTRECODE_HOME and NOTRECODE_PROJECT override the installation home and project.`,
  completions: `\`notre completions bash|zsh|fish\` prints a small script that asks \`notre __complete <words…>\` for candidates,
so operation ids, thread ids, run ids and enum values stay live. Install: \`notre completions zsh > ~/.zfunc/_notre\`
(zsh, with fpath), \`notre completions bash > ~/.local/share/bash-completion/completions/notre\`,
\`notre completions fish > ~/.config/fish/completions/notre.fish\`.`,
}

/** The core chapters, then each one a shipped plugin declares (`notrecode.cliGuide`). */
const declared: ChapterTexts = { ...coreChapters, ...Object.fromEntries(contributedGuide.map(chapter => [chapter.chapter, chapter.text])) }

export const chapterNames = ['commands', ...Object.keys(declared)]

/** The overview ends with every chapter there is, so a plugin's chapter is listed without core naming it. */
const chapters: ChapterTexts = {
  ...declared,
  overview: `${declared.overview ?? ''}

Chapters: ${Object.keys(declared).join(' ')}.
Read one with \`notre guide <chapter>\`.`,
}

const groupOf = (entry: CommandEntry) => entry.path.split(' ')[0] ?? ''

/** `notre guide commands [group]`: every command with what it calls and what --json prints; `--json` is the table itself. */
const commands = (group: string | undefined) =>
  Effect.gen(function* () {
    const out = yield* Output
    // The generated commands too: exposure is part of the command table.
    const generated = yield* generatedFor.current
    // The one-letter shorthands, from the same table help and completion read (`notre t l` is `notre threads list`), with this
    // installation's `cli.aliases` laid over the declarations so the page names the letters it actually accepts.
    const config = yield* commandAliases.readConfig().pipe(
      Effect.catch(() =>
        Effect.succeed<AliasConfig>({
          configured: undefined,
          barePrompt: 'explicit',
          problem: 'this home\u2019s config.json cannot be read; the declared aliases run',
        }),
      ),
    )
    const aliases = commandAliases.table({ generated, config })
    const all = [...visibleCommands, ...exposedPlan.entries(generated.commands)]
    // The shorthand each command answers to rides with its row, so `--json` (the docs page) lists it too.
    const rows = all.map(entry => {
      const shorthand = aliases.shorthand(entry.path)
      return shorthand === undefined ? entry : { ...entry, shorthand }
    })
    const entries = rows.filter(entry => group === undefined || groupOf(entry) === group)
    if (entries.length === 0)
      return yield* cliErrors.failure(
        `no command group named ${group}`,
        `Groups: ${[...new Set(all.map(groupOf).filter(name => name.length > 0))].join(', ')}.`,
        'not_found',
      )
    yield* render(
      entries,
      Effect.forEach(
        entries,
        entry =>
          Effect.gen(function* () {
            const calls =
              entry.target.kind === 'operations'
                ? entry.target.operations.join(', ')
                : entry.target.kind === 'local'
                  ? `(local: ${entry.target.action})`
                  : '(any operation)'
            const shorthand = 'shorthand' in entry && typeof entry.shorthand === 'string' ? entry.shorthand : undefined
            yield* out.line(shorthand === undefined ? `notre ${entry.path}`.trimEnd() : `notre ${entry.path}  (${shorthand})`.trimEnd())
            yield* out.line(`  ${entry.summary}`)
            yield* out.line(`  calls: ${calls}`)
            yield* out.line(`  --json: ${entry.json}`)
          }),
        { discard: true },
      ),
    )
  })

export const runGuide = (options: { readonly chapter: string | undefined; readonly group: string | undefined }) =>
  Effect.gen(function* () {
    const out = yield* Output
    if (options.chapter === 'commands') return yield* commands(options.group)
    const name = options.chapter ?? 'overview'
    const text = Object.hasOwn(chapters, name) ? chapters[name] : undefined
    if (text === undefined) return yield* cliErrors.failure(`no guide chapter named ${name}`, `Chapters: ${chapterNames.join(', ')}.`, 'not_found')
    const group = commandGroups[name]
    yield* render({ chapter: name, text }, out.line(group === undefined ? text : `${text}\n\nSee also: notre guide commands ${name}`))
  })
