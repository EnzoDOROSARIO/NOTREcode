import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const parse = <A>(text: string): A => JSON.parse(text)

describe('exposed tools and MCP servers on the CLI', () => {
  live(
    '`mao tools` lists the exposed tools, `mao tool` calls one with key=value pairs, and an unexposed operation is refused',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const listed = yield* run(['tools', '--json'])
        assert.isTrue(listed.success, listed.output)
        const catalog = parse<{ tools: ReadonlyArray<{ operation: string; readOnly: boolean }>; resources: ReadonlyArray<{ uri: string }> }>(listed.stdout)
        const operations = catalog.tools.map(tool => tool.operation)
        assert.includeMembers(operations, ['threads.list', 'threads.create', 'messages.send', 'tools.list'])
        assert.notInclude(operations, 'runs.recover')
        assert.includeMembers(
          catalog.resources.map(resource => resource.uri),
          ['maocode://threads', 'maocode://events'],
        )

        const created = yield* run(['tool', 'threads.create', 'title=from the tool command', '--json'])
        assert.isTrue(created.success, created.output)
        assert.strictEqual(parse<{ title: string }>(created.stdout).title, 'from the tool command')
        const page = yield* run(['tool', 'threads.list', '{}'])
        assert.include(page.stdout, 'from the tool command')

        const typed = yield* run(['tool', 'threads.list', 'includeArchived:=true'])
        assert.isTrue(typed.success, typed.output)
        const refused = yield* run(['tool', 'runs.recover'])
        assert.strictEqual(refused.failure?.code, 'not_found')
        assert.include(refused.failure?.hint ?? '', 'mao tools')
        const malformed = yield* run(['tool', 'threads.list', 'includeArchived:=yes'])
        assert.strictEqual(malformed.failure?.code, 'invalid_value')
      }),
    // Each command boots a full runtime in-process (about 300 ms here).
    10_000,
  )

  live(
    '`mao tools` discovers, describes and calls an exposed operation with the documented arguments',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args: [...args, '--json'] })
        const listed = yield* run(['tools', '--include', 'threads.list'])
        assert.isTrue(listed.success, listed.output)
        const search = yield* run(['tools', 'search', 'select:threads.list'])
        assert.isTrue(search.success, search.output)
        assert.deepStrictEqual(
          parse<{ tools: ReadonlyArray<{ operation: string }> }>(search.stdout).tools.map(tool => tool.operation),
          ['threads.list'],
        )
        const described = yield* run(['tools', 'describe', 'threads.list'])
        assert.isTrue(described.success, described.output)
        assert.isObject(parse<{ tools: ReadonlyArray<{ inputSchema: unknown }> }>(described.stdout).tools[0]?.inputSchema)
        const created = yield* run(['tool', 'threads.create', 'title=found through tools call'])
        assert.isTrue(created.success, created.output)
        const thread = parse<{ id: string }>(created.stdout).id
        const called = yield* run(['tools', 'call', 'threads.get', '--input', JSON.stringify({ thread })])
        assert.isTrue(called.success, called.output)
        assert.strictEqual(parse<{ title: string }>(called.stdout).title, 'found through tools call')
      }),
    10_000,
  )

  live(
    '`mao mcp add` keeps its status inside the terminal width and stacks the whole target under it',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        // A local server whose command is wider than the terminal: the block stacks the target instead of one tab-joined
        // row that spills across 80 columns with no header and a guess about which field is which.
        const command = '/opt/mao-fixtures/an-mcp-server-binary-that-is-not-installed'
        const flags = ['--transport', 'stdio', '--log-level', 'debug']
        const added = yield* run(['mcp', 'add', 'long', '--', command, ...flags])
        assert.isTrue(added.success, added.output)
        const lines = added.stdout.split('\n').filter(line => line.length > 0)
        assert.isTrue(
          lines.every(line => line.length <= 80),
          `every line fits 80 columns:\n${added.stdout}`,
        )
        // The value is kept whole: the field's first line and its continuations join back to the command that was
        // added, nothing truncated or elided.
        const field = (label: string) => {
          const rows: Array<string> = []
          let inside = false
          for (const line of added.stdout.split('\n')) {
            if (line.startsWith(`  ${label}`)) inside = true
            else if (!(inside && line.startsWith(' '.repeat(10)))) inside = false
            if (inside) rows.push(line.slice(10).trim())
          }
          return rows.join(' ').replace(/\s+/gu, ' ')
        }
        assert.strictEqual(field('target'), [command, ...flags].join(' '))
        assert.notInclude(added.stdout, '\t')
        assert.match(added.stdout, /^long  \S+  \d+ tools$/m)
      }),
    20_000,
  )

  live(
    '`mao mcp list` names the setup step when empty, answers `[]` in JSON, and an add keeps the JSON target verbatim',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const empty = yield* run(['mcp', 'list'])
        assert.isTrue(empty.success, empty.output)
        assert.include(empty.stdout, 'mao mcp add')
        const emptyJson = yield* run(['mcp', 'list', '--json'])
        assert.isTrue(emptyJson.success, emptyJson.output)
        assert.deepStrictEqual(parse<ReadonlyArray<unknown>>(emptyJson.stdout), [])
        const target = 'http://127.0.0.1:9/mcp'
        const added = yield* run(['mcp', 'add', 'offline', '--url', target, '--json'])
        assert.isTrue(added.success, added.output)
        // Machine output is the stored status: the target exactly as given, never the wrapped human block.
        assert.strictEqual(parse<{ target: string }>(added.stdout).target, target)
      }),
    20_000,
  )

  live(
    '`mao mcp add/list/refresh/remove` manage a server; one that cannot connect is listed as failed with a hint',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const run = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })
        const missing = yield* run(['mcp', 'add', 'nothing'])
        assert.strictEqual(missing.failure?.code, 'missing_required')
        // Port 9 (discard) refuses connections on loopback, so the connection fails at once.
        const added = yield* run(['mcp', 'add', 'offline', '--url', 'http://127.0.0.1:9/mcp', '--header', 'authorization=secret:OFFLINE', '--json'])
        assert.isTrue(added.success, added.output)
        const status = parse<{ name: string; state: string; error: string; target: string }>(added.stdout)
        assert.strictEqual(status.state, 'failed')
        assert.include(status.error, 'mcp.servers.refresh')
        assert.strictEqual(status.target, 'http://127.0.0.1:9/mcp')
        const listed = yield* run(['mcp', 'list'])
        assert.match(listed.stdout, /^offline\tfailed\t0 tools\thttp:\/\/127\.0\.0\.1:9\/mcp/m)
        const duplicate = yield* run(['mcp', 'add', 'offline', '--url', 'http://127.0.0.1:9/mcp'])
        assert.include(duplicate.failure?.message ?? '', 'replace')
        const refreshed = yield* run(['mcp', 'refresh', 'offline'])
        assert.isTrue(refreshed.success, refreshed.output)
        const unconfirmed = yield* run(['mcp', 'remove', 'offline'])
        assert.include(unconfirmed.failure?.hint ?? '', '--yes')
        const removed = yield* run(['mcp', 'remove', 'offline', '--yes'])
        assert.include(removed.stdout, 'removed offline')
        assert.include((yield* run(['mcp', 'list'])).stdout, 'no MCP servers')
      }),
    10_000,
  )
})
