import type { ComponentName } from './catalog.ts'

/** The other names a program may write a component by (`rune-betterui` SKILL.md, "Aliases"), each with the one it means. */
export const aliases: ReadonlyMap<string, ComponentName> = new Map<string, ComponentName>([
  ['Surface', 'Card'],
  ['Stack', 'Group'],
  ['Title', 'Text'],
  ['Heading', 'Text'],
  ['Caption', 'Text'],
  ['Callout', 'Notice'],
  ['Alert', 'Notice'],
  ['Chips', 'Tags'],
  ['Facts', 'KeyValue'],
  ['Stat', 'Metric'],
  ['Stats', 'Metrics'],
  ['Meter', 'Progress'],
  ['Donut', 'DonutChart'],
  ['PieChart', 'DonutChart'],
  ['ColumnChart', 'BarChart'],
  ['FollowUps', 'Suggestions'],
  ['TextField', 'Input'],
  ['Switch', 'Toggle'],
  ['RadioGroup', 'Radio'],
  ['Board', 'Kanban'],
])
