import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { Created, drawn, jjIdentity, makeProject, panelsOf, pluginsOffByDefault, stateOf } from './all-kinds-session.ts'
import { openSession, platform, seeAttached, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

/**
 * Every launcher view fits every place it can be docked (owner round 13: Agents in the left sidebar drew its empty card
 * as a dashed column one letter wide). Each kind opens in the left sidebar, the right sidebar, the right sidebar's
 * stacked lower half and the centre, and its body must keep every element inside the pane (a scroller of its own may
 * scroll), never wrap a sentence into a column under 120 px, and keep its header's controls inside the header.
 * `MAOCODE_SCREENSHOTS=1` writes `apps/web/artifacts/chrome-r13/dock/<kind>-<place>.png` for review.
 */

const viewport: Viewport = { name: 'desktop', width: 1280, height: 800 }

const places = [
  { name: 'left', to: (_main: string) => ({ _tag: 'Dock', side: 'left', index: 0 }) },
  { name: 'right', to: (_main: string) => ({ _tag: 'Dock', side: 'right', index: 0 }) },
  { name: 'stacked', to: (_main: string) => ({ _tag: 'DockEdge', side: 'right', edge: 'bottom' }) },
  { name: 'center', to: (main: string) => ({ _tag: 'Center', group: main }) },
] as const

const Group = Schema.Struct({ id: Schema.String, panels: Schema.Array(Schema.Struct({ kind: Schema.String })) })
const Groups = Schema.Struct({ layout: Schema.Struct({ groups: Schema.Array(Group) }) })

/**
 * What does not fit in a body, as sentences: an element past the edge of the box that clips it (a scroller of its own
 * scrolls, an ellipsis truncates on purpose), a sentence wrapped into a column under 120 px, a header control past
 * the header's edge.
 */
const misfits = (page: Page, panel: string) =>
  Effect.promise(() =>
    page.evaluate(id => {
      const body = document.querySelector(`[data-wb-body="${id}"]`)
      if (!(body instanceof HTMLElement)) return ['no body']
      const found: Array<string> = []
      const describe = (element: Element) => {
        const text = (element.textContent ?? '').trim().replace(/\s+/gu, ' ').slice(0, 40)
        const marks = [...element.attributes].filter(attribute => attribute.name.startsWith('data-')).map(attribute => attribute.name)
        return `<${element.localName}${marks.length > 0 ? ` ${marks.slice(0, 2).join(' ')}` : ''}> "${text}"`
      }
      const visible = (element: Element) => {
        const box = element.getBoundingClientRect()
        if (box.width === 0 || box.height === 0) return false
        const style = getComputedStyle(element)
        return style.visibility !== 'hidden' && style.display !== 'contents'
      }
      /** The nearest ancestor inside the body that clips its content, or the body. */
      const clipOf = (element: Element): Element => {
        for (let at = element.parentElement; at !== null && at !== body; at = at.parentElement) {
          const style = getComputedStyle(at)
          if (style.overflowX !== 'visible') return at
        }
        return body
      }
      const reported = new Set<Element>()
      const heading = body.querySelector('h1, h2, h3, [data-panel-header], input, button')
      for (const element of body.querySelectorAll('*')) {
        if (!visible(element) || element.closest('[hidden], [aria-hidden="true"], svg') !== null) continue
        if ([...reported].some(parent => parent.contains(element))) continue
        const clip = clipOf(element)
        const clipStyle = getComputedStyle(clip)
        // A block of its own that scrolls sideways (code, a wide table, a board's columns) may; the page's own scroller
        // may not, since `overflow-y: auto` makes its x axis scroll too and a row past the edge then hides off-screen.
        const scrolls = (clipStyle.overflowX === 'auto' || clipStyle.overflowX === 'scroll') && clip !== body && (heading === null || !clip.contains(heading))
        const truncates = clipStyle.textOverflow === 'ellipsis'
        const box = element.getBoundingClientRect()
        const edge = clip.getBoundingClientRect()
        if (!scrolls && !truncates && (box.right > edge.right + 1 || box.left < edge.left - 1)) {
          reported.add(element)
          found.push(`past its pane's edge by ${Math.round(Math.max(box.right - edge.right, edge.left - box.left))} px: ${describe(element)}`)
          continue
        }
        if (element.matches('input:not([type="checkbox"]):not([type="radio"]), select, textarea') && box.width < 56) {
          reported.add(element)
          found.push(`a ${Math.round(box.width)} px field: ${describe(element)}`)
          continue
        }
        const ownText = [...element.childNodes]
          .filter(node => node.nodeType === Node.TEXT_NODE)
          .map(node => node.textContent ?? '')
          .join('')
          .trim()
        if (ownText.split(/\s+/u).length < 3) continue
        const style = getComputedStyle(element)
        const line = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.4
        if (box.width < 120 && box.height > line * 3.5) {
          reported.add(element)
          found.push(`a ${Math.round(box.width)} px column: ${describe(element)}`)
        }
      }
      for (const header of body.querySelectorAll('[data-panel-header]')) {
        if (!visible(header)) continue
        const edge = header.getBoundingClientRect()
        for (const part of header.querySelectorAll('h1, h2, button, a, [role="group"]')) {
          if (!visible(part)) continue
          const box = part.getBoundingClientRect()
          if (box.right > edge.right + 1 || box.left < edge.left - 1) found.push(`header cuts ${describe(part)}`)
        }
      }
      return found
    }, panel),
  )

describe('web: every panel fits every dock', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'every launcher view fits the left and right sidebars, a stacked half and the centre',
      () =>
        Effect.gen(function* () {
          const off = yield* pluginsOffByDefault
          const project = yield* makeProject
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), {
            browserArgs: webmcpBrowser,
            devArgs: ['--project', project],
            env: { MAOCODE_WEB_ENABLE: [...off, 'federation'].join(','), ...jjIdentity },
          })
          if (globalThis.process?.env.MAOCODE_SCREENSHOTS === '1')
            yield* (yield* FileSystem.FileSystem).makeDirectory(`${paths.artifacts}/chrome-r13/dock`, { recursive: true })
          const page = yield* open(viewport)
          const { call, request } = yield* pairedTools(page, viewport)
          const threadId = Schema.decodeUnknownSync(Created)((yield* request('threads.create', { title: 'Docked', project })).body).id
          yield* request('messages.send', { thread: threadId, parts: [{ _tag: 'Text', text: 'One message, so thread views have a thread.' }] })
          // The stacked half needs a group above it: Usage in the right sidebar stays for the whole run.
          yield* call('page.layout.open', { kind: 'usage', to: { _tag: 'Dock', side: 'right', index: 0 } })
          const failures: Array<string> = []
          const kinds = stateOf(yield* call('page.state')).kinds
          for (const kind of kinds) {
            const params = kind.instanceKey === 'threadId' || kind.params.includes('threadId') ? { threadId } : {}
            for (const place of places) {
              const label = `${kind.id} (${place.name})`
              const state = yield* call('page.state')
              const groups = Schema.decodeUnknownSync(Groups)(state.structuredContent).layout.groups
              const main = groups.find(group => group.panels.some(panel => panel.kind === 'thread')) ?? groups[0]
              const before = new Set(panelsOf(stateOf(state)).map(panel => panel.id))
              const errorsBefore = pageErrors.length
              const opened = yield* call('page.layout.open', { kind: kind.id, params, to: place.to(main?.id ?? '') })
              if (opened.isError) {
                failures.push(`${label}: page.layout.open refused: ${opened.content[0]?.text ?? ''}`)
                continue
              }
              const panel = panelsOf(stateOf(opened)).find(candidate => candidate.kind === kind.id && !before.has(candidate.id))
              // A kind with one instance (a thread) is only shown where it already is: nothing new to place.
              if (panel === undefined) continue
              yield* call('page.layout.activate', { panel: panel.id })
              yield* seeAttached(page, `[data-wb-body="${panel.id}"]`)
              const how = yield* drawn(page, panel.id)
              if (how === 'text') for (const misfit of yield* misfits(page, panel.id)) failures.push(`${label}: ${misfit}`)
              yield* paths.shoot(page, `chrome-r13/dock/${kind.id}-${place.name}.png`)
              const errors = pageErrors.slice(errorsBefore)
              if (errors.length > 0) failures.push(`${label}: page errors: ${errors.join(' | ').slice(0, 300)}`)
              yield* call('page.layout.close', { panel: panel.id })
            }
          }
          assert.isAbove(kinds.length, 30, 'the page registers the shell and plugin kinds')
          assert.deepStrictEqual(failures, [], 'every panel fits every dock')
        }).pipe(Effect.scoped),
      // Justified: one dev process with every plugin on, then ~60 kinds opened in four places, each awaiting its body.
      900_000,
    )
  })
})
