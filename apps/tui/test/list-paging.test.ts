import { assert, describe, it } from '@effect/vitest'
import { emptyField, type Model, type Msg, TuiModel } from '../src/app/model.ts'
import type { ScreenRow } from '../src/app/screens/spec.ts'
import { darkTheme } from '../src/app/theme.ts'
import { Update } from '../src/app/update.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'
import pluginsSpec from '@notrecode/plugin-manager/tui/plugins'

/** The Plugins screen is plugin-manager's: registered as its first `/plugins` would load it. */
ScreenRegistry.remember(pluginsSpec)

/**
 * Paging in a screen list: PgUp/PgDn move a page, Home/End the ends, and a letter pressed
 * while the list has focus jumps to the next row starting with it — never one a screen's own action claims. The frames
 * come from the real reducer and the real view at 80x24 over a 40-row list, so the window is narrower than the list and
 * a page means something: at this size the box shows 18 of the 40 rows.
 *
 * The three `it.fails` below are the dogfood order's main finding. The list keys are handled in
 * `apps/tui/src/app/update.ts` — the `Screen` branch of `updateOverlay` (only `up`, `down` and `tab` move) and
 * `globalKey`'s `pageup`/`pagedown`, which scroll the transcript first — so no change inside `apps/tui/src/app/lists.ts`
 * reaches them, and the order's `Own:` list stops at that file. Each `it.fails` becomes a plain `it` the day the keys
 * land, and its message is the frame it expected.
 */

const page = 18

const label = (index: number) => `${index % 2 === 0 ? 'row' : 'alt'} ${String(index + 1).padStart(2, '0')}`

/** The rows `plugins.list` would answer with: 40 of them, labelled so a letter press has a next row starting with it. */
const rows: ReadonlyArray<ScreenRow> = Array.from({ length: 40 }, (_, index) => {
  const key = `plugin-${String(index + 1).padStart(2, '0')}`
  return { key, label: label(index), detail: `builtin · ${key}`, section: 'enabled', data: { id: key } }
})

const screen = (change: Partial<Extract<Model['overlay'], { _tag: 'Screen' }>> = {}): Model['overlay'] => ({
  _tag: 'Screen',
  id: 'plugins',
  index: 0,
  rowKey: rows[0]?.key ?? null,
  section: 0,
  rows,
  confirming: null,
  error: '',
  loading: false,
  query: emptyField,
  filtering: false,
  ...change,
})

const press = (id: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id, text: '' } } })
const type = (text: string): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } })

const start = (change: Partial<Extract<Model['overlay'], { _tag: 'Screen' }>> = {}): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  connection: 'ready',
  overlay: screen(change),
})

/** The frame the view draws for a model, one line per terminal row. */
const frame = (model: Model): ReadonlyArray<string> => Canvas.toPlainText(view(model, darkTheme).screen).split('\n')

/** The list lines the screen drew, top to bottom: a row's label, whether or not the cursor is on it. */
const drawn = (model: Model): ReadonlyArray<string> => frame(model).flatMap(line => line.match(/[› ] ((?:row|alt) \d\d)/u)?.[1] ?? [])

/** The label the cursor is on, read off the frame rather than the model, so the drawn window is what is asserted. */
const cursor = (model: Model): string | undefined =>
  frame(model)
    .find(line => line.includes('› '))
    ?.match(/› ((?:row|alt) \d\d)/u)?.[1]

const indexOf = (model: Model): number => (model.overlay._tag === 'Screen' ? model.overlay.index : -1)

const at = (index: number): Model => start({ index, rowKey: rows[index]?.key ?? null })

describe('a screen list at 80x24 over 40 rows', () => {
  it(`draws ${page} of the 40 rows, the cursor on the first`, () => {
    const model = start()
    assert.strictEqual(drawn(model).length, page, 'the box holds 18 list lines at this size')
    assert.strictEqual(drawn(model)[0], 'row 01', 'the window starts at the first row')
    assert.strictEqual(drawn(model).at(-1), 'alt 18', 'and stops 18 rows in')
    assert.strictEqual(cursor(model), 'row 01', 'the cursor starts on the first row')
  })

  // Red on unchanged code: from the first row of 40, a page down lands on the first row of the next page with the window
  // moved with it. Today `pagedown` is not one of the moves the `Screen` branch reads.
  it.fails(`pgdn moves a page, pgup back`, () => {
    const down = Update.apply(start(), press('pagedown')).model
    assert.strictEqual(indexOf(down), page, `a page down from row 1 is row ${page + 1}`)
    assert.strictEqual(cursor(down), 'row 19', 'the drawn cursor is the first row of the next page')
    assert.strictEqual(drawn(down)[0], 'alt 02', 'the window scrolled with the cursor')

    const up = Update.apply(at(page), press('pageup')).model
    assert.strictEqual(indexOf(up), 0, 'a page up from row 19 is row 1')
  })

  it.fails('home and end move to the ends', () => {
    const end = Update.apply(at(7), press('end')).model
    assert.strictEqual(indexOf(end), 39, 'end is the 40th row')
    assert.strictEqual(cursor(end), 'row 40', 'the cursor is drawn on the last row')

    const home = Update.apply(end, press('home')).model
    assert.strictEqual(indexOf(home), 0, 'home is the first row')
  })

  it.fails('a letter jumps to the next row starting with it', () => {
    // `a` is no action of the plugins screen, so it belongs to the list.
    const first = Update.apply(start(), type('a')).model
    assert.strictEqual(indexOf(first), 1, 'the next row starting with a')
    const second = Update.apply(first, type('a')).model
    assert.strictEqual(indexOf(second), 3, 'and the next one after that')
    const forward = Update.apply(at(6), type('a')).model
    assert.strictEqual(indexOf(forward), 7, 'a from row 7 is row 8, not the row it is already on')
  })

  it('keeps the keys a screen answers itself', () => {
    // The trap the jump must not fall into: `i` runs the plugins screen's Info on the row under the cursor, so a jump
    // that stole it would leave the list one row further instead of one result deeper.
    const pressed = Update.apply(start(), type('i'))
    assert.strictEqual(indexOf(pressed.model), 0, 'the cursor stays where it was')
    const ran = pressed.commands.find(command => command._tag === 'ScreenAction')
    assert.isDefined(ran, 'the screen runs the action its key names')
    assert.strictEqual(ran?._tag === 'ScreenAction' ? ran.operation : '', 'plugins.info', 'Info on the row under the cursor')
  })
})
