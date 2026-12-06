import { defineScenes } from '../../../tooling/ui-scenes/contracts.ts'

/**
 * The Files panel (`plugins/tools-core/src/ui/files.ts`): an empty workspace, the first listing in flight, a refused
 * listing, and a workspace whose root holds folders, an ignored dependency folder and files, with `retry.ts` open at
 * line 5 — on a desktop and on a phone. Editing and the save conflict are a press away from this state; their proof is
 * `files-panel.effect.test.ts` and the recorded captures `features.json` names.
 */

const root = {
  path: '.',
  entries: [
    { name: 'node_modules', kind: 'directory' as const, ignored: true },
    { name: 'src', kind: 'directory' as const, ignored: false },
    { name: 'test', kind: 'directory' as const, ignored: false },
    { name: 'README.md', kind: 'file' as const, ignored: false },
    { name: 'package.json', kind: 'file' as const, ignored: false },
    { name: 'retry.ts', kind: 'file' as const, ignored: false },
  ],
  total: 6,
  truncated: false,
}

const text = [
  "import { Effect, Schedule } from 'effect'",
  "import { upload } from './src/upload.ts'",
  '',
  '/** How long a dropped upload waits before its next try, doubling up to a minute. */',
  "const backoff = Schedule.exponential('500 millis').pipe(Schedule.upTo('1 minute'))",
  '',
  '/**',
  ' * Uploads one file, retrying a dropped connection: the queue keeps the path, the workspace',
  ' * keeps the file, so a retry never reads a half-written copy.',
  ' */',
  'export const uploadWithRetry = (path: string) =>',
  '  upload(path).pipe(',
  "    Effect.retry({ schedule: backoff, while: error => error._tag === 'ConnectionDropped' }),",
  "    Effect.withSpan('upload retry', { attributes: { path } }),",
  '  )',
  '',
].join('\n')

const list = (output: typeof root) => ({ operation: 'fs.list', reply: { ok: true as const, output } })

/** The thread's change against its base: retry.ts gained its backoff and lost a fixed delay, src/upload.ts is new. */
const threadDiff = {
  operation: 'reviews.threadDiff',
  reply: {
    ok: true as const,
    output: {
      threadId: 'scene-thread',
      base: 'zzzzzzzz',
      source: 'jj',
      files: [
        {
          path: 'retry.ts',
          oldPath: null,
          status: 'modified',
          additions: 2,
          deletions: 1,
          binary: false,
          fingerprint: 'f1',
          viewed: false,
          hunks: [
            {
              header: '@@ -2,4 +2,5 @@',
              oldStart: 2,
              oldLines: 4,
              newStart: 2,
              newLines: 5,
              lines: [
                { kind: 'context', text: "import { upload } from './src/upload.ts'", oldLine: 2, newLine: 2 },
                { kind: 'context', text: '', oldLine: 3, newLine: 3 },
                { kind: 'delete', text: "const delay = Schedule.spaced('1 second')", oldLine: 4, newLine: null },
                { kind: 'add', text: '/** How long a dropped upload waits before its next try, doubling up to a minute. */', oldLine: null, newLine: 4 },
                { kind: 'add', text: "const backoff = Schedule.exponential('500 millis').pipe(Schedule.upTo('1 minute'))", oldLine: null, newLine: 5 },
                { kind: 'context', text: '', oldLine: 5, newLine: 6 },
              ],
            },
          ],
        },
        {
          path: 'src/upload.ts',
          oldPath: null,
          status: 'added',
          additions: 12,
          deletions: 0,
          binary: false,
          fingerprint: 'f2',
          viewed: false,
          hunks: [],
        },
      ],
      stats: { files: 2, additions: 14, deletions: 1, binary: 0 },
      repos: [],
      comments: [],
      truncated: false,
      note: null,
    },
  },
}

/** Go to file's ranking for whatever is typed: the scene answers one list, best match first. */
const mentions = {
  operation: 'fs.mentions',
  reply: { ok: true as const, output: { paths: ['src/upload.ts', 'test/upload.test.ts', 'src/upload-queue.ts'], total: 3, truncated: false } },
}

const opened = [
  list(root),
  mentions,
  { operation: 'fs.readText', reply: { ok: true as const, output: { path: 'retry.ts', text, bytes: text.length, modifiedAt: 1_796_489_400_000 } } },
  threadDiff,
]

export default defineScenes({
  plugin: 'tools-core',
  scenes: [
    {
      id: 'tools-core-files-empty',
      label: 'A workspace with no files yet',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [list({ path: '.', entries: [], total: 0, truncated: false })],
    },
    { id: 'tools-core-files-loading', label: 'Listing the workspace', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'tools-core-files-error',
      label: 'The listing was refused',
      state: 'error',
      viewport: 'desktop',
      fixtures: [{ operation: 'fs.list', reply: { ok: false, error: 'FsError: the workspace folder is gone: /home/pat/maocode-threads/t1' } }],
    },
    {
      id: 'tools-core-files-populated',
      label: 'The workspace tree with retry.ts open at line 5',
      state: 'populated',
      viewport: 'desktop',
      fixtures: opened,
    },
    { id: 'tools-core-files-phone', label: 'The same file on a phone', state: 'phone', viewport: 'phone', fixtures: opened },
  ],
})
