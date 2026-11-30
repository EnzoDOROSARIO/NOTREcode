// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { InstructionDocument, InstructionEntry } from '@maocode/instructions/contracts'
import { Effect } from 'effect'
import { InstructionsMessage, InstructionsNoDeps, LoadInfo } from '../src/web/views/islands/instructions-component.ts'

/**
 * Instructions (`plans/ui-parity.md` §4.11): each row says why the document was considered and what it covers, a file
 * the trust gate refused shows its refusal and the one command that trusts it instead of its content
 * (`instructions.list`), and Enter reads a document it did let in.
 */

const doc = (path: string, over: Partial<InstructionDocument> = {}): InstructionDocument => ({
  path,
  scope: 'project',
  content: '# Rules\n\nUse pnpm.\n',
  reason: { _tag: 'Ancestor', directory: '/work/maocode', cwd: '/work/maocode' },
  hash: 'abc123',
  ...over,
})

/** One file `instructions.list` considered: loaded, filtered out by `applyTo`, or skipped with what to do next. */
const entry = (path: string, over: Partial<InstructionEntry> = {}): InstructionEntry => ({
  path,
  scope: 'project',
  reason: { _tag: 'Ancestor', directory: '/work/maocode', cwd: '/work/maocode' },
  status: { _tag: 'Loaded' },
  bytes: 19,
  hash: 'abc123',
  ...over,
})

/** The refusal `instructions.list` reports for an `@path` the trust gate blocks, in the operation's own words. */
const refusedImport: InstructionEntry = {
  path: '/home/me/notes/RULES.md',
  scope: 'project',
  reason: { _tag: 'Imported', by: '/work/maocode/AGENTS.md', depth: 1 },
  status: {
    _tag: 'Skipped',
    problem: 'imports a file outside the workspace and the global roots',
    recovery: "move the file into the workspace, or set the plugin option externalImports: 'allow'",
  },
}

/** The one command that trusts the refused import: the plugin option the recovery names, set as JSON for `plugins.configure`. */
const trustCommand = `mao plugins configure instructions '{"externalImports":"allow"}'`

const inRow = (index: number, locator: Locator.Locator) => Locator.inside(Locator.attr('data-instruction', String(index)), locator)
const loaded = (documents: ReadonlyArray<InstructionDocument>, entries?: ReadonlyArray<InstructionEntry>) =>
  InstructionsMessage.Loaded({
    project: '/work/maocode',
    workspaceRoot: '/work/maocode',
    documents: [...documents],
    ...(entries === undefined ? {} : { entries: [...entries] }),
  })
const readButton = (name: string) => HtmlLocator.role('button', { name })
const button = (name: string) => HtmlLocator.role('button', { name })

describe('Instructions: why each file applies, and what was refused', () => {
  it.effect('scene: an import the trust gate refused shows the refusal and the command that trusts it, never its content', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InstructionsNoDeps, {})
      s.resolve(LoadInfo, loaded([doc('/work/maocode/AGENTS.md')], [entry('/work/maocode/AGENTS.md'), refusedImport]))
        .expect(inRow(2, Locator.text('/home/me/notes/RULES.md')))
        .toExist()
        .expect(inRow(2, Locator.text('imported by /work/maocode/AGENTS.md (depth 1)')))
        .toExist()
        .expect(inRow(2, Locator.text('imports a file outside the workspace and the global roots')))
        .toExist()
        .expect(inRow(2, Locator.text(trustCommand)))
        .toExist()
        .expect(Locator.attr('data-instruction-content'))
        .toBeAbsent()
        .expect(inRow(2, Locator.attr('data-instruction-refusal')))
        .toExist()
        .expect(inRow(2, Locator.attr('data-action', 'read')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a skip the plugin cannot name a command for keeps its recovery, and offers no way in', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InstructionsNoDeps, {})
      s.resolve(
        LoadInfo,
        loaded(
          [doc('/work/maocode/AGENTS.md')],
          [
            entry('/work/maocode/AGENTS.md'),
            entry('/work/maocode/docs/DEEP.md', {
              reason: { _tag: 'Imported', by: '/work/maocode/AGENTS.md', depth: 5 },
              status: {
                _tag: 'Skipped',
                problem: 'import depth limit (4) reached',
                recovery: 'import the file from a shallower document, or raise the plugin option maxImportDepth',
              },
            }),
          ],
        ),
      )
        .expect(inRow(2, Locator.text('import depth limit (4) reached')))
        .toExist()
        .expect(inRow(2, Locator.text('import the file from a shallower document, or raise the plugin option maxImportDepth')))
        .toExist()
        .expect(inRow(2, Locator.attr('data-instruction-command')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a loaded row is a way in — Enter reads the document, and Back returns to the list', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InstructionsNoDeps, {})
      s.resolve(
        LoadInfo,
        loaded([doc('/work/maocode/AGENTS.md', { content: '# Rules\n\nUse pnpm, not npm.\n' })], [entry('/work/maocode/AGENTS.md', { bytes: 27 })]),
      )
        .expect(Locator.attr('data-instruction-reader'))
        .toBeAbsent()
        .keydown(readButton('/work/maocode/AGENTS.md'), 'Enter')
        .expect(Locator.attr('data-instruction-reader', '/work/maocode/AGENTS.md'))
        .toExist()
        .expect(Locator.text('Use pnpm, not npm.'))
        .toExist()
        .expect(Locator.attr('data-instruction-list'))
        .toBeAbsent()
        .click(button('Back to the files'))
        .expect(Locator.attr('data-instruction-reader'))
        .toBeAbsent()
        .expect(Locator.attr('data-instruction', '1'))
        .toExist()
    }),
  )

  it.effect('scene: each row names its scope and reason, and a directory row names the touched file that pulled it in', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InstructionsNoDeps, {})
      s.resolve(
        LoadInfo,
        loaded(
          [doc('/work/maocode/pkg/docs/RULES.md', { scope: 'directory' })],
          [
            entry('/work/maocode/pkg/docs/RULES.md', {
              scope: 'directory',
              reason: { _tag: 'Nested', directory: '/work/maocode/pkg/docs', touched: '/work/maocode/pkg/docs/guide.md' },
            }),
          ],
        ),
      )
        .expect(inRow(1, Locator.text('directory')))
        .toExist()
        .expect(inRow(1, Locator.text('in /work/maocode/pkg/docs, for /work/maocode/pkg/docs/guide.md')))
        .toExist()
        .expect(inRow(1, Locator.text('19 B')))
        .toExist()
    }),
  )

  it.effect('story: reading a document keeps the list it came from, and a reload lets go of it', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(InstructionsNoDeps, {})
      s.resolve(LoadInfo, loaded([doc('/work/maocode/AGENTS.md')], [entry('/work/maocode/AGENTS.md')]))
      s.send(InstructionsMessage.Opened({ path: '/work/maocode/AGENTS.md' }))
      assert.strictEqual(s.model.reading, '/work/maocode/AGENTS.md')
      s.send(InstructionsMessage.ClickedReload()).expectExact(LoadInfo)
      s.resolve(LoadInfo, loaded([doc('/work/maocode/AGENTS.md')], [entry('/work/maocode/AGENTS.md')]))
      assert.strictEqual(s.model.reading, '')
    }),
  )
})
