import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { invoke } from '@notrecode/kernel/kernel-service'
import { type MessageAnchor, type MessagePart, messageAnchorKind, messagesSend } from '@notrecode/threads/contracts'
import { Effect, Option, Struct } from 'effect'
import { workspacesRevision } from './contracts.ts'

/**
 * A file named in a code span or a link: what the chat may open, so only a message naming one pays for a snapshot.
 * Loose on purpose: the page decides what is a path; this only skips the messages that cannot hold one.
 */
const namesAFile = /`[^`\n]*[\w-]\.[A-Za-z][^`\n]*`|\]\([^)\s]+\)/u

/**
 * An agent's message is stamped with the revision its thread's workspace is at as it is posted (`workspace.anchor`), so
 * the chat opens a file it names as the agent saw it, not as later turns left it. Only a single-repository jj workspace:
 * a git checkout's `HEAD` leaves out the uncommitted edits the text describes, and a multi-repository workspace has no
 * one revision. A thread without a workspace, or one whose revision cannot be read, keeps its message unstamped.
 */
export const messageAnchorContributions = [
  contribute(messagesSend).prepare({
    name: 'workspace-anchor',
    map: input =>
      Effect.gen(function* () {
        if ((yield* CurrentInvocation).participant.kind !== 'agent') return input
        if (input.parts.some(part => part._tag === 'Extension' && part.kind === messageAnchorKind)) return input
        if (!input.parts.some(part => part._tag === 'Text' && namesAFile.test(part.text))) return input
        const revision = yield* invoke(workspacesRevision, { thread: input.thread }).pipe(Effect.option)
        if (Option.isNone(revision)) return input
        const at = revision.value
        if (at.repos.length > 0 || at.changeId === '' || at.changeId === at.commitId) return input
        const anchor: MessageAnchor = { changeId: at.changeId, commitId: at.commitId }
        const part: MessagePart = { _tag: 'Extension', kind: messageAnchorKind, data: anchor }

        return Struct.evolve(input, { parts: before => [...before, part] })
      }).pipe(Effect.withSpan('workspace anchor message')),
  }),
]
