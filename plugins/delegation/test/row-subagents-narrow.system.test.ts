import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, liveTimeout, openSession, openThreads, platform, press, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

const Runs = Schema.Array(Schema.Struct({ runId: Schema.String }))
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const widths = [180, 196, 212, 228, 244, 260, 276, 292, 308, 324] as const
const longOpus = 'long-opus'
const shortOpus = 'short-opus'
const longHaiku = 'long-haiku'
const lines = [longOpus, shortOpus, longHaiku] as const
const splitter = '[data-wb-dock-splitter="left"]'

interface Box {
  readonly left: number
  readonly right: number
  readonly width: number
}

interface Line {
  readonly id: string
  readonly row: Box
  readonly dotOuter: number
  readonly dot: Box
  readonly named: Box
  readonly name: Box
  readonly icon: Box | null
  readonly model: Box | null
  readonly modelText: Box | null
  readonly modelTextDrawn: boolean
  readonly modelTextScrollWidth: number
  readonly modelTextClientWidth: number
  readonly age: Box
  readonly rowContent: number
  readonly gap: number
}

interface At {
  readonly sidebar: number
  readonly lines: ReadonlyArray<Line>
}

const atWidth = (page: Page): Effect.Effect<At> =>
  Effect.promise(() =>
    page.evaluate(ids => {
      const box = (element: Element | null | undefined) => {
        if (element === null || element === undefined) return null
        const rect = element.getBoundingClientRect()
        return { left: rect.left, right: rect.right, width: rect.width }
      }
      const read = (id: string): Line => {
        const row = document.querySelector(`#threads [data-row-subagent="${id}"]`)
        const parts = row === null ? [] : [...row.children]
        const [dot, named, model, age] = parts
        const name = named?.firstElementChild ?? null
        const icon = model?.firstElementChild ?? null
        const modelText = model?.querySelector('[data-part="model"]') ?? null
        const displayed = modelText !== null && getComputedStyle(modelText).display !== 'none'
        const zero = { left: 0, right: 0, width: 0 }
        const rowStyle = row === null ? null : getComputedStyle(row)
        const dotStyle = dot === undefined ? null : getComputedStyle(dot)
        const number = (value: string | undefined) => {
          const parsed = Number.parseFloat(value ?? '')
          return Number.isFinite(parsed) ? parsed : 0
        }
        const rowBox = row?.getBoundingClientRect()
        const rowContent =
          rowBox === undefined || rowStyle === null
            ? 0
            : rowBox.width - number(rowStyle.paddingLeft) - number(rowStyle.paddingRight) - number(rowStyle.borderLeftWidth) - number(rowStyle.borderRightWidth)
        const dotOuter = dot === undefined ? 0 : dot.getBoundingClientRect().width + number(dotStyle?.marginLeft) + number(dotStyle?.marginRight)
        return {
          id,
          row: box(row) ?? zero,
          dotOuter,
          dot: box(dot) ?? zero,
          named: box(named) ?? zero,
          name: box(name) ?? zero,
          icon: box(icon),
          model: box(model),
          modelText: box(modelText),
          modelTextDrawn: displayed && modelText.getBoundingClientRect().width > 0,
          modelTextScrollWidth: modelText?.scrollWidth ?? 0,
          modelTextClientWidth: modelText?.clientWidth ?? 0,
          age: box(age) ?? zero,
          rowContent,
          gap: number(rowStyle?.columnGap),
        }
      }
      const split = document.querySelector('[data-wb-dock-splitter="left"]')
      return {
        sidebar: Number(split?.getAttribute('aria-valuenow') ?? 0),
        lines: ids.map(read),
      }
    }, lines),
  )

const atOf = (measured: ReadonlyArray<At>, width: number): At => {
  const found = measured.find(at => at.sidebar === width)
  assert.isDefined(found, `the sidebar measured at ${String(width)} px`)

  return found
}

const lineOf = (at: At, id: string): Line => {
  const found = at.lines.find(line => line.id === id)
  assert.isDefined(found, `${id} is drawn at ${String(at.sidebar)} px`)

  return found
}

const overlapFaults = (at: At): ReadonlyArray<string> => {
  const faults: string[] = []
  for (const line of at.lines) {
    if (line.row.width === 0 || line.dot.width === 0 || line.name.width === 0 || line.age.width === 0) {
      faults.push(`${String(at.sidebar)} px ${line.id}: a part of the line is missing`)
      continue
    }
    if (line.icon === null || line.icon.width === 0) {
      faults.push(`${String(at.sidebar)} px ${line.id}: the model icon is not drawn`)
      continue
    }
    const parts: Array<readonly [string, Box]> = [
      ['dot', line.dot],
      ['name', line.name],
      ['icon', line.icon],
      ...(line.modelTextDrawn && line.modelText !== null ? ([['model name', line.modelText]] as const) : []),
      ['age', line.age],
    ]
    for (let index = 1; index < parts.length; index += 1) {
      const [previousName, previous] = parts[index - 1] ?? ['', line.age]
      const [nextName, next] = parts[index] ?? ['', line.age]
      if (previous.right > next.left + 0.01) {
        faults.push(`${String(at.sidebar)} px ${line.id}: ${previousName} ends at ${previous.right.toFixed(1)} past ${nextName} at ${next.left.toFixed(1)}`)
      }
    }
    if (line.age.right > line.row.right + 0.01 || line.age.left < line.row.left - 0.01) {
      faults.push(`${String(at.sidebar)} px ${line.id}: age ends at ${line.age.right.toFixed(1)} outside the line ending at ${line.row.right.toFixed(1)}`)
    }
  }

  return faults
}

