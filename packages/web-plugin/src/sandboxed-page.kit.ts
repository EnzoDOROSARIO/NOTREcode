import type { KitEntry } from './kit.ts'
import { FitFrame, sandboxedPage } from './sandboxed-page.ts'

const page = '<h1>Weekly report</h1><p>Drawn in a frame that reaches neither the network nor this page.</p>'

export const sandboxedPageKit: KitEntry = {
  id: 'sandboxed-page',
  title: 'Sandboxed page',
  group: 'Display',
  source: "import { FitFrame, sandboxedPage } from '@notrecode/web-plugin/sandboxed-page'",
  covers: ['@notrecode/web-plugin/sandboxed-page'],
  description: "HTML an agent wrote, in a sandboxed frame with the page's theme and no network, as tall as its content between two bounds.",
  keywords: ['iframe', 'html', 'preview', 'artifact'],
  usage:
    "h.iframe.attr('sandbox', 'allow-scripts').attr('srcdoc', sandboxedPage(html)).attr('aria-label', label).onMount(FitFrame({ label, min: 48, max: 320 }))",
  examples: [
    {
      id: 'fitted',
      label: 'As tall as its page',
      states: ['default'],
      code: "h.iframe.attr('sandbox', 'allow-scripts').attr('srcdoc', sandboxedPage(html)).attr('aria-label', 'Weekly report').onMount(FitFrame({ label: 'Weekly report', min: 48, max: 320 }))",
      render: h =>
        h.iframe
          .attr('sandbox', 'allow-scripts')
          .attr('srcdoc', sandboxedPage(page))
          .attr('aria-label', 'Weekly report')
          .onMount(FitFrame({ label: 'Weekly report', min: 48, max: 320 })),
    },
  ],
}
