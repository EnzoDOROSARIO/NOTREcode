import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { threadsTitles } from '@notrecode/threads/contracts'
import { Array, Effect, Option } from 'effect'
import type { VcsWorkspace } from './vcs-contracts.ts'

/**
 * What a workspace whose working copy a revision is should be called: a thread's own workspace is a directory named
 * `thread-<id>`, which is no name to read in a graph, so it takes the thread's title. The title comes
 * from `threads.titles` through the kernel — the threads plugin's operation, never its storage — because a graph with no
 * threads plugin (or one whose thread is gone) still draws. An id prefix resolves the same thread, and one nothing
 * matches leaves the id's short form; the workspace name itself is never lost (the chip keeps it in its tooltip).
 */

/** `thread-<id>`: the workspace a thread owns, named the way `workspaces.create` names it. */
const threadOwned = /^thread-(.+)$/

const ownerOf = (name: string) => Option.fromNullishOr(threadOwned.exec(name)?.[1])

/** How much of an id nothing resolved shows: the same prefix `threads.get` needs, so a reader can still find the thread. */
const shortIdLength = 8

const shortId = (id: string) => (id.length <= shortIdLength ? id : id.slice(0, shortIdLength))

/** How many threads one `threads.titles` call takes. */
const titlesPerRead = 100

/**
 * The label of each of `names`, by name. A name a thread owns (`thread-<id>`) reads its thread's title; a thread that
 * does not answer leaves a short id; any other workspace keeps its name.
 */
export const workspaceLabels = Effect.fn('workspace labels')(function* (input: { readonly kernel: KernelShape; readonly names: ReadonlyArray<string> }) {
  const names = [...new Set(input.names)]
  const owned = new Map(names.flatMap(name => Option.toArray(Option.map(ownerOf(name), id => [name, id] as const))))
  const read = yield* Effect.forEach(Array.chunksOf([...new Set(owned.values())], titlesPerRead), threads =>
    input.kernel.invoke(threadsTitles, { threads }).pipe(
      Effect.map(answer => answer.threads),
      Effect.orElseSucceed(() => []),
    ),
  )
  const threads = new Map(read.flat().map(thread => [thread.ref, thread]))

  return new Map(
    names.map((name): [string, VcsWorkspace] => {
      const id = owned.get(name)
      if (id === undefined) return [name, { name, label: name, thread: null }]
      const thread = threads.get(id)
      return [name, thread === undefined ? { name, label: shortId(id), thread: null } : { name, label: thread.title, thread: thread.id }]
    }),
  )
})
