import { definePlugin } from '@notrecode/kernel/plugin'
import { contributeUi } from '@notrecode/runtime-contracts/ui'
import { Effect } from 'effect'
import type { BubblifyOptions } from './settings.ts'
import { addProjects, moveProject, projectApps, projectBubbles, projectChip } from './ui-metadata.ts'

/**
 * Bubblify (views-and-projects V2, V3, VP19): the rail's project bubbles choose the project of the views that follow one
 * (Threads, VCS history), for layouts that turn it on (`page.layout.projectscope`). It adds no operation and no table:
 * the bubbles read `projects.list` and `threads.get`, reorder through `projects.move` (or the view's own order), set a
 * project's picture through the threads plugin's shared sheet (`page.threads.project.image`, VP17), and the layout keeps
 * whether scope is on.
 */
export const bubblifyPlugin = (options: BubblifyOptions = {}) =>
  definePlugin({
    id: 'bubblify',
    version: '0.1.0',
    setup: Effect.succeed([
      contributeUi({
        plugin: 'bubblify',
        // The phone chip (`shell.phone-lead`) hides when another place chooses projects on a phone (`phoneChip: false`).
        entries: [projectBubbles, projectApps, ...(options.phoneChip === false ? [] : [projectChip]), moveProject, addProjects],
      }),
    ]),
  })
