import { CommandLines } from './command-line.ts'
import type { KitEntry } from './kit.ts'

const chained = 'pnpm install && pnpm run build | tee build.log; echo "a && b stays whole"'

export const commandLineKit: KitEntry = {
  id: 'command-line',
  title: 'Command line',
  group: 'Display',
  source: "import { CommandLines } from '@notrecode/web-plugin/command-line'",
  covers: ['@notrecode/web-plugin/command-line'],
  description: 'A shell command on one line, its joiners dimmed; opened, one chained command per line, beside a button that copies it exactly.',
  keywords: ['shell', 'bash', 'terminal', 'copy', 'code'],
  usage: 'CommandLines.block(h, { command, description })',
  examples: [
    {
      id: 'inline',
      label: 'One line',
      states: ['default'],
      code: 'CommandLines.inline(h, command)',
      render: h => CommandLines.inline(h, chained),
    },
    {
      id: 'block',
      label: 'Folded, with its copy button',
      states: ['default', 'open'],
      code: 'CommandLines.block(h, { command })',
      render: h => h.div.children(CommandLines.block(h, { command: chained })),
    },
    {
      id: 'described',
      label: 'Headed by what it does',
      states: ['variant'],
      code: "CommandLines.block(h, { command, description: 'Build and keep the log' })",
      render: h => h.div.children(CommandLines.block(h, { command: chained, description: 'Build and keep the log' })),
    },
  ],
}
