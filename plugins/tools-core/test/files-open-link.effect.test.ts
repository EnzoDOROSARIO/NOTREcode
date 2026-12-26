// @vitest-environment happy-dom
import { Component, UiSchema } from '@effect/ui'
import { BrowserHost, Html } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { IslandEvents, IslandInstance, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Schema, Stream } from 'effect'
import { Files } from '../src/ui/files.ts'
import { alice, workspace } from './harness.ts'

/**
 * A link opens exactly the file it names (owner, 2026-12-23): a link to a file of another thread's workspace opened
 * whatever an earlier, closed Files panel had left in the address bar. The panel is mounted as the layout mounts it, on
 * a real kernel over real folders, and reads and writes the page's address bar.
 */

/** The page's connection, on a thread that works in `project`. */
const pageClient = (kernel: KernelShape, project: string) => {
  const caller = { ...alice, scope: { project } }

  return KernelClient.of({
    participant: alice.participant,
    invoke: (operation, input) => kernel.invoke(operation, input).pipe(withInvocation(caller)),
    invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(withInvocation(caller)),
    stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, caller)),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })
}

/** Resolves once `element` holds a node matching `selector`: the panel's Commands answer on their own fibers. */
const appeared = (element: Element, selector: string) =>
  Effect.callback<Element>(resume => {
    const found = element.querySelector(selector)
    if (found !== null) return resume(Effect.succeed(found))
    const observer = new MutationObserver(() => {
      const match = element.querySelector(selector)
      if (match === null) return
      observer.disconnect()
      resume(Effect.succeed(match))
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, characterData: true })
    return Effect.sync(() => observer.disconnect())
  })

const HostMessage = UiSchema.TaggedEnum({ Emitted: {} })

/** One Files panel as the layout draws it: `asked` when a link opened it on this page, else it came back with the layout. */
const panel = (options: {
  readonly client: KernelClient['Service']
  readonly id: string
  readonly params: Readonly<Record<string, string>>
  readonly live: ReadonlyArray<string>
  readonly asked: boolean
}) =>
  Effect.gen(function* () {
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )
    const events: Array<IslandEvents> = []
    const drawn = Files.pipe(
      Component.provide([
        Layer.succeed(IslandParams, IslandParams.of({ threadId: 't1', ...options.params })),
        Layer.succeed(IslandInstance, IslandInstance.of({ id: options.id, live: id => options.live.includes(id), asked: () => options.asked })),
      ]),
    )
    const host = Html.component({ name: 'FilesHost', model: Schema.Null, message: HostMessage }).make({
      init: () => null,
      update: { Emitted: $ => $ },
      view: h =>
        h.div.children(
          drawn(h, {
            key: options.id,
            props: {},
            onEmit: event => {
              events.push(event)
              return HostMessage.Emitted()
            },
          }),
        ),
    })
    yield* BrowserHost.mountEffect(host, {}, element, { head: false }).pipe(Effect.provideService(KernelClient, options.client))

    return { element, events }
  })

const at = (search: string) => Effect.sync(() => globalThis.history.replaceState(null, '', `/${search}`))
const carried = (name: string) => new URLSearchParams(globalThis.location.search).get(`p.tools-core.${name}`)

const hook = 'plugins/hooks/validate-assets.sh'
const ideas = '.tmp/speed/ideas-fleet.md'

/** This thread's workspace, and another thread's one holding a file its `.gitignore` hides. */
const twoWorkspaces = Effect.gen(function* () {
  const here = yield* workspace({ files: { [hook]: 'echo assets\n', 'src/a.ts': 'one\ntwo\nthree\n', '.gitignore': '.tmp/\n', [ideas]: '# Here\n' } })
  const there = yield* workspace({ files: { [ideas]: '# Fleet\n\nidea\n', 'src/b.ts': 'uno\ndos\ntres\n', '.gitignore': '.tmp/\n' } })

  return { client: pageClient(here.kernel, here.root), there: there.root }
})

