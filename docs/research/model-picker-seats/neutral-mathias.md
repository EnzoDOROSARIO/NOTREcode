**Known facts:** LibreChat exposes a chat-header **Model Selector**, **Presets**, and custom endpoints; Chatbox has **Settings → Model Provider** plus a composer model picker; Cherry Studio has **Settings → Providers** and a model selector; OpenRouter has a **Models** catalog and credits/usage screens. **Guesses:** their exact keyboard, 390 px, per-account quota, and persistence behavior.

1. **Best close analogues**

- **LibreChat** — closest web analogue: unified model picker + saved presets/custom endpoints. Copy the single picker and presets. Skip admin/enterprise clutter. Guess: no per-subscription quota.
- **Chatbox** — good provider/account profile mental model. Copy provider setup and fast model switch. Skip its basic chat shell. Guess: weak keyboard/390 px.
- **Cherry Studio** — strong provider/model management. Copy grouped providers/models. Skip heavy assistant/topic chrome.
- **OpenRouter** — best quota/credits visibility and model metadata. Copy quota badges and provider/model details. Skip marketplace.

**2. Copy/skip:** Copy LibreChat’s one model selector, Chatbox/Cherry’s provider profiles, OpenRouter’s quota visibility. Skip four separate settings pages; build one route chip: **account · model · effort**.

**3. Fast sequence**
Conversation opens with persisted route chip. Press `Cmd/Ctrl+K`; type to filter accounts/models; arrow keys; quota badge and reset time show; spent accounts disabled with reset reason; `Tab`/arrows change effort; `Enter` selects; send. Pre-send check blocks spent account and offers alternatives. At 390 px, same palette becomes a full-screen sheet with sticky search, grouped rows, quota chips, and a sticky effort selector. Persist route per conversation.

**4. Non-obvious idea:** make “Enter” a **preflight send contract**: validate quota at send time and, if spent, open a keyboard replacement chooser instead of failing. Keep last-used route pinned but quota-sort alternatives.
