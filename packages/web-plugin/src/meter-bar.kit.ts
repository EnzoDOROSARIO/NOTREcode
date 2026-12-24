import { type KitEntry, kitLayout } from './kit.ts'
import { meterBar } from './meter-bar.ts'

export const meterBarKit: KitEntry = {
  id: 'meter-bar',
  title: 'Meter bar',
  group: 'Display',
  source: "import { meterBar } from '@notrecode/web-plugin/meter-bar'",
  covers: ['@notrecode/web-plugin/meter-bar', '@effect/ui-kit#Meter', '@effect/ui-kit#Progress'],
  description: 'A quantity against its limit as a thin bar: spend against a budget, a quota window, disk used, sub-items done.',
  keywords: ['meter', 'progress', 'bar', 'quota', 'usage'],
  props: [
    { name: 'value', type: 'number', description: 'Clamped to 0..max.' },
    { name: 'max', type: 'number', description: 'Default 100.' },
    { name: 'role', type: "'meter' | 'progressbar'", description: 'progressbar for work toward done.' },
    { name: 'label', type: 'string', description: 'The accessible name.' },
    {
      name: 'tone',
      type: "'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'auto' | 'health'",
      description: 'auto reads value/max against the thresholds; health does too and starts green.',
    },
    { name: 'thresholds', type: '{ warning: number; danger: number }', description: 'Shares of max for auto and health; default 0.8 and 1.' },
    { name: 'size', type: "'sm' | 'md' | 'lg'", description: '4, 6 or 8 px track.' },
  ],
  usage: "meterBar(h, { value: 42, label: 'Disk used', tone: 'auto' })",
  examples: [
    {
      id: 'tones',
      label: 'Tones',
      states: ['default', 'variant'],
      code: "meterBar(h, { value: 60, label: 'Spent', tone: 'accent' })",
      render: h =>
        h.div
          .class(kitLayout.column)
          .children(
            meterBar(h, { value: 40, label: 'Neutral' }),
            meterBar(h, { value: 60, label: 'Accent', tone: 'accent' }),
            meterBar(h, { value: 85, label: 'Warning', tone: 'warning' }),
            meterBar(h, { value: 100, label: 'Danger', tone: 'danger' }),
          ),
    },
    {
      id: 'auto',
      label: 'Auto: warning from 80%, danger at 100%',
      states: ['variant'],
      code: "meterBar(h, { value: spent, max: limit, label: 'Budget spent', tone: 'auto', size: 'md' })",
      render: h =>
        h.div
          .class(kitLayout.column)
          .children(
            meterBar(h, { value: 79, label: '79%', tone: 'auto', size: 'md' }),
            meterBar(h, { value: 80, label: '80%', tone: 'auto', size: 'md' }),
            meterBar(h, { value: 130, label: '130%', tone: 'auto', size: 'md' }),
          ),
    },
    {
      id: 'health',
      label: 'Health: green while there is room',
      states: ['variant'],
      code: "meterBar(h, { value: 69, label: 'Disk used', tone: 'health', thresholds: { warning: 0.8, danger: 0.9 }, size: 'lg' })",
      render: h =>
        h.div
          .class(kitLayout.column)
          .children(
            meterBar(h, { value: 69, label: '69%', tone: 'health', thresholds: { warning: 0.8, danger: 0.9 }, size: 'lg' }),
            meterBar(h, { value: 85, label: '85%', tone: 'health', thresholds: { warning: 0.8, danger: 0.9 }, size: 'lg' }),
            meterBar(h, { value: 95, label: '95%', tone: 'health', thresholds: { warning: 0.8, danger: 0.9 }, size: 'lg' }),
          ),
    },
    {
      id: 'progress',
      label: 'Progress: sub-items done',
      states: ['default'],
      code: "meterBar(h, { value: 3, max: 7, role: 'progressbar', label: 'Sub-items done', tone: 'accent' })",
      render: h => meterBar(h, { value: 3, max: 7, role: 'progressbar', label: 'Sub-items done', tone: 'accent' }),
    },
  ],
}
