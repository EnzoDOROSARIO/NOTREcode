# @notrecode/codex-resets

Reads the unofficial Codex reset tracker at https://codex-resets.com/ and shows its announcements beside the weekly quota
of your Codex accounts. Off by default. The request carries no account detail: it asks for one public status page.

An announcement is what the tracker says, not a promise from the provider. Whether your plan is covered stays unknown
until the account itself reports a drop in usage, and the text of an announcement is untrusted.

## What it provides

1. `codex-resets.status`: the last known announcement, the latest reset, the current forecast and each Codex account's
   stored weekly quota, with the age of the reading and whether it is stale.
2. The trigger source `codex-resets.changed`: fires when a reset is announced, moved or its time has passed. A passed time does
   not confirm a refill.
3. The announcement the `ai-accounts` plugin draws on a Codex account, and that its account maximum reads.

## Using what is left before a reset

A Codex account with "Use fully before an announced reset" switched on may go past its own maximum in the last hours before
an announced regular reset. Forecasts and banked credits never count. The maximum is back when the announcement is
withdrawn or expires, or after two missed reads.

## Settings

1. `codex-resets.pollMinutes`: minutes between two requests to the tracker, 30 at least and by default.
2. `codex-resets.windowHours`: how many hours before the announced time an account may use what is left, 12 by default.

## Tests

`test/reader.test.ts` covers the reading, its cache and a tracker that does not answer; `test/status.test.ts` covers when an
announcement is new, moved or passed, and when it lifts a maximum.
