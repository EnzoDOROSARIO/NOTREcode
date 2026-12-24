import type { KitEntry } from './kit.ts'
import { retryButton } from './retry-button.ts'

export const retryButtonKit: KitEntry = {
  id: 'retry-button',
  title: 'Retry button',
  group: 'Feedback',
  source: "import { retryButton } from '@notrecode/web-plugin/retry-button'",
  covers: ['@notrecode/web-plugin/retry-button'],
  description: 'The Retry of a view whose code could not load: the page asks again for every part that failed.',
  keywords: ['error', 'recovery', 'button', 'reload'],
  usage: "h.p.children('This view could not load. ', retryButton(h))",
  examples: [
    {
      id: 'failed-view',
      label: 'A view whose code could not load',
      states: ['error'],
      code: "h.p.children('This view could not load. ', retryButton(h))",
      render: h => h.p.children('This view could not load. ', retryButton(h)),
    },
  ],
}
