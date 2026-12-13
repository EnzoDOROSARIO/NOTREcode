// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { notrecodePreset } from '@notrecode/design/preset'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { createStylesheet } from 'yumcss/css/create-stylesheet'
import { createCssExtractionService } from 'yumcss/vite/css-extract'
import { shellStyles } from '../src/web/shell/chrome.ts'

/**
 * The composer's model chip on a phone (QA 2026-12-12 #6): with the account's name before the model, the 148 px chip
 * read `Claude… hai…`, which named neither. A narrow chip drops the account word and keeps the model whole; the tip and
 * the picker still name the account. The rules are the ones the extractor emits for `chrome.ts`, the sheet the page ships.
 */

const sheet = await Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.resolve(import.meta.dirname, '../src/web/shell/chrome.ts')
  const source = yield* fs.readFileString(file)

  const extractor = createCssExtractionService({ preset: notrecodePreset, matchers: ['@notrecode/design/css'] })
  return createStylesheet(notrecodePreset, { tokenVariableNames: 'authored' }).generate(extractor.extractStyles(source, file, new Set(['css'])))
}).pipe(Effect.provide(NodeServices.layer), Effect.runPromise)

/** A class name as CSS writes it: a name that starts with a digit is escaped (`3obni5` → `\33 obni5`). */
const selectorOf = (className: string): string => `.${className.replace(/^\d/u, digit => `\\${digit.codePointAt(0)?.toString(16)} `)}`

/** The conditions (`@media`, `@container`) under which one of `classNames` sets `declaration`. */
const conditionsSetting = (classNames: ReadonlyArray<string>, declaration: string) => {
  const found: Array<string> = []
  const open: Array<string> = []
  let header = ''
  let body = ''
  for (const character of sheet) {
    if (character === '{') {
      open.push(header.trim())
      header = ''
      body = ''
    } else if (character === '}') {
      const selector = open.pop() ?? ''
      if (classNames.some(name => selector === selectorOf(name)) && body.includes(declaration)) found.push(...open.filter(frame => frame.startsWith('@')))
      header = ''
      body = ''
    } else if (open.length > 0 && open.at(-1)?.startsWith('.') === true) body += character
    else header += character
  }
  return found
}

describe('the composer model chip on a narrow pane', () => {
  it('hides the account name under the phone and narrow-pane conditions', () => {
    const hidden = conditionsSetting(shellStyles.chipAccount.split(' '), 'display:none')
    assert.isTrue(
      hidden.some(condition => condition.startsWith('@media (max-width: 767px)')),
      'a phone drops the account word',
    )
    assert.isTrue(
      hidden.some(condition => condition.startsWith('@container')),
      'a narrow pane drops the account word too',
    )
  })
})
