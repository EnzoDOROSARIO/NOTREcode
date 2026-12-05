import type { UiContribution } from '@maocode/runtime-contracts/ui'

/**
 * The chip sits in the composer's control row before the model picker (`thread.composer.end`), where Raycast's and
 * Cursor's composers keep their quiet facts: the price of what Send is about to start, next to what it will run on. A
 * phone's row is already full, so there it moves to the meter line under the card (`thread.composer.meter`), beside
 * what the thread cost so far — DSH's meter.
 */
export const priceTagEntries: ReadonlyArray<UiContribution> = [
  {
    _tag: 'SlotItem',
    plugin: 'price-tag',
    slot: 'thread.composer.end',
    id: 'price-tag.chip',
    title: 'Price of the next turn',
    before: ['core:model'],
    source: { _tag: 'Island', module: '@maocode/price-tag/ui/chip' },
  },
  {
    _tag: 'SlotItem',
    plugin: 'price-tag',
    slot: 'thread.composer.meter',
    id: 'price-tag.meter',
    title: 'Price of the next turn',
    source: { _tag: 'Island', module: '@maocode/price-tag/ui/meter' },
  },
]
