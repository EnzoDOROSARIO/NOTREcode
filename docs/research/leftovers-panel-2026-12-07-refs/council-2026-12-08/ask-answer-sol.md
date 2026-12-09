OUGABOUGA. Borrow the patterns; build one calm queue.

## SHOWCASE

1. **Closest UX fits:** **GitKraken Desktop** for worktree identity and lifecycle; **GitHub’s branches page** for spotting branches with unmerged work; **Docker Desktop** for a dense resource list with clear running/stopped states and per-item actions; **Linear** for compact filters, grouping, and list-to-detail navigation. Each covers one part of this cleanup job well.

2. **Copy and skip:**
   - From **GitKraken**, copy the worktree list and branch association. Skip making every Git detail visible at once.
   - From **GitHub**, copy ahead/behind or unmerged-work signals near the branch name. Skip treating branch status as proof that a whole copy is safe to remove.
   - From **Docker Desktop**, copy the resource row: name and state first, operational facts next, actions at the far right. Skip a wide table of equal-weight columns.
   - From **Linear**, copy shareable filters, grouping, and a detail panel. Skip issue-style status labels that hide concrete risks.

   On desktop, lead each row with **name, project, kind**; show a compact **work status** (“2 commits”, “ignored files”, “process running”) beside it; keep age and size subdued. Put **Review** or **Resolve work** at the row’s right edge. On phones, use a short card: name and risk state, then two compact counts; put actions in a 44 px target below. Reveal commit and ignored-file details on demand. No horizontal scroll.

   Preview each action with its exact effects. Require a person to confirm. Block removal while commits remain; make **Abandon commits** say it is reversible and **Remove copy** say it is irreversible. Don’t bury that distinction in color alone.

3. **Usual path:** first list what people must decide; rank “holds commits,” “live process,” and “ignored files” above age and size. Sketch the row and preview before polishing. Test scanning and keyboard operation on desktop, then check wrapping and 44 px targets at 390 px. Test shared links for filters and grouping. Finally, walk through clean removal, each blocked removal, commit landing, abandonment, file copy, and a selection with mixed states.

4. **One less obvious idea:** make the preview a **change receipt** tied to the copy’s current state: commits, ignored paths, and process. If that state changes before confirmation, refresh the preview. That keeps a human’s approval attached to what will actually be removed.
