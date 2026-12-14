import type { RenderSpec } from '@notrecode/runtime-contracts/render'

/**
 * The lines every channel prints for `installation.updates` and `installation.fetchUpdates`: the checkout this
 * installation runs from, then each revision it would take with its date, then the way to take them.
 */
export const installationUpdatesRender: RenderSpec = {
  _tag: 'Text',
  lines: [
    { when: '{checkout|present:x}', lines: ['{checkout.directory} ({checkout.vcs}) at {checkout.head}, following {checkout.remote}/{checkout.branch}'] },
    { when: '{unavailable|present:x}', lines: ['{unavailable}'] },
    { when: '{checkout|present:x}', lines: ['{behind} new revision(s)[[ · {files} files changed]][[ · fetched {fetchedAt|time}]]'] },
    { each: 'incoming', lines: ['  {short} {subject|brief:72} — {author} · {at|ago}'] },
    { when: '{blocked|present:x}', lines: ['{blocked}'] },
    { when: '{canApply|yes:x}', lines: ['`notre installation update --confirm` brings the checkout onto them.'] },
  ],
}
