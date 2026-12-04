import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { ServerStatus } from '../src/contracts.ts'
import { Effect } from 'effect'
import { LoadServers, McpServersMessage, McpServersNoDeps, ReconnectServer, RefreshServers, AskRemoveServer, RemoveServer } from '../src/ui/servers.ts'
import Island, { McpServers } from '../src/ui/servers.ts'
import { mcpServersSettingsSection } from '../src/ui-metadata.ts'

/**
 * MCP servers (`plans/ui-parity.md` §4.7, `plans/work/ui-parity.md` W4): `mcp.servers.list` names every configured
 * server with its transport, its state, the operations its tools registered and the last connection error;
 * `mcp.servers.refresh` reconnects the failed ones and lists their tools again, one server or all of them. Read-first:
 * adding and removing stay on the CLI, so the section never writes a configuration a person did not type. Fixed data
 * here, a real server pool in `islands.system.test.ts`.
 */

const server = (name: string, over: Partial<ServerStatus> = {}): ServerStatus => ({
  name,
  transport: 'stdio',
  target: 'npx -y @modelcontextprotocol/server-filesystem /work',
  state: 'connected',
  error: null,
  operations: ['mcp.fs.read_file', 'mcp.fs.write_file'],
  serverInfo: { name: 'filesystem', version: '1.2.0' },
  ...over,
})

const button = (name: string) => HtmlLocator.role('button', { name })
const inRow = (name: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-mcp-server', name), locator)
const loaded = (servers: ReadonlyArray<ServerStatus>) => McpServersMessage.Loaded({ servers: [...servers] })

describe('MCP servers on Effect UI', () => {
  it.effect('scene: with no server it names the command that adds one, and no configuration editor is drawn', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(McpServersNoDeps, {})
      s.resolve(LoadServers, loaded([]))
        .expect(Locator.text('No MCP server configured yet: add one from a terminal with mao mcp add.'))
        .toExist()
        .expect(Locator.attr('data-mcp-config-editor', ''))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims there is nothing', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(McpServersNoDeps, {})
      s.resolve(LoadServers, McpServersMessage.Failed({ message: 'McpStorageFailure: the servers table could not be read — check the SQLite file' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('McpStorageFailure: the servers table could not be read — check the SQLite file')
        .expect(Locator.text('No MCP server configured yet: add one from a terminal with mao mcp add.'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a server names its transport, its state, its tools and its last error, and Reconnect reconnects that one', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(McpServersNoDeps, {})
      s.resolve(
        LoadServers,
        loaded([
          server('fs'),
          server('github', {
            transport: 'http',
            target: 'https://example.test/mcp',
            state: 'failed',
            error: 'connect ECONNREFUSED',
            operations: [],
            serverInfo: null,
          }),
        ]),
      )
        .expect(inRow('fs', Locator.text('stdio · connected')))
        .toExist()
        .expect(inRow('fs', Locator.text('2 tool(s)')))
        .toExist()
        .expect(inRow('github', Locator.text('http · failed')))
        .toExist()
        .expect(inRow('github', Locator.text('connect ECONNREFUSED')))
        .toExist()
        .click(inRow('github', button('Reconnect')))
        .expectExact(ReconnectServer.make({ name: 'github' }))
        .resolve(
          ReconnectServer,
          McpServersMessage.Refreshed({
            servers: [server('fs'), server('github', { transport: 'http', target: 'https://example.test/mcp', operations: ['mcp.github.issue'] })],
          }),
        )
        .expect(inRow('github', Locator.text('http · connected')))
        .toExist()
        .expect(Locator.text('Reconnected: 2 of 2 connected.'))
        .toExist()
    }),
  )

  it.effect('scene: Remove asks the page dialog, runs nothing on a no, and a yes removes the server from the list', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(McpServersNoDeps, {})
      s.resolve(LoadServers, loaded([server('fs'), server('git')]))
        .click(inRow('fs', button('Remove')))
        .expectExact(AskRemoveServer.make({ name: 'fs' }))
        .resolve(AskRemoveServer, McpServersMessage.CancelledRemove())
        .expectNone()
        .expect(inRow('fs', button('Remove')))
        .toExist()
        .click(inRow('fs', button('Remove')))
        .resolve(AskRemoveServer, McpServersMessage.ConfirmedRemove({ name: 'fs' }))
        .expectExact(RemoveServer.make({ name: 'fs' }))
        .resolve(RemoveServer, McpServersMessage.Removed({ name: 'fs' }))
        .expect(Locator.attr('data-mcp-server', 'fs'))
        .toBeAbsent()
        .expect(Locator.attr('data-mcp-server', 'git'))
        .toExist()
        .expect(Locator.attr('id', 'mcp-servers-notice'))
        .toHaveText('Removed fs.')
    }),
  )

  it.effect('scene: a removal that fails says why as an alert and puts the row back', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(McpServersNoDeps, {})
      s.resolve(LoadServers, loaded([server('fs'), server('git')]))
        .click(inRow('fs', button('Remove')))
        .resolve(AskRemoveServer, McpServersMessage.ConfirmedRemove({ name: 'fs' }))
        .resolve(RemoveServer, McpServersMessage.Failed({ message: 'boom' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('boom')
        .expect(inRow('fs', button('Remove')))
        .toExist()
        .expect(inRow('git', button('Remove')))
        .toExist()
    }),
  )

  it.effect('story: Refresh all reconnects every server and reports what came back', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(McpServersNoDeps, {})
      s.resolve(LoadServers, loaded([server('fs', { state: 'failed', error: 'timeout talking to the server', operations: [] })]))
      s.send(McpServersMessage.ClickedRefresh()).expectExact(RefreshServers.make({}))
      s.resolve(RefreshServers, McpServersMessage.Refreshed({ servers: [server('fs', { state: 'disconnected' })] }))
      assert.strictEqual(s.model.servers.length, 1)
      assert.strictEqual(s.model.servers[0]?.state, 'disconnected')
      assert.strictEqual(s.model.notice, 'Reconnected: 0 of 1 connected.')
      assert.isFalse(s.model.busy)
    }),
  )
})

describe('Settings › MCP servers is the mcp plugin’s own Settings section', () => {
  it('is listed by the plugin and drawn by its island', () => {
    assert.deepInclude(mcpServersSettingsSection, { plugin: 'mcp', id: 'mcp-servers', group: 'harness' })
    assert.deepStrictEqual(mcpServersSettingsSection.source, { _tag: 'Island', module: '@maocode/mcp/ui/servers' })
    assert.strictEqual(Island.component, McpServers)
  })

  // Writing-plugins rule 7: the Settings dialog and a Settings tab are two instances; each keeps its own read.
  it.effect('two instances keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(McpServersNoDeps, {})
      const second = yield* HtmlScene.make(McpServersNoDeps, {})
      first.resolve(LoadServers, McpServersMessage.Failed({ message: 'boom' }))
      second.resolve(LoadServers, McpServersMessage.Loaded({ servers: [] }))
      first.expect(HtmlLocator.role('alert')).toExist().expect(Locator.attr('data-mcp-empty', '')).toBeAbsent()
      second.expect(Locator.attr('data-mcp-empty', '')).toExist().expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
