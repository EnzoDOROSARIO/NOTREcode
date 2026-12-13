# Backup: the restore preview belongs to one archive (h3-1)

`BackupNoDeps` (`apps/web/src/web/views/islands/backup-component.ts`) ties a restore plan — and the confirmation armed
from it — to the exact trimmed archive path the reader asked for. Editing the Archive field replaces that path, so the
plan disappears and its confirmation is disarmed; an answer that arrives late for the replaced archive is dropped
instead of painting a Restore button over the new path.

## The defect, as it was

Two branches trusted the newest answer regardless of the field it was asked from:

| Step           | Before                                                                                                 | After                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `Previewed`    | `plan` set from any answer: A's plan arrived after the reader typed B, and the plan for A drew Restore | accepted only while the requested archive is still the field's; otherwise the plan stays `null` |
| `TypedArchive` | dropped `plan` when its own `archive` differed, never dropped `pending`                                | drops `plan` and `pending` when the trimmed field leaves the _requested_ input                  |
| `BackedUp`     | replaced the field's value, kept an armed `pending`                                                    | also drops `requested`, `plan` and `pending`                                                    |

The comparison is the requested input (`requested`, exactly what `InstallationRestorePreview` was asked for), never
`RestorePlan.archive`: the server may answer with a canonical path (`/scratch/A` ⇒ `/scratch/A/`), and a plan compared
against that would drop a preview that is still valid.

Red, on the unchanged component, `pnpm exec vitest run test/backup-preview-target.effect.test.ts`:

```
 × scene: a late plan for the replaced archive never offers Restore
   HtmlScene.expect([data-restore-plan=""]).toBeAbsent(): 1 elements match
 × story: a confirmation armed for the replaced archive emits no Restore
   Story.expectNone: pending: backup-island/Restore({"archive":"/scratch/A"}) [running]
 × scene: after the replaced plan is dropped, a preview of the new archive restores it once
   HtmlScene.expect([data-restore-plan=""]).toBeAbsent(): 1 elements match
 × story: typing another archive keeps the requested input comparable to the canonical one
   AssertionError: expected { archive: '/scratch/A/', …(11) } to equal null
 × scene: the plan and confirmation name the approved archive, and Restore sends it once
   HtmlScene.expect([data-restore-archive=""]).toHaveText("/scratch/A/"): 0 elements match
```

Green after the change:

```
 ✓ test/backup-preview-target.effect.test.ts (5 tests)
 ✓ test/backup.effect.test.ts (7 tests)
```

## What the reader sees

The plan and the confirmation now name the approved archive on their own line: `[data-restore-archive]` in the plan,
`[data-confirm-archive]` in the confirmation. Both use `styles.path` (mono, `xs`, `overflowWrap: anywhere`), so a long
archive path wraps at 390 px instead of widening the panel; the confirmation keeps the 44 px `Restore`/`Cancel`
targets it already had.

## Captures

The four captures this order owns — `desktop-light.png`, `desktop-dark.png`, `phone-light.png`, `phone-dark.png` at
1280×800 and 390×844 on one scripted fixture — were **not** produced on this host: the dispatch bars browser and
server runs on this Mac. The states to shoot, unchanged from the existing Backup frames
(`apps/web/artifacts/backup-0{1..4}-*.png`): the panel after a backup, the plan with its archive line
(`[data-restore-archive]`), and the confirmation with its archive line (`[data-confirm-archive]`). The
`apps/web/test/islands.system.test.ts` Backup walk already reaches all three; a `NOTRECODE_SCREENSHOTS=1` run of it on
the verification host is what fills these four names.

## Checks run here

- `pnpm exec vitest run test/backup-preview-target.effect.test.ts test/backup.effect.test.ts` — 12 passed.
- `node --run lint`, `node --run fmt:check` — see the commit message.
