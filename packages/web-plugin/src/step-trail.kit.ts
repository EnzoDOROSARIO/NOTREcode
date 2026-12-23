import type { KitEntry } from './kit.ts'
import { stepTrail } from './step-trail.ts'

const steps = [
  { label: 'Read the failing test', glyph: `${stepTrail.glyph.completed} ${stepTrail.done}`, duration: '12s' },
  { label: 'Fix the parser', glyph: stepTrail.glyph.in_progress, duration: '1m 04s' },
  { label: 'Run the checks', glyph: `${stepTrail.glyph.pending} ${stepTrail.pending}`, duration: '' },
] as const

const outcomes = ['completed', 'checked', 'in_progress', 'failed', 'skipped', 'pending'] as const

export const stepTrailKit: KitEntry = {
  id: 'step-trail',
  title: 'Step trail',
  group: 'Display',
  source: "import { stepTrail } from '@notrecode/web-plugin/step-trail'",
  covers: ['@notrecode/web-plugin/step-trail'],
  description: 'The steps of a plan or a workflow under one header band: what is done, what runs now, what waits. A step is read, never pressed.',
  keywords: ['plan', 'workflow', 'progress', 'steps', 'todo'],
  usage:
    'h.ol.class(stepTrail.list).children(...steps.map(step => h.li.class(stepTrail.row).children(h.span.class(stepTrail.glyph[step.status]), h.span.class(stepTrail.label).children(step.label))))',
  examples: [
    {
      id: 'plan',
      label: 'A plan, its second step running',
      states: ['default', 'loading'],
      code: "h.div.class(stepTrail.card).children(h.div.class(stepTrail.heading).children(h.span.class(stepTrail.headingTitle).children('Plan'), h.span.class(stepTrail.headingAggregate).children('1 of 3')), h.ol.class(stepTrail.list).children(…))",
      render: h =>
        h.div
          .class(stepTrail.card)
          .children(
            h.div
              .class(stepTrail.heading)
              .children(
                h.span.class(stepTrail.headingTitle).children('Plan'),
                h.span.class(stepTrail.headingMeta).children('3 steps'),
                h.span.class(stepTrail.headingAggregate).children('1 of 3'),
              ),
            h.ol
              .class(stepTrail.list)
              .children(
                ...steps.map((step, index) =>
                  h.li
                    .class(`${stepTrail.row} ${index === 1 ? stepTrail.current : ''}`)
                    .children(
                      h.span.class(step.glyph).attr('aria-hidden', 'true'),
                      h.span.class(stepTrail.label).children(step.label),
                      h.span.class(stepTrail.duration).children(step.duration),
                    ),
                ),
              ),
          ),
    },
    {
      id: 'glyphs',
      label: 'Every outcome',
      states: ['variant', 'error'],
      code: "h.span.class(stepTrail.glyph.failed).attr('aria-hidden', 'true')",
      render: h =>
        h.ul
          .class(stepTrail.list)
          .children(
            ...outcomes.map(outcome =>
              h.li
                .class(stepTrail.row)
                .children(
                  h.span.class(stepTrail.glyph[outcome]).attr('aria-hidden', 'true'),
                  h.span.class(stepTrail.label).children(outcome.replace('_', ' ')),
                ),
            ),
          ),
    },
  ],
}
