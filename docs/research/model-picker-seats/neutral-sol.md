OUGABOUGA

## SHOWCASE

### 1. Product references

⚠ Screen names and behavior are from memory. Copy and skip are design judgments.

1. **OpenCode · `/models` picker and `/connect` provider picker.** Closest coding analogue. Copy keyboard-first selection and searchable model names. Skip sending users into connection setup just to choose an already connected account.
2. **Claude Code · `/usage` and `/model` screens.** `/usage` shows limits and reset timing. Copy that pairing on each account row. Skip making users open a separate quota screen before choosing.
3. **VS Code Copilot Chat · model picker beside the composer and Manage Language Models view.** Copy the visible pre-send selector and keep provider setup in a separate view. Skip a model-only trigger when two subscriptions can serve the same model.
4. **GitHub CLI · `gh auth status` and interactive `gh auth switch` prompt.** Copy explicit login names and the active-account marker. Skip host-wide switching. The choice belongs to the conversation.

### 2. Proposed flow

1. **Show the route beside Send.** Display account alias, model, and effort when supported. At 390 px, keep the account visible and let the model and effort wrap onto a second line.
2. **Open one searchable picker.** Focus search on open. Match account alias, provider, or model. Browse account first by default. A model search returns matching account–model pairs. Put usable accounts first and show exhausted accounts with their reset time. Use the same picker in a full-width sheet at 390 px.
3. **Select, then send.** Arrow keys move, Enter selects, and Escape closes. Offer effort only for supported models, then return focus to the draft. Restore the exact account, model, and effort after restart. If that route becomes unavailable, show why and require an explicit switch before sending.

### 3. One idea worth testing

1. **Show shared quota pools.** If the provider confirms that two accounts draw from the same allowance, give them the same quota label. A second login can look like a fallback while drawing from the same exhausted pool.