describe('a link opens the file it names', () => {
  it.live('in another workspace, in an ignored folder, whatever a closed Files panel left in the address bar', () =>
    Effect.gen(function* () {
      const { client, there } = yield* twoWorkspaces
      yield* at(`?p.tools-core.p7.file=${hook}&p.tools-core.p7.line=1`)
      const { element } = yield* panel({ client, id: 'p9', params: { path: `${there}/${ideas}` }, live: ['p9'], asked: true })
      yield* appeared(element, `[data-files-markdown="${there}/${ideas}"]`)
      assert.isNull(element.querySelector(`[data-files-viewer="${hook}"]`))
      assert.strictEqual(carried('p9.file'), `${there}/${ideas}`, 'the address bar names the file shown')
      assert.isNull(carried('p7.file'))
      assert.isNull(carried('p9.line'))
    }).pipe(Effect.scoped),
  )

  it.live('in the thread’s own ignored folder', () =>
    Effect.gen(function* () {
      const { client } = yield* twoWorkspaces
      yield* at('')
      const { element } = yield* panel({ client, id: 'p9', params: { path: ideas }, live: ['p9'], asked: true })
      yield* appeared(element, `[data-files-markdown="${ideas}"]`)
    }).pipe(Effect.scoped),
  )

  it.live('at its line, in another workspace', () =>
    Effect.gen(function* () {
      const { client, there } = yield* twoWorkspaces
      yield* at('')
      const { element } = yield* panel({ client, id: 'p9', params: { path: `${there}/src/b.ts`, line: '2' }, live: ['p9'], asked: true })
      yield* appeared(element, `[data-files-viewer="${there}/src/b.ts"][data-files-selected-line="2"]`)
      assert.strictEqual(carried('p9.line'), '2')
    }).pipe(Effect.scoped),
  )

  it.live('in a panel whose address named another file before the link', () =>
    Effect.gen(function* () {
      const { client } = yield* twoWorkspaces
      yield* at(`?p.tools-core.p9.file=${hook}&p.tools-core.p9.line=1`)
      const { element } = yield* panel({ client, id: 'p9', params: { path: 'src/a.ts', line: '3' }, live: ['p9'], asked: true })
      yield* appeared(element, '[data-files-viewer="src/a.ts"][data-files-selected-line="3"]')
    }).pipe(Effect.scoped),
  )

  it.live('and a missing file says which one, why and what to do, never another file', () =>
    Effect.gen(function* () {
      const { client, there } = yield* twoWorkspaces
      yield* at(`?p.tools-core.p7.file=${hook}`)
      const gone = `${there}/.tmp/speed/gone.md`
      const { element } = yield* panel({ client, id: 'p9', params: { path: gone }, live: ['p9'], asked: true })
      const said = yield* appeared(element, `[data-files-open-error="${gone}"]`)
      assert.include(said.textContent, gone)
      assert.match(said.textContent, /Nothing exists/u)
      assert.deepStrictEqual(
        [...said.querySelectorAll('button')].map(button => button.textContent),
        ['Browse its folder'],
        'one next step: the folder it should be in',
      )
      assert.isNull(element.querySelector(`[data-files-viewer="${hook}"]`))
    }).pipe(Effect.scoped),
  )

  it.live('in two panels side by side, each on its own', () =>
    Effect.gen(function* () {
      const { client, there } = yield* twoWorkspaces
      yield* at('')
      const first = yield* panel({ client, id: 'p3', params: { path: `${there}/${ideas}` }, live: ['p3', 'p5'], asked: true })
      const second = yield* panel({ client, id: 'p5', params: { path: 'src/a.ts' }, live: ['p3', 'p5'], asked: true })
      yield* appeared(first.element, `[data-files-markdown="${there}/${ideas}"]`)
      yield* appeared(second.element, '[data-files-viewer="src/a.ts"]')
      assert.strictEqual(carried('p3.file'), `${there}/${ideas}`)
      assert.strictEqual(carried('p5.file'), 'src/a.ts')
    }).pipe(Effect.scoped),
  )

  it.live('and a reload keeps the file the panel had moved to, telling the layout', () =>
    Effect.gen(function* () {
      const { client } = yield* twoWorkspaces
      yield* at('?p.tools-core.p9.file=src/a.ts&p.tools-core.p9.line=2')
      const { element, events } = yield* panel({ client, id: 'p9', params: { path: hook }, live: ['p9'], asked: false })
      yield* appeared(element, '[data-files-viewer="src/a.ts"][data-files-selected-line="2"]')
      assert.deepInclude(events, IslandEvents.PanelMoved({ params: { path: 'src/a.ts', line: '', revision: '', goto: '' } }))
    }).pipe(Effect.scoped),
  )
})
