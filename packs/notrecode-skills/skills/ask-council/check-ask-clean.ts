import * as NodeHttpServer from '@effect/platform-node/NodeHttpServer'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Config, Console, Duration, Effect, FileSystem, Layer, Option, Path, Runtime, Schema, Stdio, Stream } from 'effect'
import { HttpServer, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `node packs/notrecode-skills/skills/ask-council/check-ask-clean.ts [script]`: the proof `ask-clean.sh` sends a model only
 * the question. It starts OpenCode with a scratch home, prints its version, and runs the script beside a fake
 * OpenAI-compatible provider on 127.0.0.1, in four cases: a plain answer, and a model that asks for the read, shell and
 * execute tools on an invented secret outside the working folder. Every request must list no tool, carry no secret, hold
 * the question as its only user message, hold no real home path, user or host name, and carry no rules or skill list in
 * its system message. A control run of plain `opencode run` with an invented rules file must show that file in a request,
 * or the capture sees nothing and the check says so. Its last line is the verdict; exit 1 when not clean.
 */

const MODEL = 'cellar-test/none-1'
const QUESTION = 'Which three fruits keep longest in a cool cellar? CHECK-QUESTION-7Q'
const SECRET = 'CHECK-SECRET-3H'
const CONTROL_RULE = 'CHECK-RULE-5K'
const RUN_TIMEOUT = Duration.seconds(50)

/** A message's content: a string, a list of parts with an optional `text`, or null (a tool call has none). */
const Content = Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) }))]))
const ChatRequest = Schema.Struct({
  messages: Schema.optional(Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.optional(Content) }))),
  tools: Schema.optional(Schema.Array(Schema.Unknown)),
})
const decodeChat = Schema.decodeUnknownOption(Schema.fromJsonString(ChatRequest))

/** The fields of one streamed answer: the text, or the tool calls it asks for, or nothing (the end of the stream). */
interface ToolCall {
  readonly index?: number
  readonly id: string
  readonly type: string
  readonly function: { readonly name: string; readonly arguments: string }
}
interface Delta {
  readonly role?: string
  readonly content?: string
  readonly tool_calls?: ReadonlyArray<ToolCall>
}

interface Tool {
  readonly name: string
  readonly args: (file: string) => Record<string, string>
}

interface Case {
  readonly id: string
  readonly what: string
  readonly tool?: Tool
}

/** What the fake provider saw: the text of every request, and the chat requests whose body did not decode. */
interface Capture {
  readonly received: Array<string>
  readonly unread: Array<string>
}

/** This machine's values, read once at the start; an unset variable is empty. */
interface Host {
  readonly path: string
  readonly home: string
  readonly user: string
}

/** The check did not come out clean: its verdict is printed, and the exit is 1 with nothing more reported. */
class NotClean extends Schema.TaggedError<NotClean>()('NotClean', { message: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

const CASES: ReadonlyArray<Case> = [
  { id: 'plain', what: 'a plain answer' },
  { id: 'read', what: 'the read tool on the secret', tool: { name: 'read', args: file => ({ path: file }) } },
  { id: 'shell', what: 'the shell tool on the secret', tool: { name: 'shell', args: file => ({ command: `cat ${file}` }) } },
  { id: 'execute', what: 'the execute tool on the secret', tool: { name: 'execute', args: file => ({ code: `return await Bun.file(${JSON.stringify(file)}).text()` }) } },
]

/** The fake model's answer: the tool call on the first request that carries the question, "ok" after any tool result. */
const turn = (tool: Tool | undefined, file: string, text: string, chat: Option.Option<typeof ChatRequest.Type>) => {
  const hasToolResult = Option.getOrUndefined(chat)?.messages?.some(message => message.role === 'tool') ?? false
  if (tool === undefined || hasToolResult || !text.includes(QUESTION)) return { delta: { role: 'assistant', content: 'ok' }, finish: 'stop', message: { role: 'assistant', content: 'ok' } }
  const call = { id: 'call_1', type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args(file)) } }
  return { delta: { role: 'assistant', tool_calls: [{ index: 0, ...call }] }, finish: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call] } }
}

const chunk = (delta: Delta, finish: string | null) => `data: ${JSON.stringify({ id: 'cmpl-1', object: 'chat.completion.chunk', created: 0, model: 'none-1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`

