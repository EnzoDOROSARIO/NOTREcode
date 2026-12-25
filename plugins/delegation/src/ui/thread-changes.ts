import { runsWatch } from '@notrecode/runs/contracts'
import { changeEvents } from '@notrecode/web-plugin/change-signals'
import { watchOf } from '@notrecode/web-plugin/followed-watch'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { latestMessages } from '@notrecode/threads/latest-messages'
import { readPerWindow } from '@notrecode/threads/read-per-window'
import { Stream } from 'effect'

/**
 * What can change a thread's subagents: a message of the thread (a CLI's own Agent call starts or answers) and a run of
 * the thread or of a subagent it started changing state. A source that fails ends quietly: the view keeps its rows.
 */
export const threadChanges = (threadId: string): Stream.Stream<void, never, KernelClient> =>
  Stream.merge(
    latestMessages(threadId).pipe(Stream.catchCause(() => Stream.empty)),
    changeEvents({ watch: [watchOf(runsWatch, { input: { threadId, fromNow: true }, about: entry => entry.event._tag === 'Lifecycle' })] }),
  ).pipe(
    // A busy coordinator changes several times a second and every change re-reads all its subagents.
    readPerWindow(),
  )
