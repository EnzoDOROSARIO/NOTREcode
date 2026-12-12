# Vision for blind models (2026-12-07)

Owner, 2026-12-07: "DeepSeek 4.1 Flash (in NOTREcode and as a council seat) can't see images, so it said 'I could not look at
the screenshots'. Make a plugin or something: a dedicated tool for models that can't see, that asks another model that
CAN see (ideally cheap) for a proper visual description or an answer to a question about the image."

## 1. Facts on main (before this change, `jj:skytozyxonsv`)

1. **A per-model vision flag already exists.** `ModelInfo.vision` ([contracts.ts:284](../../plugins/models/src/contracts.ts#L284)),
   set per catalog entry or per provider spec ([provider.ts:246](../../plugins/models/src/provider.ts#L246),
   [provider.ts:435](../../plugins/models/src/provider.ts#L435)). Claude: every model
   ([anthropic.ts:69](../../plugins/models/src/anthropic.ts#L69)); OpenAI spec-wide ([openai.ts:28](../../plugins/models/src/openai.ts#L28));
   DeepSeek `deepseek-flash` only ([deepseek.ts:18](../../plugins/models/src/deepseek.ts#L18)); OpenCode Go `deepseek-v4.1-flash`
   ([opencode-go.ts:17](../../plugins/models/src/opencode-go.ts#L17)); Mistral all but Codestral
   ([mistral.ts:30](../../plugins/models/src/mistral.ts#L30)); OpenRouter only its Claude entry
   ([openrouter.ts:10](../../plugins/models/src/openrouter.ts#L10)). No setting could override it.
2. **How an image reaches a model.** A message attachment is an `AttachmentRef` part; the agent loop carries it as a `Ref`
   ([agent-loop/history.ts:118](../../plugins/agent-loop/src/history.ts#L118)); the artifacts plugin's `prepare` on
   `models.invoke` loads it and turns images and PDFs into `File` parts, inlines text, and attaches the images a tool result
   points at (a screenshot an agent stored) in a user turn after that result
   ([model-attachments.ts:95](../../plugins/artifacts/src/model-attachments.ts#L95), `attachToolArtifacts`).
3. **What a blind model gets.** No silent drop: the provider layer replaces each image/PDF `File` part with
   `[attachment X not shown: <model> cannot read images or PDFs; switch to a model with vision]`
   ([provider.ts:76-84](../../plugins/models/src/provider.ts#L76)). The model is told to switch, never offered a way to see.
4. **External CLI runtimes are blind by transport.** Every image becomes "this runtime reads text only … ask the person to
   describe it" ([agent-runtimes/history.ts:32](../../plugins/agent-runtimes/src/history.ts#L32)), whatever model the CLI runs.
   Those CLIs get notrecode's exposed operations as MCP tools only when the MCP gateway is configured
   ([mcp-gateway.ts:5](../../plugins/agent-runtimes/src/mcp-gateway.ts#L5)).
5. **The reported blind model is not blind.** models.dev lists `opencode-go/deepseek-v4.1-flash` input `[text, image]` (no
   pdf). A live probe (OpenCode Go chat completions, one 1440×900 screenshot, `image_url` data URI) answered its heading
   "AI accounts" correctly. The council seat said "I could not look" because `briefs/flash-seat.sh` sent the prompt as
   text only. In a notrecode thread on that model, images already reached it as file parts.
6. **Truly blind on a typical install:** DeepSeek V4 Pro, `deepseek-chat`, `deepseek-reasoner`, Codestral, OpenRouter's
   Qwen coder and GLM, and every external CLI runtime turn. Cheap seeing models usually configured: Claude Haiku, GPT
   Luna/Terra, Mistral small, DeepSeek Flash.
7. **Flash at high reasoning cannot describe.** Asked to describe the screenshot with 8 000 output tokens, it spent all of
   them reasoning (`finish_reason: length`, empty content); at `reasoning_effort: low` it answered in 3 000 tokens. Haiku 5.5
   and GPT 6 Luna answered without a reasoning knob (probe 2026-12-07).

## 2. References

| Product                                           | What it does                                                                                      | Verdict                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Z.ai GLM Coding Plan "Vision MCP" _(recall)_      | An MCP server: a text-only GLM model inside Claude Code sends an image and a question to GLM-4.xV | **Copy**: the blind model asks a seeing one through a tool |
| MiniMax `understand_image` MCP _(recall)_         | Image path or URL plus prompt to a vision model, text back                                        | Copy (same shape)                                          |
| OpenClaw `image` tool _(recall, Sol)_             | Image + question to a separately configured vision model                                          | Copy: configured helper model                              |
| LiteLLM `supports_vision()` (certain)             | Capability metadata per model in the price map, plus cost accounting                              | Adapt: we already have `vision`; add an override           |
| models.dev `modalities.input`, OpenRouter         | Input modalities per model                                                                        | Already the source of our catalog                          |
| Continue `capabilities: [image_input]` _(recall)_ | Per-model override of the capability                                                              | Adopt as `models.vision`                                   |
| Cline/Roo `supportsImages`, Aider _(recall)_      | Strip or refuse images for non-vision models; no describer                                        | Skip: that is what main already did                        |
| LangChain/LlamaIndex captioning (certain)         | Eager image→caption for multimodal RAG                                                            | Skip as default (cost on every image); opt-in later        |
| DSH `read_image`                                  | A tool that returns the image itself to a seeing model                                            | Different need (seeing models); kept as `artifacts.get`    |

`~/.references/opencode` and t3code: no vision fallback found (grep for modalities/supportsImages/vision model).

## 3. Council

Seats run through the official CLIs (no subagent slot at this depth): GPT 6.2 Sol (`codex exec -s read-only`), Claude
Opus 5.5 (`claude -p`), DeepSeek 4.1 Flash (`briefs/flash-seat.sh`, OpenCode Go). Round 1 carried only the neutral need;
round 2 carried the facts and the proposed default.

| Seat           | Round 1 (worth building) | Round 2 (the default) |
| -------------- | ------------------------ | --------------------- |
| Claude Opus    | 7/10                     | 8/10                  |
| GPT Sol        | 8/10                     | 8/10                  |
| DeepSeek Flash | 8/10                     | 8/10                  |

### Round 1 prompt

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 350 words, numbered.

Product need (neutral): a coding-agent harness lets a person run many agents on many models: frontier API models, cheap open-weight models, and third-party agent CLIs it drives over a text-only protocol. A person attaches screenshots to a message, a tool produces a screenshot (browser test, UI capture), or a review panel of several models is asked to score UI screenshots. Some models in the mix cannot take image input (text-only models, or a CLI transport that passes text only). Today such a model either says "I could not look at the screenshots" or gets a one-line notice that an image was not shown.

The person wants: a model that cannot see should still be able to work with images, by asking another model that can see (preferably a cheap one) for a faithful description, or an answer to a specific question about the image. Models that can see natively should be unaffected. Constraints: cost must be visible and counted; the helper model must be configurable, with a sensible default from the accounts the person has; no hidden behavior; works on every surface (agent tool, CLI, API); repeated questions about the same image should not be paid twice; the capability must be known per model (from provider metadata, overridable).

Questions:
1. Which 2-4 products or libraries solve this (or close enough to adapt) best? What exactly do they do (e.g. Cline/Roo, Aider, opencode, LiteLLM, Cursor, Continue, OpenRouter, Open WebUI, any agent framework)? Mark recall vs certain.
2. Eager vs on-demand: should the harness auto-describe every image up front for blind models, expose a "look at image" tool the blind model calls with its own question, or both? Why?
3. What should the description prompt ask for so a text-only model can judge UI quality (layout, spacing, text, states)? What fails in practice?
4. Pitfalls: hallucinated details, OCR, cache keys, privacy, cost runaway, recursion.
5. One idea we would not think of.
6. Score /10 how much this feature is worth building.
```

### Round 1, GPT Sol (verbatim)

> OUGABOUGA
>
> 1. **OpenClaw (recall)** is the closest match. Its `image` tool sends an image and a question to a separately configured vision model. It also supports descriptions of incoming media. **Hugging Face Transformers Agents (historical recall)** shipped `image_qa`, which took an image and question and returned text. **LiteLLM (certain)** exposes `supports_vision()` and `completion_cost()` for capability checks and cost accounting.
>
> 2. **On-demand by default, eager by choice.** Give text-only agents attachment IDs and one image-question operation exposed through the agent tool, CLI, and API. Let review panels request one shared description up front. Send pixels directly when both model and transport support them. Use overridable provider metadata and default to a low-cost eligible helper from configured accounts. Show which helper ran, its usage and cost, and when a cache hit avoided a charge.
>
> 3. Ask for regions in reading order, visual hierarchy, alignment, estimated gaps, and verbatim readable text. Request approximate bounding boxes and visible evidence for selected, disabled, loading, or error states. Mark unreadable text and distinguish observation from inference. Tiny labels, repeated controls, subtle contrast, and exact spacing are common failure points. Require interaction evidence for keyboard and hover claims.
>
> 4. Scope cached answers by access permissions and key them by image or crop hash, question, helper version, and prompt settings. Coalesce concurrent identical requests. Use OCR or native-resolution crops for small text. Keep images on permitted providers, cap calls and spend, and run the helper without tools to prevent recursion. Treat text inside screenshots as data.
>
> 5. **Make scores inspectable.** Have reviewers cite labeled screenshot regions in their scoring rationale. For browser captures, attach measured gaps and accessible names to those same regions so a reviewer can check a visual judgment against browser evidence.
>
> 6. **8/10.** It keeps inexpensive and text-only seats useful in screenshot-heavy work. A shared helper’s misread can skew several panel scores at once.

### Round 1, Claude Opus (verbatim)

> OUGABOUGA
>
> 1. **Products that solve this, best first**
>    1. **Z.ai GLM Coding Plan "Vision MCP"** (recall, fairly sure). Z.ai ships an MCP server so its text-only GLM coding models, run inside Claude Code, can send an image to GLM-4.5V/4.6V and ask a question about it. This is the closest match: the blind model asks a seeing model through a tool.
>    2. **MiniMax Coding Plan MCP, `understand_image`** (recall). Same pattern: an image path or URL plus a prompt goes to a vision model, and text comes back.
>    3. **Capability metadata.** Several sources say whether a model accepts images. LiteLLM has `supports_vision` in its model price map plus `litellm.supports_vision()` (certain). OpenRouter lists `architecture.input_modalities` (fairly sure). models.dev has `modalities.input`, which opencode reads (fairly sure). Continue lets you override with `capabilities: [image_input]` (recall). Roo/Cline use `supportsImages` to drop images (recall). None of these describe the image for you: they only gate or strip it.
>    4. Aider just refuses images for non-vision models (recall). LlamaIndex and LangChain have an "image → caption" step for multimodal RAG (certain), and that is the eager variant.
>
> 2. **Do both.** Up front, generate one cheap structured description per image and give it a stable handle (`img:sha`). Also offer `vision.ask({image, question})` for targeted follow-ups. A description alone misses whatever the blind model actually needs. A tool alone means the model never thinks to call it. For review panels, describe each image once and give every blind judge the same text, so their scores compare fairly.
>
> 3. **What the description prompt should ask for**, in order:
>    1. A list of regions.
>    2. All visible text, verbatim, with each uncertain word marked.
>    3. Alignment and grid.
>    4. Relative spacing ("gap A ≈ 2× gap B").
>    5. Truncated text, overflow and overlaps.
>    6. States: focus, hover, disabled, empty, error.
>    7. Contrast.
>    8. Anything that looks broken.
>
>    Ask for observations only, no verdict. What fails in practice: the describer smooths things over ("clean modern UI"), misses misalignments of 2–4 px, invents text, and loses detail when the image is downscaled. Send tiles at full resolution.
>
> 4. **Pitfalls**
>    1. Hallucination: have the describer give a confidence per claim and say "not visible" when it cannot see something.
>    2. Cache key: `sha256(bytes) + describer model + prompt version + normalized question`.
>    3. Privacy: the describer may run at a different provider than the main model. Respect the data policy for each account, and remember screenshots can contain secrets.
>    4. Cost: count every call in the thread's cost total and set a budget per thread.
>    5. Recursion: the describer must see images natively, never gets the tool itself, and calls go one level deep at most.
>
> 5. **An idea you might not have:** when the screenshot comes from your own browser tool, attach the DOM, the accessibility tree and computed boxes too. They give exact text and pixel spacing. The vision describer then only covers what is purely visual, and the blind model can check the describer's claims against that structured data.
>
> 6. **Worth 7/10.** This becomes essential once cheap text-only models, CLI-driven agents or review panels are common in your mix.

### Round 1, DeepSeek Flash (verbatim)

> 1. Best: **LiteLLM** (certain: model capability metadata, cost tracking, routing/fallbacks; no automatic image description), **OpenRouter** (certain: per-model modality/pricing metadata; routing only), **Open WebUI** (recall, not certain: configurable vision model/task model can describe images for text models; close), **LangChain/LlamaIndex** (certain: multimodal content blocks + tools; DIY). Cline/Roo/Continue/Aider are prior art for screenshots/model roles, but I don’t recall a blind-model describe-on-demand fallback.
>
> 2. Both, default on-demand: inject a tiny caption/placeholder (“image attached, 1280x720, use look_at_image”) plus a `look_at_image(question)` tool. Auto-describe only when the surface can’t tool-call or for panel parity. Eager descriptions waste money and answer the wrong question; pure on-demand fails if the model never calls.
>
> 3. Prompt: “Describe only visible evidence; mark uncertain. Give image size; regions and relative positions; spacing/alignment; typography; colors/contrast; verbatim visible text with OCR confidence; component states (disabled/loading/error/focus); clipping/overflow; likely interaction targets. Answer the specific question; say unknown if not visible.” Failures: hallucinated text, OCR errors, ignoring small text, vague aesthetics, missing spatial relations, overclaiming states.
>
> 4. Pitfalls: hallucination/OCR → confidence and observed vs inferred; cache key = image hash + crop + question + helper/model/version + prompt; privacy/PII → consent, allow local helper, redact; cost → show per-call and session totals, budget, rate-limit, cache, cheap default; recursion → helper must be vision-capable, depth=1, no tool access.
>
> 5. Idea: helper returns a compact text/SVG wireframe with bounding boxes and confidence; or describe screenshot diffs against a baseline so review focuses on changed UI.
>
> 6. **8/10**: high leverage for heterogeneous-model harnesses and screenshot-heavy work; not core, but strong differentiator if cost/cache/privacy are handled.

### Round 2 prompt

```text
Answer from knowledge only; do not run commands or edit files. Answer in at most 300 words, numbered. Round 2 of a review: below are facts we verified and our proposed default. Say what you would change in this default, what in your own round-1 answer you now drop, and score the default /10.

Verified facts (harness "H"):
F1. Per-model `vision: boolean` already exists in H's catalog and model list; when false, an image reaching the provider layer becomes a one-line text notice ("not shown: model cannot read images; switch model"). No silent drop.
F2. The reported blind model, DeepSeek 4.1 Flash, actually DOES read images: models.dev lists input [text,image] (no pdf), and a live API probe with a screenshot answered its heading correctly. It said "I could not look at the screenshots" only because the review-panel script sends text only.
F3. Truly blind today: DeepSeek V4 Pro / chat / reasoner, Codestral, GLM, Qwen-coder; and every third-party CLI runtime H drives over a text protocol (each image becomes a notice "this runtime reads text only"). Those CLIs do get H's operations as MCP tools.
F4. A cheap vision model is usually configured: Claude Haiku, GPT Luna/Terra, Mistral small, DeepSeek Flash itself.

Proposed default:
D1. One operation `vision.look {image: path | artifact id, question?}` -> {text, model, cached, cost}. Exposed as agent tool, MCP tool, CLI command, API. Runs on `vision.model` setting; default = cheapest available model with vision, shown in settings and in every result. Helper call has no tools (no recursion). Cache key sha256(bytes)+model+prompt version+normalized question; cost counted in the usage ledger even on the helper; cache hits report cost 0.
D2. The agent loop offers `look` only to agents whose model lacks vision (or runs in a text-only CLI runtime), and replaces each image notice with "[image X: call vision.look with artifact id Y and your question]". No eager auto-description by default (opt-in setting `vision.describeAttachments`).
D3. Description prompt: observations only, no verdict; regions in reading order; verbatim text with unreadable marked; alignment and relative spacing; states; truncation/overlap; "not visible" when unsure.
D4. `vision` flag overridable per model in settings (`models.vision: {"provider/model": true|false}`).
D5. Review-panel script: `--image <png>` sends the image natively to a seat that can see (Flash), and falls back to `vision.look` text when the seat cannot, so every judge of a panel either sees pixels or the same shared description.
D6. Out of scope now: DOM/accessibility tree attachment for browser captures, crops/tiling, bounding boxes.
```

### Round 2, GPT Sol (verbatim)

> OUGABOUGA
>
> **SHOWCASE**
>
> 1. → **D2 and D4.** Use one image-delivery check across the agent loop, MCP, and review runner. Overrides change catalog metadata. Text-only transports still need the helper. If no eligible helper exists, show the model-switch hint.
>
> 2. → **D1.** Resolve paths and artifact IDs under the caller’s permissions. Apply attachment-sharing rules before forwarding to the helper. Pick the cheapest permitted route that accepts the image, using estimated image cost. Scope cache entries to the authorized workspace, include the resolved model revision when available, and charge helper usage to the calling run.
>
> 3. → **D3.** Limit observations to the supplied frame. Quote instructions visible in the image as screenshot text. Mark interaction states that the frame cannot establish as unobserved.
>
> 4. → **D5.** Give text-only seats one shared, labeled description. Count only seats that received pixels in the visual median and report how many qualified. Description-only seats can still review transcribed copy. Verify Flash’s native path through the review runner itself.
>
> 5. ⚠ **Round 1.** My earlier wording is unavailable here. I’d drop any claim that Flash is blind or H silently drops images, any proposal for a second catalog flag, and eager descriptions as the default. F1–F2 settle the capability and delivery questions.
>
> 6. **8/10 as written.** On-demand help keeps spending tied to use. The main changes are explicit helper permissions and a visual score grounded in pixel access.

### Round 2, Claude Opus (verbatim)

> OUGABOUGA. Me not have round-1 text here. Answer below judge default as it stand.
>
> 1. **Default model choice (D1).** Cheapest with vision is often weakest at reading small UI text. Better rule: cheapest vision model that passed a one-time probe screenshot (read heading + button label). Show probe result in settings.
> 2. **Data crossing provider (D1).** Image of thread on Claude account may go to other provider's helper. Default should prefer same provider/account. Crossing to another provider is a setting, and each result names which provider saw image.
> 3. **Who may look (D1).** `artifact id` must resolve only inside caller's thread/workspace. `path` must stay inside sandbox roots, no traversal. Read-only query, yes, but leak risk real.
> 4. **Cache key (D1).** Add resize/detail params and max dimension. Downscale before send, record original size in result.
> 5. **Capability key (D4).** Vision is per runtime+model, not model alone: same Flash via text CLI is blind. Key override by `runtime/provider/model`. Show resolved capability in model list.
> 6. **Notice text (D2).** Add dimensions + source ("screenshot of /settings, 1280×800"). Then blind agent ask better question. If `vision.model` unset or down, notice names one fix command.
> 7. **Prompt (D3).** Answer question first, then full observations. Cap length. Keep no-verdict rule.
> 8. **Panel (D5).** Mixed modality may bias scores. Every seat verdict records "saw pixels" or "saw description". Add regression test: script with `--image` + vision seat sends image part. F2 bug was exactly this, so test must fail on today's text-only script.
> 9. **Out of scope (D6).** Agree. But `question` lets helper focus. Crop is cheap follow-up, list in deferred.
> 10. **Drop from mine.** Any claim that Flash is blind, and any idea built on that (switch judge model, eager auto-description by default). F2 kill both. Opt-in `describeAttachments` enough.
> 11. **Score: 8/10.** Shape right: one operation, every channel, no recursion, honest notice, cost visible. Lose points on cross-provider privacy default, model-only capability key, and missing regression test for F2 bug.

### Round 2, DeepSeek Flash (verbatim)

> 1. Change D2: do not gate `vision.look` only on the model’s `vision` flag. Effective vision must be model capability **and** runtime/transport capability. F2 shows the false “can’t see images” notice came from a text-only panel script, not the model. Offer `look` whenever an image artifact/notice exists, while preferring native images when effective vision is true.
>
> 2. Change D4: a text-only CLI runtime must force effective `vision=false` and override any per-model override. User overrides should be able to downgrade, but not make a text-only transport carry pixels. Keep per-model overrides for H-managed providers, with runtime precedence documented.
>
> 3. Change D1’s default selection: “cheapest available vision model” is too loose. Default to configured `vision.model`; otherwise cheapest among **verified image-capable** models, not merely catalog `vision: true`. Show the chosen model in results/settings; if none verified, fail clearly rather than silently fall back to text. Keep cache key, no-tools helper, ledger, and zero-cost cache hits.
>
> 4. Change D5 slightly: fix the review-panel script first so Flash actually receives native images; use shared `vision.look` description only when the seat’s effective vision is false, and record which path was used.
>
> 5. I would drop from my round-1 answer: (a) treating the “not shown” notice as proof DeepSeek 4.1 Flash is blind; (b) recommending eager auto-description by default; (c) routing native images based on the model `vision` flag alone. F2 invalidates those assumptions. D3 and D6 remain fine.
>
> Score: 8/10.

### Verdict

1. All three: on-demand tool by default, eager description opt-in; one operation on every channel; helper without tools;
   cost counted; cache by image hash, model, prompt version and question.
2. All three dropped "Flash is blind" after F2; the real fix for the panel is sending pixels.
3. Flash and Opus: capability is model **and** transport. Built: the native loop gates on the model flag, the external
   CLI runtimes (text-only transport) are always pointed at the tool.
4. Sol: a panel's visual median counts only seats that saw pixels. Built: `flash-seat.sh` writes `<out>.saw`.
5. Disagreement kept: Opus wants same-provider helper by default (privacy); Sol wants permission-scoped caches; Flash and
   Opus want a probe-verified helper. Deferred, see below.

## 4. What was built

1. `@notrecode/vision` (built-in, on by default, spends nothing on its own): `vision.look { image, question?, model? }` →
   `{ text, model, image, cached, costMicros }`, exposed (agent tool `vision_look`, MCP, `notre vision look`, palette).
   Helper: `model`, else `vision.model`, else `models.recommend { vision: true }`; reasoning effort low by default.
   Paths go through `artifacts.put`, so agents stay in the workspace and remote callers are refused. In-memory LRU cache.
2. An `around` on `models.invoke` removes `vision_look` from every agent request to a model with vision; `vision.look`
   joins the optional default agent tools.
3. The artifacts resolver turns each image for a blind model into
   `[image X not shown: <model> cannot read images; call vision_look with image "<artifact id>" and your question …]`
   when the plugin is loaded (else the old "switch model" notice). External runtimes name `vision_look` with the URI.
4. `models.vision` overrides the catalog per model id; `models.recommend { vision: true }` considers only seeing models.
5. `briefs/flash-seat.sh --image <png>` sends pixels to Flash; `--describe` inlines a `vision.look` description (or the
   same prompt through the API when no server has the plugin), and `<out>.saw` records which.

## 5. Deferred

1. Probe-verified helper choice (a one-time screenshot test before a model may be the default describer).
2. Same-provider or same-account helper by default, and a per-account rule for images crossing providers.
3. Crops and tiles for small text; DOM and accessibility tree beside browser screenshots.
4. A persistent (SQLite) cache shared across restarts, and coalescing concurrent identical looks.
5. PDF capability split from image capability (Flash reads images, not PDFs; main still sends it PDFs).