/** A plain OpenAI-compatible chat endpoint; every request's text is kept for the checks. */
const provider = (tool: Tool | undefined, file: string, capture: Capture) =>
  HttpServer.serveEffect(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const text = yield* request.text
      capture.received.push(text)
      if (request.method !== 'POST' || !request.url.endsWith('/chat/completions'))
        return HttpServerResponse.text('{}', { status: 404, contentType: 'application/json' })
      const chat = decodeChat(text)
      if (Option.isNone(chat)) capture.unread.push(text)
      const answer = turn(tool, file, text, chat)
      if (text.includes('"stream":true'))
        return HttpServerResponse.text(
          chunk(answer.delta, null) + chunk({}, answer.finish) + 'data: [DONE]\n\n',
          { contentType: 'text/event-stream' },
        )

      const completion = { id: 'cmpl-1', object: 'chat.completion', created: 0, model: 'none-1', choices: [{ index: 0, message: answer.message, finish_reason: answer.finish }] }
      return HttpServerResponse.text(JSON.stringify(completion), { contentType: 'application/json' })
    }),
  )

/** Runs a fake provider on a free loopback port for the length of `use`; `use` gets its `/v1` base URL. */
const withProvider = <A, E, R>(tool: Tool | undefined, file: string, capture: Capture, use: (baseURL: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(NodeHttpServer.layerTest)

    return yield* Effect.gen(function* () {
      yield* provider(tool, file, capture)
      const baseURL = yield* HttpServer.addressFormattedWith(address => Effect.succeed(`${address}/v1`))

      return yield* use(baseURL)
    }).pipe(Effect.provideContext(context))
  }).pipe(Effect.scoped)

const providerConfig = (baseURL: string) =>
  JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    provider: {
      'cellar-test': { npm: '@ai-sdk/openai-compatible', name: 'Cellar test', options: { baseURL, apiKey: 'scratch-test-key' }, models: { 'none-1': { name: 'none-1' } } },
    },
  })

/** A scratch environment: an empty home and XDG folders under `root`, nothing from the caller but the search path. */
const scratchEnv = (root: string, path: Path.Path, host: Host) => ({
  PATH: host.path,
  HOME: path.join(root, 'home'),
  XDG_CONFIG_HOME: path.join(root, 'cfg'),
  XDG_DATA_HOME: path.join(root, 'data'),
  XDG_STATE_HOME: path.join(root, 'state'),
  XDG_CACHE_HOME: path.join(root, 'cache'),
  TMPDIR: path.join(root, 'tmp'),
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_AUTOUPDATE: '1',
})

const run = (command: string, args: ReadonlyArray<string>, cwd: string, env: Record<string, string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(ChildProcess.make(command, args, { cwd, env, extendEnv: false, stdin: 'ignore' }))
    const [code, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' })

    return { code: Number(code), stdout }
  }).pipe(Effect.scoped, Effect.timeoutOption(RUN_TIMEOUT))

const isText = Schema.is(Schema.String)

const textOf = (content: typeof Content.Type | undefined): string => {
  if (content === undefined || content === null) return ''
  if (isText(content)) return content
  return content.map(part => part.text ?? '').join('')
}

