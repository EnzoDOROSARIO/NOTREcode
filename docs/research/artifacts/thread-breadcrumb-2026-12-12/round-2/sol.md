OUGABOUGA

## SHOWCASE

### 1. Changes ranked by impact

1. **Always show the execution machine.** Use `This machine` when the runner is the device the person is using. Otherwise show its short name, such as `worker-03`. On desktop, collapse reference chips before hiding the machine. At 390 px, keep the machine visible and truncate the title first. Keep the full title available in the sibling sheet.
2. **Make the sibling picker easy to find and exit.** Use the title and chevron as one 44 px target on phone, with an accessible name that includes the title and announces the sibling list. Open with the current thread focused. Escape closes the picker and returns focus to the trigger. Keep siblings in a stable order as their states change.
3. **Show one useful reference before `+N`.** Keep the primary linked item visible on desktop, with overflow order stable. Give each link an accessible name with its kind and ID, such as `Pull request #412`. In the phone menu, use those labels as visible text.

### 2. Drop and keep

I only have the round-2 recap, so I’m judging the ideas listed there.

1. **Drop** the colour border, `3/7`, and global shortcuts. Skip the search field when the whole sibling list fits. Keep keyboard type-ahead on desktop.
2. **Insist on** opening the parent at the exact spawn message, giving sibling states text equivalents, and keeping the root title visible alongside `3 sub-threads`. References should stay real links that open in the current tab.

### 3. Score

**8/10.** The breadcrumb and picker make thread navigation compact. Hiding the local runner and burying every machine name on phone leave execution location harder to check than it should be.
