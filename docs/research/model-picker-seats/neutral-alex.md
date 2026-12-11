No known product exactly does multi-subscription-account + coding chat + reasoning effort + 390 px. Closest analogues (known UI unless marked guess):

1. **OpenRouter** — one searchable model picker across many providers, with credit/quota signals. Screens: **Models** catalog, **Chat** model selector, **Credits/Activity**. Copy unified model search + provider-routing/credit badges. Skip API-key/credit account model—not subscription accounts; reasoning UI is model-dependent (**guess**).
2. **LibreChat** — multi-provider chat with model selector and presets. Screens: **Model Selector**, **Presets**, **Endpoints** settings. Copy endpoint/account list and per-chat preset. Skip dense admin setup; keyboard/mobile polish is uncertain (**guess**).
3. **Cursor** — coding conversation with model picker/account menu and keyboard-first editor. Screens: **Chat model dropdown**, **Settings > Models**, **Account menu**. Copy composer model/effort chip and shortcuts. Skip single-account/mobile assumptions; multi-account means sign-out/in (**guess**).
4. **Chatbox/Cherry Studio** — provider list + model dropdown. Screens: **Settings > Model Provider**, chat model selector. Copy grouped providers and type-to-filter. Skip if quota/effort states are shallow (**guess**).

**Fast sequence:** one keyboard shortcut opens a **Route switcher**: account/provider filtered by “has quota” and reset time → type-to-filter, arrows/Enter → model (filtered by account) → reasoning effort → composer shows **“Sending as: Account · Model · Effort”** → send. Persist that route object per conversation so restart restores it. At 390 px, the same chip opens a bottom sheet in the same order with large tap targets.

**Non-obvious idea:** a pre-send **route receipt** plus explicit fallback chain: show account, remaining quota, model, effort, and estimated cost; offer “retry on fallback” rather than silently switching. This makes account identity auditable before send.
