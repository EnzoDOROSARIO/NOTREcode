import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { fill, phone, platform, press, seeText, openSession, notreCli } from '@notrecode/web-testing'
import { openThreadId, showThread } from './fixtures/boxes.ts'

describe('approval columns', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps values beside their labels with and without a Now column',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const project = yield* fs.makeTempDirectoryScoped({ prefix: 'example-' })
          const url = 'http://127.0.0.1:9/sse'
          yield* fs.writeFileString(project + '/.mcp.json', JSON.stringify({ mcpServers: { docs: { type: 'http', url } } }))
          const selection = { subscribe: ['docs://guide'], tools: ['read', 'search'] }
          const server = { name: 'docs', transport: { _tag: 'Http', url } }
          const script = JSON.stringify([
            { match: 'Replace', toolCalls: [{ name: 'mcp_servers_add', params: { server, replace: true } }] },
            { match: 'Import', toolCalls: [{ name: 'sessions_settings_apply', params: { source: 'claude', project, items: ['mcp-server:docs'], confirm: true } }] },
            { match: 'Add', toolCalls: [{ name: 'mcp_servers_add', params: { server: { ...server, ...selection, name: 'guide' } } }] },
            { text: ['Done.'] },
          ])
          const { open, paths, home, invoke } = yield* openSession(script, { env: { NOTRECODE_WEB_ENABLE: 'sessions' } })
          yield* notreCli(home, ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools: ['mcp.servers.add', 'sessions.settings.apply'] }])])
          yield* invoke('mcp.servers.add', { server: { ...server, ...selection, transport: { _tag: 'Http', url: 'http://127.0.0.1:9/mcp' } } })
          const desktop = yield* open({ name: 'desktop', width: 1280, height: 800 })
          const failures: string[] = []
          for (const action of ['Replace', 'Import', 'Add']) {
            if (action !== 'Replace') yield* Effect.promise(() => desktop.locator('#sidebar-new-thread').click())
            const name = action === 'Add' ? 'guide' : 'docs'
            yield* fill(desktop, '#message-draft', action + ' the ' + name + ' server')
            yield* press(desktop, '#message-draft', 'Enter')
            yield* seeText(desktop, '#approval', 'Server ' + name)
            const thread = yield* openThreadId(desktop)
            const small = yield* open(phone)
            yield* showThread(small, thread)
            yield* seeText(small, '#approval', 'Server ' + name)
            for (const [page, size] of [[desktop, 'desktop'], [small, 'phone']] as const) {
              yield* Effect.promise(() => page.addStyleTag({ content: '[data-part="thread-meter"],[data-meter]{visibility:hidden!important}' }))
              yield* paths.shoot(page, 'mcp-servers/columns-' + action.toLowerCase() + '-final-' + size + '.png')
              const layout = yield* Effect.promise(() => page.locator('#approval').evaluate(card => {
                const body = card.querySelector('[data-part="approval-body"]')
                const cut = card.querySelector('[data-part="approval-cut"]')
                const address = card.querySelector('#approval-change [role=cell]:last-child')
                if (!body || !cut || !address) throw new Error('incomplete approval')
                return {
                  address: address.textContent,
                  visible: address.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom - 20 && body.scrollTop === 0,
                  more: body.scrollHeight > body.clientHeight,
                  cue: getComputedStyle(cut, '::before').content,
                  labels: Array.from(card.querySelectorAll('[role=rowheader]'), label => label.textContent),
                  folded: card.querySelectorAll('[data-long-value]').length,
                }
              }))
              assert.include(layout.address ?? '', url)
              const title = action === 'Add' ? 'Add the MCP server guide' : 'Replace the MCP server docs'
              yield* seeText(page, '#approval-title', title)
              yield* seeText(page, '#approval-where', '3 things change')
              assert.isTrue(layout.visible, action + ' ' + size)
              assert.deepStrictEqual(layout.labels, ['Server ' + name, 'Selected tools', 'Resource subscriptions', 'Secrets it receives'])
              assert.strictEqual(layout.folded, 0)
              if (layout.more) assert.include(layout.cue, 'Scroll for more')
              const reached = yield* Effect.promise(() => page.locator('#approval').evaluate(card => {
                const body = card.querySelector('[data-part="approval-body"]')
                const last = card.querySelector('#approval-change [role=row]:last-child')
                const buttons = card.querySelector('#approval-actions')
                if (!body || !last || !buttons) return false
                body.scrollTop = body.scrollHeight
                return last.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1 &&
                  buttons.getBoundingClientRect().bottom <= window.innerHeight
              }))
              assert.isTrue(reached, action + ' ' + size + ' last row and answers')
            }
            const rows = yield* Effect.promise(() =>
              desktop.locator('#approval-change [role=row]').evaluateAll(elements => elements.slice(1).map(row => {
                const [label, ...cells] = Array.from(row.children)
                return { label: label?.textContent, columns: cells.length, aligned: cells.every(cell => cell.getBoundingClientRect().top === label?.getBoundingClientRect().top) }
              })),
            )
            assert.isAtLeast(rows.length, 2)
            for (const row of rows) {
              assert.strictEqual(row.columns, action === 'Add' ? 1 : 2)
              if (!row.aligned) failures.push(action + ' ' + row.label)
            }
            yield* Effect.promise(() => small.close())
          }
          assert.deepStrictEqual(failures, [])
        }).pipe(Effect.scoped),
      // One scratch server and two browsers for three pending approvals.
      160_000,
    )
  })
})
