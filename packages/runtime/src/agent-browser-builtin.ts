import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools, type ToolExposure } from '@notrecode/mcp/contracts'
import { threadsArchive, threadsPurge } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { builtin, type BuiltinPlugin } from './builtins.ts'
import { loadPlugin } from './plugin-loaders.gen.ts'

/** What a thread's browser accepts beyond its own switch: the adapter it drives and where a profile may live. */
const AgentBrowserConfig = Schema.Struct({
  adapter: Schema.optionalKey(Schema.Literal('playwright')).annotate({
    description: 'The browser engine the sidecar drives. One adapter today: playwright.',
  }),
  profileRoot: Schema.optionalKey(Schema.String).annotate({
    description: 'The directory the per-thread Chromium profiles are made in. System temp by default; a browser people sign in to is refused.',
  }),
})

/** A thread id positional that falls back to the thread of the agent turn the command runs in. */
const threadArgument = { field: 'threadId', env: 'NOTRE_THREAD_ID' }

/**
 * The nine browser operations on every channel from one declaration: agent tool, MCP tool, generated `notre browser …`
 * command with flags from the Schemas, and a web palette action. A snapshot prints the page title and its URL, so an
 * agent reads what it is looking at before it clicks a ref.
 */
const browserExposures: ReadonlyArray<ToolExposure> = [
  {
    _tag: 'Tool',
    operation: 'browser.navigate',
    cli: { capabilities: [], path: ['browser', 'navigate'], positional: [threadArgument, 'url'] },
    render: { _tag: 'Text', lines: ['opened {threadId}'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.status',
    cli: { capabilities: [], path: ['browser', 'status'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: ['browser open: {open}'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.snapshot',
    cli: { capabilities: [], path: ['browser', 'snapshot'], positional: [threadArgument] },
    render: {
      _tag: 'Text',
      lines: ['{url}', { each: 'nodes', lines: ['{ref}  {role}  {name|head:80}'] }],
    },
  },
  {
    _tag: 'Tool',
    operation: 'browser.click',
    cli: { capabilities: [], path: ['browser', 'click'], positional: [threadArgument, 'ref'] },
    render: { _tag: 'Text', lines: ['clicked {ref} in {threadId}'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.fill',
    cli: { capabilities: [], path: ['browser', 'fill'], positional: [threadArgument, 'ref', 'value'] },
    render: { _tag: 'Text', lines: ['filled {ref} in {threadId}'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.screenshot',
    cli: { capabilities: [], path: ['browser', 'screenshot'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: ['{base64|head:40}… (PNG, base64)'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.console',
    cli: { capabilities: [], path: ['browser', 'console'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: [{ each: 'entries', lines: ['{kind}  {text|firstLine|head:120}'], empty: 'the page logged nothing' }] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.network',
    cli: { capabilities: [], path: ['browser', 'network'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: [{ each: 'entries', lines: ['{method}  {status}  {url|head:120}'], empty: 'the page requested nothing' }] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.close',
    cli: { capabilities: [], path: ['browser', 'close'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: ['closed the browser of {threadId}'] },
  },
]

/**
 * `browser.*` is only offered when it is asked for: one browser with a URL open costs real coverage. A thread that is
 * archived or purged has no browser.
 */
const closeOn = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    // A thread with no browser has nothing to close, and an archived thread must still archive: a refusal is the answer.
    yield* kernel.invokeEncoded('browser.close', { threadId }).pipe(Effect.ignore)
  })

/**
 * The thread browser (`browser.*`). Off by default: a browser is a process and machine time this installation chooses to
 * spend, and the isolation the plan owes (OS sandbox, egress and portal grants) is not proven yet. `notre plugins enable
 * agent-browser` turns it on, and its nine operations then reach agents, MCP, the CLI and the palette from one
 * declaration. Closing, archiving or purging a thread closes that thread's browser and removes its profile.
 */
export const agentBrowserBuiltin = (): BuiltinPlugin =>
  builtin({
    id: 'agent-browser',
    description:
      'A browser per thread: agents open a page, read it as roles, names and refs, click and fill it, and read its console, requests and screenshots, in a fresh Chromium profile this machine starts.',
    enabledByDefault: false,
    config: AgentBrowserConfig,
    manifest: {
      name: 'Browser',
      tags: ['agents'],
      area: 'models',
      requires: { plugins: ['threads'] },
      capabilities: { operations: ['browser.*'], permissions: ['process'] },
    },
    load: async config => {
      // Imported lazily: a boot with the entry off never evaluates the plugin, its driver or its sidecar.
      const { browserPlugin } = await loadPlugin('@notrecode/agent-browser')
      const declared = browserPlugin({ enabled: true, ...config })
      return [
        definePlugin({
          id: 'agent-browser',
          version: '0.1.0',
          operations: declared.operations ?? [],
          setup: Effect.gen(function* () {
            const contributions = yield* declared.setup

            return [
              ...contributions,
              whenLoaded(exposeTools({ name: 'agent-browser', entries: browserExposures })),
              // The thread's browser is the thread's: archiving or purging it leaves no Chromium and no profile behind.
              whenLoaded(
                contribute(threadsArchive).observe({
                  name: 'close-thread-browser',
                  tap: event => (event._tag === 'Succeeded' ? closeOn(event.output.id) : Effect.void),
                }),
              ),
              whenLoaded(
                contribute(threadsPurge).observe({
                  name: 'close-purged-thread-browsers',
                  tap: event => (event._tag === 'Succeeded' ? Effect.forEach(event.input.threads, closeOn, { discard: true }) : Effect.void),
                }),
              ),
            ]
          }),
        }),
      ]
    },
  })
