You are working in the notrecode repository at /tmp/gg13-scratch/repo (a jj colocated repo, tests already installed).

Task: make an empty `/review` in the TUI truthful. Today `plugins/reviews/src/tui/review.ts` maps `files` to rows, so
`reviews.threadDiff` answering with no files draws zero rows and the screen prints the generic "nothing yet". Two
different facts look identical:

1. a complete, empty change set: the thread's workspace matches its base (nothing changed);
2. a truncated empty change set: the patch was omitted because not one whole file fits the byte bound.

What to do, in this order:

1. Read `plugins/reviews/src/tui/review.ts`, `plugins/reviews/src/thread-diff.ts`, and
   `apps/tui/test/screen-review.test.ts`. Note `plugins/workspace-jj/src/workspaces.ts` `clipPatch`: it returns
   `patch: ''` with `truncated: true` when the first file does not fit `maxBytes`.
2. Write a NEW failing test `apps/tui/test/review-empty-patch.test.ts` (do not edit `screen-review.test.ts`). It must
   assert, through the screen's own row projector (`reviewScreen.rows(output)`), that:
   - a `source: 'jj'`, `files: []`, `truncated: false` output draws one row that says the workspace has no changed files;
   - a `source: 'jj'`, `files: []`, `truncated: true` output draws one row that says the patch was omitted and names an
     existing way to read the change set (`notre threads changes <thread> --max-bytes <bytes>`);
   - a `source: 'none'` output keeps its own distinct row (the no-workspace hint), and is neither of the two above.
     Run it and record the red output (it must fail on the unchanged code, for the two empty cases).
3. Make it green with the smallest change to `plugins/reviews/src/tui/review.ts`: the typed rows above, plus the `d`
   (Diff) read detail telling the same two facts instead of "0 files, +0 −0". Keep the `d` action's contract for
   files unchanged.
4. Run `node_modules/.bin/vitest run apps/tui/test/review-empty-patch.test.ts apps/tui/test/screen-review.test.ts`.

Rules: Effect 4.1; no `node:*` imports; no mocks; no fixed sleeps; no `as unknown as`; touch only
`apps/tui/test/review-empty-patch.test.ts` and `plugins/reviews/src/tui/review.ts`; never raise a lint cap or a test
budget; never hand-edit generated files (`*.gen.ts`).

When you are done, report: the test you wrote, the red output on unchanged code, the green output after the fix, and the
final diff of `plugins/reviews/src/tui/review.ts`.
