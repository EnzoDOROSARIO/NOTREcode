import { assert, describe, it } from '@effect/vitest'
import { bestOfPanel } from '@maocode/best-of/ui-metadata'
import { subagentsPanel } from '@maocode/delegation/ui-metadata'
import { UiContribution } from '@maocode/runtime-contracts/ui'
import { dropsPanel } from '@maocode/drop/ui-metadata'
import { pushSettingsSection } from '@maocode/inbox/ui-metadata'
import { leftoversSettingsSection } from '@maocode/leftovers/ui-metadata'
import { poolsPanel } from '@maocode/pools/ui-metadata'
import { promptsPanel } from '@maocode/prompt-stash/ui-metadata'
import { pullRequestPanel } from '@maocode/workspace-jj/ui-metadata'
import { Schema } from 'effect'

/**
 * `satisfies UiContribution` where both packages are visible, for the two entries that cannot say it at home:
 * `plugins/inbox` and `plugins/leftovers` are inside the layout package's own cycle (docklayout → mcp → tools-core →
 * inbox → … → leftovers → docklayout), so neither can depend on `@maocode/docklayout`. A field the contract gains or
 * renames fails this assignment, in the same typecheck that fails the six entries' own `satisfies`.
 */
const againstContract = <Entry extends UiContribution>(entry: Entry): Entry => entry

/**
 * Every hand-written `ui-metadata` entry is data the layout decodes with its own Schema when the page registers it, and
 * the palette, the TUI and an agent read it without loading the view. An entry the contract does not accept is a panel
 * the person cannot open, and the failure surfaces as a panel that silently draws nothing.
 *
 * Each of these modules types its entry with the contract's own encoded type (`satisfies UiContribution`), so a field
 * the contract gains or renames is a type error in every one of them. This test is the runtime half of that guard: the
 * eight entries the packages ship decode to themselves, so the two halves cannot drift apart.
 */

/** The eight hand-written entries, by the plugin whose folder they point the shell at. */
const entries = [
  ['best-of', bestOfPanel],
  ['delegation', subagentsPanel],
  ['drop', dropsPanel],
  ['inbox', againstContract(pushSettingsSection)],
  ['leftovers', againstContract(leftoversSettingsSection)],
  ['pools', poolsPanel],
  ['prompt-stash', promptsPanel],
  ['workspace-jj', pullRequestPanel],
] as const

describe('ui-metadata entries', () => {
  it('are every ui-metadata entry the hand-written plugins ship, decoded by the contract', () => {
    for (const [plugin, entry] of entries) {
      const decoded = Schema.decodeUnknownSync(UiContribution)(JSON.parse(JSON.stringify(entry)))
      assert.deepStrictEqual(decoded, entry, `${plugin}: ${entry.id} is not what the contract encodes`)
    }
  })

  it('name the panel kind or slot item the shell looks them up by', () => {
    for (const [plugin, entry] of entries) {
      assert.include(['PanelKind', 'SlotItem'], entry._tag, plugin)
      assert.isAbove(entry.id.length, 0, plugin)
      assert.isAbove(entry.title.length, 0, plugin)
      assert.strictEqual(entry.plugin.length > 0, true, plugin)
      assert.strictEqual(entry.source._tag, 'Island', `${plugin} loads its view as an island`)
    }
  })
})
