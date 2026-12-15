## The test — `apps/tui/test/review-empty-patch.test.ts`

Reads the screen's own projector (`reviewScreen.rows(output)`), no terminal, no mocks:

```ts
const only = (output: ThreadDiff) => {
  const drawn = reviewScreen.rows(output)
  assert.lengthOf(drawn, 1, 'an empty change set draws a row of its own, not the list’s generic "nothing yet"')
  ...
}
```

- `source: 'jj'`, `files: []`, `truncated: false` → one row matching `/no changed files/`, and not `/omitted/`.
- `source: 'jj'`, `files: []`, `truncated: true` → one row matching `/omitted/` that includes `notre threads changes <thread> --max-bytes <bytes>`, and not `/no changed files/`.
- `source: 'none'` → one row labelled `no workspace` carrying its note, matching neither phrase.

Each of the two `jj` cases also asserts `row.data` is `{ threadId: 't-1' }`, so `d` still reads the thread.

## Red on unchanged code

```
✗ says the workspace has no changed files when a complete change set is empty
✗ says the patch was omitted, and how to read it, when the bound dropped every file
✓ keeps its own no-workspace row, which is neither of the two empty change sets

AssertionError: an empty change set draws a row of its own, not the list’s generic "nothing yet":
expected [] to have a length of 1 but got +0
  at only apps/tui/test/review-empty-patch.test.ts:34:10

Tests  2 failed | 1 passed (3)
```

Both failures are the zero-row map; the `none` case already had a row.

## Green after the fix

```
 ✓ unit  apps/tui/test/review-empty-patch.test.ts (3 tests) 9ms
 ✓ unit  apps/tui/test/screen-review.test.ts (1 test) 1951ms
 Test Files  2 passed (2)
      Tests  4 passed (4)
```

Also: `node tooling/typecheck/main.ts` → clean; `oxlint` on both files → 0 errors, 0 warnings; `oxfmt --check` → correct. The wider `apps/tui/test` run has 10 pre-existing snapshot failures (palette ordering, awake/mail/plugins/tasks frames) that fail identically with the screen reverted — plus one `screen-runs` snapshot that only fails under the parallel run and passes alone, so it is pre-existing noise, not this change.

## Diff of `plugins/reviews/src/tui/review.ts`

```diff
@@ -58,10 +58,21 @@
   ...file.hunks.flatMap(hunk => [hunk.header, ...hunk.lines.map(line => `${line.kind === 'add' ? '+' : line.kind === 'delete' ? '-' : ' '}${line.text}`)]),
 ]

+/**
+ * What a change set with no file means, said the same way by the row and by the `d` read: the workspace matches its base,
+ * or the patch bound dropped the first file whole, and the command below reads the change set anyway.
+ */
+const emptyChangeSet = (truncated: boolean) =>
+  truncated
+    ? 'the patch was omitted: not one whole file fits the byte bound; `notre threads changes <thread> --max-bytes <bytes>` reads the change set'
+    : 'no changed files: the workspace matches its base'
+
 /** A thread's whole change set: the totals, the comments waiting on it, then every file's patch. */
 const diffText = (output: Schema.Json): string => {
   const diff = ScreenSpecs.decode(ThreadDiff, output)
   if (diff.source === 'none') return ['no workspace', ...(diff.note === null ? [] : [diff.note])].join('\n')
+  // No file to count: `0 files, +0 −0` would leave the truncation that emptied it unsaid.
+  if (diff.files.length === 0) return [emptyChangeSet(diff.truncated), ...(diff.base === '' ? [] : [`base ${diff.base.slice(0, 12)}`])].join('\n')
   const lines = [
@@ -83,6 +94,18 @@
   rows: output => {
     const diff = ScreenSpecs.decode(ThreadDiff, output)
     if (diff.source === 'none') return [{ key: 'none', label: 'no workspace', detail: diff.note ?? '', section: 'thread', data: { threadId: diff.threadId } }]
+    // An empty change set is a fact of its own, not the list's generic `nothing yet`: the workspace matches its base, or the
+    // patch bound dropped every file. `d` stays on both rows and reads the same fact again.
+    if (diff.files.length === 0)
+      return [
+        {
+          key: diff.truncated ? 'omitted' : 'unchanged',
+          label: diff.truncated ? 'patch omitted' : 'no changed files',
+          detail: emptyChangeSet(diff.truncated),
+          section: 'thread',
+          data: { threadId: diff.threadId },
+        },
+      ]
     return diff.files.map(file => ({
```

One wording function feeds both the row detail and the `d` pager, so the two can't drift. The row keeps `section: 'thread'` (like the existing `none` row) and `data: { threadId }`, so the `d` action is untouched. `diffText`'s `source: 'none'` branch and the file rows are unchanged.

Note on the diff: this working copy is a single jj revision on top of `root()`, so `jj diff` reports the whole file as new — the diff above is against the pre-edit content.

Unverified: no end-to-end TUI frame of the empty screen was captured (the harness test for that would need a fixture answering an empty change set; `screen-review.test.ts` was off limits).