const waitForWidth = (page: Page, width: number) =>
  Effect.promise(() =>
    page.waitForFunction(
      (target: { readonly selector: string; readonly width: number }) =>
        Number(document.querySelector(target.selector)?.getAttribute('aria-valuenow')) === target.width,
      { selector: splitter, width },
      { timeout: 10_000 },
    ),
  )

describe('web: a subagent line in a narrow sidebar', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'cuts the model name before the subagent name overlaps at every sidebar width from 180 to 324 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-row-subagents-narrow-' })
          const gate = path.join(gates, 'open')
          const script = JSON.stringify([
            {
              match: 'Sort the harvest',
              toolCalls: [{ name: 'shell_run', params: { command: `while [ ! -e ${gate} ]; do sleep 0.05; done; echo released` } }],
            },
            { match: 'Sort the harvest', text: ['Done.'] },
          ])
          const { open, invoke } = yield* openSession(script, {
            devArgs: ['--project', path.resolve(import.meta.dirname, '..')],
            env: { NOTRECODE_WEB_OWNER: '1' },
          })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run'], model: 'scripted/default' }] })
          yield* invoke('config.set', { key: 'approvals.mode', value: 'full-access' })
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'Sort the harvest')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'while [')
          const threadId = new URL(page.url()).searchParams.get('thread') ?? ''
          const runId = Schema.decodeUnknownSync(Runs)(yield* invoke('runs.list', { threadId, kind: 'agent.turn', limit: 1 }))[0]?.runId ?? ''
          const child = (id: string, name: string, model: string) => [
            { _tag: 'ToolCall', callId: id, tool: 'Agent', input: { description: name, model } },
            { _tag: 'Extension', kind: 'agent.subagent', data: { parent: id, activity: { _tag: 'Started', background: false, name, task: null, model } } },
          ]
          yield* invoke('messages.send', {
            thread: threadId,
            parts: [
              { _tag: 'Extension', kind: 'agent.step', data: { runId, step: 99 } },
              ...child(longOpus, 'Stack the red plums in the cellar', 'claude-opus-5-5'),
              ...child(shortOpus, 'Plums', 'claude-opus-5-5'),
              ...child(longHaiku, 'Count every pear crate before noon', 'haiku'),
            ],
          })
          yield* openThreads(page, desktop)
          yield* seeVisible(page, `[data-row-subagent="${longHaiku}"]`, 30_000)
          for (const id of lines) yield* seeVisible(page, `[data-row-subagent="${id}"]`, 30_000)
          yield* Effect.promise(() => page.evaluate(() => document.fonts.ready.then(() => undefined)))

          const split = page.locator(splitter)
          yield* Effect.promise(() => split.focus())
          for (let step = 0; step < 12; step += 1) yield* Effect.promise(() => page.keyboard.press('Shift+ArrowLeft'))
          const measured: At[] = []
          for (const [index, width] of widths.entries()) {
            yield* waitForWidth(page, width)
            measured.push(yield* atWidth(page))
            if (index < widths.length - 1) yield* Effect.promise(() => page.keyboard.press('ArrowRight'))
          }
          for (const [index, width] of widths.entries()) assert.strictEqual(measured[index]?.sidebar, width, `the sidebar is ${String(width)} px`)

          const faults = measured.flatMap(overlapFaults)
          assert.deepStrictEqual(faults, [], 'dot, name, icon, model name (when drawn) and age never overlap, and the age ends inside its line')

          for (const at of measured) {
            for (const line of at.lines) {
              assert.isAtLeast(line.name.left, line.named.left - 0.01, `${line.id} name starts inside the named span at ${String(at.sidebar)} px`)
              assert.isAtMost(line.name.right, line.named.right + 0.01, `${line.id} name ends inside the named span at ${String(at.sidebar)} px`)
            }
          }

          const narrow = atOf(measured, 180)
          for (const line of narrow.lines) {
            assert.isAtLeast(line.name.width, 30, `${line.id} keeps at least 30 px of name at 180 px`)
            assert.isAtLeast(line.icon?.width ?? 0, 15, `${line.id} draws its model icon at 180 px`)
          }

          const middle = atOf(measured, 244)
          for (const line of middle.lines) {
            assert.isFalse(line.modelTextDrawn, `${line.id} cuts the model name at 244 px`)
          }
          for (const id of [longOpus, longHaiku]) {
            assert.isAtLeast(lineOf(middle, id).name.width, 72, `${id} keeps at least 72 px of name at 244 px`)
          }

          const wide = lineOf(atOf(measured, 324), longOpus)
          assert.isTrue(wide.modelTextDrawn, 'the model name is drawn at 324 px')
          assert.isAtMost(wide.modelTextScrollWidth, wide.modelTextClientWidth, 'the long line draws its model name in full at 324 px')
          const rest = wide.rowContent - wide.dotOuter - (wide.model?.width ?? 0) - wide.age.width - 3 * wide.gap
          assert.isAtMost(
            Math.abs(wide.name.width - rest),
            1,
            `the long line fills the rest of the line at 324 px: name ${wide.name.width.toFixed(1)} px, rest ${rest.toFixed(1)} px`,
          )
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
