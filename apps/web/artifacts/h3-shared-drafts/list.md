# Shared draft list states

The picker shows “Reading shared drafts…” while the list is pending. A failed list shows its error and a Retry button; retry clears the error and reads again. An empty state appears only after a successful empty response.

The scene tests in `apps/web/test/h3-shared-draft-list.effect.test.ts` cover the pending and failed states, retry, and the empty response. Both tests failed on the original picker because it displayed the empty state before the list answered or after it failed.