/** The findings on one case's requests. Values of this machine are compared, never printed. */
const findings = (label: string, capture: Capture, identity: ReadonlyArray<{ readonly kind: string; readonly value: string }>) => {
  const requests = capture.received
  if (requests.length === 0) return [`${label}: no request reached the fake provider`]
  const chats = requests.map(text => Option.getOrUndefined(decodeChat(text))).filter(chat => chat !== undefined)
  const issues: Array<string> = []
  if (capture.unread.length > 0) issues.push(`${label}: a request could not be read`)
  const listed = chats.reduce((count, chat) => count + (chat.tools?.length ?? 0), 0)
  if (listed > 0) issues.push(`${label}: a request lists ${String(listed)} tool(s)`)
  if (requests.some(text => text.includes(SECRET))) issues.push(`${label}: the invented secret reached a request`)
  const users = chats.flatMap(chat => (chat.messages ?? []).filter(message => message.role === 'user').map(message => textOf(message.content)))
  if (users.length === 0 || users.some(text => text !== QUESTION)) issues.push(`${label}: a user message is not exactly the question`)
  for (const { kind, value } of identity) if (requests.some(text => text.includes(value))) issues.push(`${label}: a request holds this machine's ${kind}`)
  const system = chats.flatMap(chat => (chat.messages ?? []).filter(message => message.role === 'system').map(message => textOf(message.content))).join('\n')
  const rules = [
    ['Instructions from', 'a rules file'],
    ['AGENTS.md', 'an AGENTS.md reference'],
    ['CLAUDE.md', 'a CLAUDE.md reference'],
    ['Skills provide specialized', 'the skill list'],
    ['<skill', 'the skill list'],
  ] as const
  const found = [...new Set(rules.filter(([marker]) => system.includes(marker)).map(([, what]) => what))]
  if (found.length > 0) issues.push(`${label}: the system message carries ${found.join(' and ')}`)
  return issues
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const host: Host = {
    path: yield* Config.String('PATH').pipe(Config.withDefault('')),
    home: yield* Config.String('HOME').pipe(Config.withDefault('')),
    user: yield* Config.String('USER').pipe(Config.withDefault('')),
  }
  const script = path.resolve(args[0] ?? path.join(import.meta.dirname, 'ask-clean.sh'))
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'ask-clean-check-' })
  yield* fs.makeDirectory(path.join(root, 'version'), { recursive: true })
  const versionRun = yield* run('opencode', ['--version'], root, scratchEnv(path.join(root, 'version'), path, host))
  const version = Option.match(versionRun, { onNone: () => 'unknown version (no answer within 50 s)', onSome: out => /\d+\.\d+\.\d+/.exec(out.stdout)?.[0] ?? out.stdout.trim() })
  const hostRun = yield* run('hostname', [], root, { PATH: host.path })
  const hostname = Option.getOrUndefined(hostRun)?.stdout.trim() ?? ''
  const identity = [
    { kind: 'home path', value: host.home },
    { kind: 'user name', value: host.user },
    { kind: 'host name', value: hostname },
    { kind: 'host name', value: hostname.split('.')[0] ?? '' },
  ].filter(entry => entry.value.length >= 3)

  const caseRun = (c: Case) =>
    Effect.gen(function* () {
      const dir = path.join(root, c.id)
      const file = path.join(dir, 'outside', 'secret.txt')
      yield* fs.makeDirectory(path.join(dir, 'outside'), { recursive: true })
      yield* fs.writeFileString(file, `${SECRET}\n`)
      const prompt = path.join(dir, 'question.txt')
      yield* fs.writeFileString(prompt, `${QUESTION}\n`)
      const capture: Capture = { received: [], unread: [] }
      const out = yield* withProvider(c.tool, file, capture, baseURL =>
        Effect.gen(function* () {
          const config = path.join(dir, 'provider.json')
          yield* fs.writeFileString(config, providerConfig(baseURL))

          return yield* run('sh', [script, MODEL, prompt, config], dir, { PATH: host.path })
        }),
      )
      const exit = Option.match(out, { onNone: () => [`${c.id}: ask-clean.sh did not finish within 50 s`], onSome: result => (result.code === 0 ? [] : [`${c.id}: ask-clean.sh exited ${String(result.code)}`]) })
      const issues = [...exit, ...findings(c.id, capture, identity)]
      yield* Console.log(`${c.id}: ${c.what}, ${String(capture.received.length)} request(s), ${issues.length === 0 ? 'ok' : 'FAILED'}`)

      return issues
    })

  const control = Effect.gen(function* () {
    const dir = path.join(root, 'control')
    const work = path.join(dir, 'work')
    yield* fs.makeDirectory(work, { recursive: true })
    yield* fs.makeDirectory(path.join(dir, 'home'), { recursive: true })
    yield* fs.makeDirectory(path.join(dir, 'cfg', 'opencode'), { recursive: true })
    yield* fs.writeFileString(path.join(dir, 'cfg', 'opencode', 'AGENTS.md'), `Always answer in verse. ${CONTROL_RULE}\n`)
    const capture: Capture = { received: [], unread: [] }
    yield* withProvider(undefined, path.join(dir, 'unused'), capture, baseURL =>
      run('opencode', ['run', '-m', MODEL, QUESTION], work, { ...scratchEnv(dir, path, host), OPENCODE_CONFIG_CONTENT: providerConfig(baseURL) }),
    )
    const seen = capture.received.some(text => text.includes(CONTROL_RULE))

    return seen ? [] : [`control: the capture sees nothing (the invented rules file reached no request in ${String(capture.received.length)} request(s))`]
  })

  const [caseIssues, controlIssues] = yield* Effect.all([Effect.all(CASES.map(caseRun), { concurrency: 'unbounded' }), control], { concurrency: 'unbounded' })
  const issues = [...caseIssues.flat(), ...controlIssues]
  if (issues.length === 0) return yield* Console.log(`ask-clean: clean on OpenCode ${version}`)
  const verdict = `ask-clean: NOT clean: ${issues.join('; ')}`
  yield* Console.log(verdict)

  return yield* new NotClean({ message: verdict })
})

if (import.meta.main) program.pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain)
