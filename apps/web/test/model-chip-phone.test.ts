// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { notrecodePreset } from '@notrecode/design/preset'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { createStylesheet } from 'yumcss/css/create-stylesheet'
import { createCssExtractionService } from 'yumcss/vite/css-extract'

/**
 * The composer's model chip on a phone (QA 2026-12-12 #6): with the account's name before the model, the 148 px chip
 * read `Claude… hai…`, which named neither. A narrow chip drops the account word and keeps the model whole; the tip and
 * the picker still name the account. The chip is the models plugin's seat (`plugins/models/src/ui/picker.ts`): the rules
 * are the ones the extractor emits for the account word's style there, the sheet the page ships.
 */

const accountRules = await Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.resolve(import.meta.dirname, '../../../plugins/models/src/ui/picker.ts')
  const source = yield* fs.readFileString(file)
  const extractor = createCssExtractionService({ preset: notrecodePreset, matchers: ['@notrecode/design/css'] })
  // The account word's style: the one that lets the model's name keep the room (`flex: 0 10 auto`).
  const account = extractor.extractStyles(source, file, new Set(['css'])).filter(style => style['flex'] === '0 10 auto')

  return createStylesheet(notrecodePreset, { tokenVariableNames: 'authored' }).generate(account)
}).pipe(Effect.provide(NodeServices.layer), Effect.runPromise)

/** The conditions (`@media`, `@container`) under which a rule of the sheet sets `declaration`. */
const conditionsSetting = (sheet: string, declaration: string) => {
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
      if (selector.startsWith('.') && body.includes(declaration)) found.push(...open.filter(frame => frame.startsWith('@')))
      header = ''
      body = ''
    } else if (open.length > 0 && open.at(-1)?.startsWith('.') === true) body += character
    else header += character
  }
  return found
}

describe('the composer model chip on a narrow pane', () => {
  it('hides the account name under the phone and narrow-pane conditions', () => {
    const hidden = conditionsSetting(accountRules, 'display:none')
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
