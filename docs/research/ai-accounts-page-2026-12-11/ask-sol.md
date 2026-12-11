OUGABOUGA

**SHOWCASE**

1. **Three products worth adapting**
   1. **CodexBar** is closest to the quota problem. It shows rolling subscription windows and their reset countdowns together.
   2. **Linear** handles the scanning problem. Compact group headings and aligned rows keep a long list readable and keyboard-friendly.
   3. **GitHub Actions runner settings** is the closest setup analogy. A CLI setup flow connects a target, and the list shows its connection state.

2. **What to copy and skip**
   1. **CodexBar.** Copy named windows, remaining-quota bars, and a countdown per window. Skip the menu-bar container.
   2. **Linear.** Copy full-width provider groups, predictable columns, and keyboard access to details and row actions. Skip avatars and issue badges.
   3. **GitHub Actions.** Copy the guided CLI handoff and visible connection result. Skip machine installation steps and runner labels.

3. **Build the page**
   1. **Give the list the width.** Put **Add account** in the header and a single table below, grouped by provider and ordered by routing priority. Use quiet dividers and 4–6 px control corners. Open account settings on a dedicated page and restore list scroll and focus on return.
   2. **Keep the name dominant.** Show priority and a quiet text state such as `Off`, `Signed out`, or `Spent`. Use `Spent` when quota blocks every eligible route. Give each row a keyboard-reachable menu for rename, sign-in, routing on/off, move up/down within the provider, and removal. Name the account in the removal confirmation.
   3. **Align windows in columns.** Use Session, Weekly, Monthly, Model weekly, and Credit. Show `18% left` over `in 1h 53m`. For model allowances, show the tightest window by name, such as `Opus · 18% left`, with a `+2 models` disclosure. Show credit as `€6.13 / €25.50`. Use `—` for inapplicable windows and `Unknown` for unavailable readings.
   4. **Make exact resets available in one action.** A keyboard- and touch-accessible **Reset times** switch changes the countdowns to local dates and times, with the time zone in the header. At 390 px, put name and state above two aligned quota cells. Let users reveal the full set and surface a blocking window in the collapsed row.
   5. **Keep account settings together.** Give each model a row for visibility, favorite, and context window. Put default effort and pay-as-you-go permission at account level. **Add account** goes from provider selection to official CLI sign-in or a masked API-key field. Show `Renamed.` in a fixed, politely announced toast. Keep errors beside the action that failed.

4. **Preview the next route.** Pick a model and run the harness’s read-only routing decision. Highlight the account it would choose, show why higher-priority accounts were skipped, and name the next reset that could change the choice.
