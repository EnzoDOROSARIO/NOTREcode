import { assert, describe, it } from '@effect/vitest'
import { TuiModel } from '../src/app/model.ts'
import { Results } from '../src/app/result-content.ts'
import { darkTheme } from '../src/app/theme.ts'
import { view } from '../src/app/view.ts'
import { Canvas } from '../src/render/screen.ts'
import { Text } from '../src/render/text.ts'

/**
 * A tool result that is JSON (`plans/work/dogfood-x26.md`): the inspector draws it pretty-printed so a nested answer
 * reads at a glance, folds anything deeper than two levels into a one-line summary with its size, cuts a long string to
 * its head plus its length, and says how big the payload is. Anything that is not a JSON object or array keeps the
 * rendering it had, byte for byte.
 */

const nested = JSON.stringify({ thread: 't-1', workspace: { path: '/p/w', base: 'main', repos: { one: { name: 'a', url: 'u' } } } })

const bytes = (text: string): number => new TextEncoder().encode(text).length

/** A model showing one result, drawn without a terminal (`result-inspector.test.ts`). */
const showing = (text: string) => {
  const model = TuiModel.initial({ width: 80, height: 24, channel: 'local' })
  return {
    ...model,
    overlay: {
      _tag: 'OpResult' as const,
      screen: 'workspaces',
      at: null,
      operation: 'workspaces.list',
      text,
      isError: false,
      scroll: 0,
      input: {},
      pollMs: 0,
      follow: false,
      patch: false,
    },
  }
}

describe('a JSON tool result', () => {
  it('draws a three-level answer with its third level folded to its key count', () => {
    const rows = Results.json(nested, 80)
    assert.isNotNull(rows, 'a JSON object is a JSON result')
    assert.deepStrictEqual(
      rows.map(row => row.text),
      [
        `json · ${bytes(nested)} B`,
        '{',
        '  "thread": "t-1",',
        '  "workspace": {',
        '    "path": "/p/w",',
        '    "base": "main",',
        '    "repos": {…1 key}',
        '  }',
        '}',
      ],
      'the third level is folded, its key count in the line',
    )
    assert.isTrue(
      rows.every(row => row.kind === 'text'),
      'a JSON result is text, never a diff',
    )
  })

  it('cuts a string the view cannot hold to its head and its length, and keeps one it can', () => {
    const long = Results.json(JSON.stringify({ note: 'x'.repeat(120) }), 40)
    assert.isNotNull(long)
    const rows = long.map(row => row.text)
    assert.isTrue(
      rows.some(row => row.includes(`"${'x'.repeat(24)}…"`)),
      'the head stays quoted',
    )
    assert.isTrue(
      rows.some(row => row.includes('(120 chars)')),
      'and says how much it left out',
    )
    const fits = Results.json(JSON.stringify({ note: 'x'.repeat(56) }), 72)
    assert.isNotNull(fits)
    assert.include(fits.map(row => row.text).join('\n'), `"${'x'.repeat(56)}"`, 'a string the view holds is shown whole')
  })

  it('paints the size line and the folded level into the result box, and a log without either', () => {
    const shown = Canvas.toPlainText(view(showing(nested), darkTheme).screen)
    assert.include(shown, `json · ${bytes(nested)} B`, 'the box leads with the payload size')
    assert.include(shown, '"repos": {…1 key}', 'the third level is one line on screen')
    const log = Canvas.toPlainText(view(showing('step 1: compiling\nstep 2: done'), darkTheme).screen)
    assert.include(log, 'step 2: done', 'a log keeps its lines')
    assert.notInclude(log, 'json · ', 'a log gets no size line')
  })

  it('parses a result once and reuses the rows', () => {
    const first = Results.json(nested, 80)
    assert.strictEqual(Results.json(nested, 80), first, 'the same result is not parsed twice')
  })

  it('leaves a result that is not JSON on the rendering it had', () => {
    const text = 'step 1: compiling\nstep 2: done'
    assert.isNull(Results.json(text, 80), 'a log is not a JSON result')
    assert.isNull(Results.json('42', 80), 'a bare number is not a nested answer')
    const model = showing(text)
    assert.deepStrictEqual(
      Results.layout(model, model.overlay).rows,
      Text.wrap(text, 72).map(row => ({ text: row, kind: 'text' })),
      'a plain result keeps its wrapped rows, unchanged',
    )
  })
})
