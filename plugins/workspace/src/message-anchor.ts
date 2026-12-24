import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { invoke } from '@notrecode/kernel/kernel-service'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { anchorRevision, type MessageAnchor, type MessagePart, messageAnchorKind, messagesSend } from '@notrecode/threads/contracts'
import { Clock, Duration, Effect, Fiber, FiberMap, Option, Struct } from 'effect'
import { workspacesRevision } from './contracts.ts'
import type { makeStore } from './store.ts'
import { vcsPaths } from './vcs-contracts.ts'

/**
 * A file named in a code span or a link: what the chat may open, so only a message naming one pays for a snapshot.
 * Loose on purpose: the page decides what is a path; this only skips the messages that cannot hold one.
 */
const namesAFile = /`[^`\n]*[\w-]\.[A-Za-z][^`\n]*`|\]\([^)\s]+\)/u

/** How long a page's read waits for a revision jj is still reading; the page asks once more after that. */
const readWait = Duration.seconds(10)

/**
 * An agent's message is stamped with a key as it is posted (`workspace.anchor`), and the revision its thread's workspace
 * is at is read beside it and kept under that key, so the chat opens a file it names as the agent saw it, not as later
 * turns left it. The message never waits for jj, which took up to 2.3 s on a busy repository (2026-12-24). Only a
 * single-repository jj workspace: a git checkout's `HEAD` leaves out the uncommitted edits the text describes, and a
 * multi-repository workspace has no one revision. A revision that cannot be read leaves the key unknown, and the
 * message's links open the current files.
 */
export const messageAnchorContributions = Effect.fn('workspace message anchors make')(function* (dependencies: {
  readonly store: Pick<ReturnType<typeof makeStore>, 'find' | 'anchor' | 'keepAnchor'>
}) {
  const { store } = dependencies
  const reading = yield* FiberMap.make<string>()

  const keep = (key: string, thread: string) =>
    Effect.gen(function* () {
      const at = yield* invoke(workspacesRevision, { thread })
      if (at.repos.length > 0 || at.changeId === '' || at.changeId === at.commitId) return
      yield* store.keepAnchor({ key, thread, changeId: at.changeId, commitId: at.commitId, at: yield* Clock.currentTimeMillis })
    }).pipe(Effect.withSpan('workspace anchor message'), Effect.ignore)

  return [
    contribute(messagesSend).prepare({
      name: 'workspace-anchor',
      map: input =>
        Effect.gen(function* () {
          if ((yield* CurrentInvocation).participant.kind !== 'agent') return input
          if (input.parts.some(part => part._tag === 'Extension' && part.kind === messageAnchorKind)) return input
          if (!input.parts.some(part => part._tag === 'Text' && namesAFile.test(part.text))) return input
          const workspace = yield* store.find(input.thread).pipe(Effect.orElseSucceed(Option.none))
          if (Option.isNone(workspace) || workspace.value.vcs !== 'jj') return input
          const key = WallClock.randomId()
          yield* FiberMap.run(reading, key, keep(key, input.thread))
          const anchor: MessageAnchor = { key }
          const part: MessagePart = { _tag: 'Extension', kind: messageAnchorKind, data: anchor }

          return Struct.evolve(input, { parts: before => [...before, part] })
        }),
    }),
    // An unknown key passes through: another server may hold the thread and know it, and a repository answers "no such revision".
    contribute(vcsPaths).prepare({
      name: 'workspace-anchor',
      map: input =>
        Effect.gen(function* () {
          const key = anchorRevision.keyOf(input.revision)
          if (key === undefined) return input
          const running = yield* FiberMap.get(reading, key)
          if (Option.isSome(running)) yield* Fiber.await(running.value).pipe(Effect.timeoutOption(readWait))
          const kept = yield* store.anchor(key).pipe(Effect.orElseSucceed(Option.none))

          return Option.isNone(kept) ? input : { ...input, revision: kept.value.commitId, fallback: kept.value.changeId }
        }),
    }),
  ]
})
