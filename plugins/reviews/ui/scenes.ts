import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'

/**
 * The Review island's scenes (`plugins/reviews/src/ui/review.ts`): one thread's whole change set as
 * the panel draws it, and the same fixture at 390 px. Each scene answers `reviews.threadDiff` with the output the
 * operation sends — the files, their hunks, the totals and the comment anchored on the change set — so the `.effect`
 * tests, the browser showcase and the screenshot runner all render the same values through the real component.
 *
 * A moment never moves here: the comment's `at` is one fixed timestamp, so a capture stays byte-identical.
 */

const at = 1_766_000_000_000

const line = (kind: 'context' | 'add' | 'delete', text: string, oldLine: number | null, newLine: number | null) => ({
  kind,
  text,
  oldLine,
  newLine,
})

/** Two hunks in one file, so `n` and `N` have somewhere to go; the middle of the file is unchanged and left out. */
const appHunks = [
  {
    header: '@@ -1,4 +1,5 @@',
    oldStart: 1,
    oldLines: 4,
    newStart: 1,
    newLines: 5,
    lines: [
      line('context', "import { Effect } from 'effect'", 1, 1),
      line('context', "import { read } from './read.ts'", 2, 2),
      line('delete', 'const answer = read()', 3, null),
      line('add', 'const answer = read()', null, 3),
      line('add', 'const retry = Effect.retry(answer)', null, 4),
      line('context', '', 4, 5),
    ],
  },
  {
    header: '@@ -38,3 +39,4 @@',
    oldStart: 38,
    oldLines: 3,
    newStart: 39,
    newLines: 4,
    lines: [
      line('context', 'export const run = () => {', 38, 39),
      line('add', '  const budget = 3', null, 40),
      line('context', '  return budget', 39, 41),
      line('context', '}', 40, 42),
    ],
  },
]

const changeSet = {
  threadId: 'thread-review-scene',
  base: 'abcdef0123456789',
  source: 'jj' as const,
  files: [
    {
      path: 'src/app.ts',
      oldPath: null,
      status: 'modified' as const,
      additions: 3,
      deletions: 1,
      binary: false,
      fingerprint: 'v1',
      viewed: false,
      hunks: appHunks,
    },
    {
      path: 'src/lib/read.ts',
      oldPath: 'src/lib/load.ts',
      status: 'renamed' as const,
      additions: 0,
      deletions: 0,
      binary: false,
      fingerprint: 'v2',
      viewed: true,
      hunks: [],
    },
    {
      path: 'assets/logo.png',
      oldPath: null,
      status: 'added' as const,
      additions: 0,
      deletions: 0,
      binary: true,
      fingerprint: 'v3',
      viewed: false,
      hunks: [],
    },
  ],
  stats: { files: 3, additions: 3, deletions: 1, binary: 1 },
  repos: [],
  truncated: false,
  note: null,
}

const answer = { ok: true as const, output: changeSet }

/** The same change set opened on its added image: the panel reads it through `fs.readImage` and draws it. */
const imageFirst = { ...changeSet, files: [...changeSet.files.slice(2), ...changeSet.files.slice(0, 2)] }

/** A 160 × 96 PNG with a transparent margin, as `fs.readImage` answers it. */
const logo = {
  path: 'assets/logo.png',
  mediaType: 'image/png' as const,
  bytes: 285,
  base64:
    'iVBORw0KGgoAAAANSUhEUgAAAKAAAABgCAYAAACaJ3mZAAAA5ElEQVR42u3ZQQkAIBBFwY1jCIMZ0RAm8aIdBBF1Bn6CfbeNAAAAAAAAAAAAAAAAADgtlTbszQnQBChAAQrQBChAAQrQBChAAQrQBChAAQrQBOhQAhSgCdAEKEAToAlQgCZAE6AATYAmQAGaAE2AAjQBmgAFaAI0AQrQBGgCFKAJ0AQoQBOgCVCAJkAToAAFKEAToAAFKEAToAAFKEAToAAFeF+AvWZbnAAFKEABClCAAhSgAAUoQAEKUIACFKAABShAAQrQfEIEaAI0AQrQBGgCFKB9ESAAAAAAAAAAAAAAAABbTRmg13r8Gi4MAAAAAElFTkSuQmCC',
}

/** A thread with no workspace yet: the panel says what to run instead of drawing an empty diff. */
const empty = {
  threadId: 'thread-review-scene',
  base: '',
  source: 'none' as const,
  files: [],
  stats: { files: 0, additions: 0, deletions: 0, binary: 0 },
  repos: [],
  truncated: false,
  note: 'This thread has no workspace yet: create one with `mao workspaces create --thread <thread> --project <path>` (or let the agent create one) and its change set appears here.',
}

/** The person's pending comment on a line of the change set: an annotation draft naming the file (`annotations.list`). */
const pendingComment = {
  operation: 'annotations.list',
  reply: {
    ok: true as const,
    output: {
      threadId: 'thread-review-scene',
      annotations: [
        {
          id: 'comment-1',
          index: 1,
          text: 'retry(budget)',
          comment: 'Name the budget this retries under.',
          messageId: '',
          path: 'src/app.ts',
          startLine: 4,
          endLine: 4,
          side: 'new',
          createdAt: at,
        },
      ],
    },
  },
}

export default defineScenes({
  plugin: 'reviews',
  scenes: [
    {
      id: 'reviews-thread-diff-empty',
      label: 'A thread without a workspace: the panel says which command creates one',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [{ operation: 'reviews.threadDiff', reply: { ok: true, output: empty } }],
    },
    { id: 'reviews-thread-diff-loading', label: 'Reading the change set', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'reviews-thread-diff-error',
      label: 'Reading the change set failed',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        { operation: 'reviews.threadDiff', reply: { ok: false, error: 'ReviewsFailure: reading the thread’s change set failed — check the workspace' } },
      ],
    },
    {
      id: 'reviews-thread-diff',
      label: 'A thread’s change set: a file tree over two hunks, a rename, a binary file and a pending comment',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [{ operation: 'reviews.threadDiff', reply: answer }, pendingComment],
    },
    {
      id: 'reviews-thread-diff-phone',
      label: 'The same change set at 390 px, one column',
      state: 'phone',
      viewport: 'phone',
      fixtures: [{ operation: 'reviews.threadDiff', reply: answer }, pendingComment],
    },
    {
      id: 'reviews-changed-image',
      label: 'An added image drawn from the thread workspace instead of a binary placeholder',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [
        { operation: 'reviews.threadDiff', reply: { ok: true, output: imageFirst } },
        { operation: 'fs.readImage', reply: { ok: true, output: logo } },
      ],
    },
  ],
})
