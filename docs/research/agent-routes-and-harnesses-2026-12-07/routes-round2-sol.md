OUGABOUGA

**SHOWCASE**

1. **Change.** Use portable account aliases. Preserve unresolved aliases in saved config and show why they were skipped. Require nonempty, unique IDs in `pool`, `order`, and `first`. Put installation fallbacks after profile fallbacks, show them inline, and let the profile disable them. “Mathias only” applies to one row, so a later “Any account” row needs to be visible.

   Try each `(model, account)` pair once during fallback. An account-wide auth or quota refusal skips that account for the rest of the call, including on later models. A quota exhausted for one model leaves other models eligible. Stop automatic fallback once output has streamed or a tool has executed.

   At 390 px, use stacked radios with 44 px targets. Give reorder buttons names like “Move Mathias up” and keep keyboard focus on the moved account. Call the preview “Likely next” because quotas can change.

2. **Drop from Round 1.** I have the consensus summary. From that sketch, I’d drop the checklist in `Any` mode and stop using the gateway comparison to decide the picker.

3. **String grammar.** Keep objects in config, JSON in the generated CLI, and bare aliases for pins. Add a mode flag and repeatable account flags for interactive use. Reserve strings for single aliases. `>`, `|`, and `*` need shell quoting and introduce delimiter rules for account IDs.

4. **8.5/10.** The four policies fit the route model. Inherited routes and the scope of quota failures are the two gaps most likely to surprise someone about which account gets billed.
