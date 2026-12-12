# Round-1 seat answers, verbatim (r49, 2026-12-06)

The neutral prompts (ask-rephrased round 1: no notrecode names, screens or code) and each seat's answer as it came, before any critique. Seats through the official CLIs: GPT 6.2 Sol (`codex exec -s read-only`), Claude Opus 5.5 (`claude -p`), DeepSeek 4.1 Flash (OpenCode Go API, `flash-seat.sh`). Used by [code-comments-2026-12-06.md](code-comments-2026-12-06.md), [comment-popover-2026-12-06.md](comment-popover-2026-12-06.md) and [chat-typography-2026-12-06.md](chat-typography-2026-12-06.md).

## 1. Comments on code lines, sent as one message

### Prompt

```text
Answer from knowledge only; do not run commands or edit files. Keep it under 400 words.

A developer works with an AI coding agent in a web app. Next to the chat there is a file viewer showing either a plain file (with line numbers) or a diff of what the agent changed. The developer reads the code and wants to point at specific lines: "rename this", "this loop is wrong", "why this?". Today they must copy paths and line numbers by hand into the chat. They want to select one line or a range, write a short remark, collect several remarks while reading (across files), then send them all at once as one message to the agent's conversation (an existing one they choose, or a new one), with file:line references and the quoted code, so the agent can act on each. Must work on desktop and on a 390px phone (touch, 44px targets), and keyboard-only. Sending stays the person's decision.

1. Which 2-4 products solve this best (code review comments, "add to chat" from an editor, etc.)? Why?
2. What exactly to copy from each (gutter affordance, selection range, inline comment box, draft list/badge, submit step), what to skip.
3. Step by step, how to make this good.
4. One idea we would not think of.
```

### GPT 6.2 Sol

```markdown
OUGABOUGA

## SHOWCASE

### 1. What to borrow

1. **GitHub pull requests** handle batching best. Copy the gutter `+`, multiline anchors, pending comments across files, and one **Submit review** action. Skip approval verdicts and immediate single-comment submission.
2. **Cursor** makes selected code easy to carry into chat. Copy **Add to Chat** and the compact code attachment. Skip using the active chat composer as the place to collect drafts.
3. **Google Docs on mobile** makes range adjustment familiar. Copy adjustable selection endpoints and a separate **Comment** action. Skip threaded replies and mentions.

### 2. Build the flow

1. **Select on desktop.** Show `+` on gutter hover and keyboard focus. Click for one line or drag in the gutter for a range. With the gutter focused, arrows move, Shift+arrows extend, and Enter opens the remark. Announce the selected range to screen readers.
2. **Select on a 390px phone.** Use a unified diff and a visible **Select lines** button. In selection mode, give each line a tap target at least 44 × 44 CSS pixels. Tap one line and choose **Comment**, or tap a second line to extend the range.
3. **Write and save.** Open an inline box on desktop and a bottom sheet on phone. **Save draft** captures the remark, exact code, file path, revision, and line range. Use old-side references for deleted lines and new-side references for added lines. Return keyboard focus to the selected line.
4. **Review the batch.** Keep **Drafts (N)** visible across files and preserve drafts on reload. Each entry can jump to its code, be edited, or be removed.
5. **Choose and send.** Pick an existing conversation or **New conversation**. Preview one message with numbered remarks, references like `src/parser.ts:42–48`, and fenced code quotes. Only **Send** posts it. Keep drafts until the send succeeds, and reuse the same send ID on retry.

### 3. One extra

**Show when the code moved while you were reading.** If the captured snippet has one exact match in the latest revision, offer to update its line reference. If it changed or appears in several places, keep the original quote and let the reader choose a new anchor.
```

### Claude Opus 5.5

```markdown
OUGABOUGA

**SHOWCASE**

**1. Products to copy**

1. **GitHub PR review.** You click the `+` in the gutter, shift-click to extend to a range, and type in an inline comment box. "Start a review" keeps comments pending and shows a count badge. Nothing is sent until you click "Finish review". This is the closest match to batching remarks and then sending once.
2. **Gerrit drafts.** Drafts are saved on the server and survive a reload. The "Reply" dialog lists every draft, grouped by file, before you send. That gives you a final check of the whole batch.
3. **Cursor / VS Code "Add to chat" (Cmd+L).** You select code and it becomes a chip in the chat input, with the path, line range and quoted code. This is how the remarks should look on the agent's side.
4. **GitHub mobile.** You tap a line, then a bottom sheet opens for the comment. This is the touch pattern.

**2. What to copy and what to skip**

1. Copy:
   1. Gutter `+`. On touch, a tap on the line number selects the line. A second tap sets the end of the range.
   2. Inline box anchored under the last line of the range.
   3. A pending-count badge on the send button.
   4. Gerrit's list grouped by file.
   5. Cursor's chip format: `path:L12-18` plus the quoted code.
2. Skip:
   1. Threads, resolve and approve/request-changes states.
   2. Hover-only gutter icons, since touch has no hover.
   3. Drag-to-select on touch, because it fights scrolling.
   4. Markdown preview tabs.

**3. Steps**

1. Selection model: `{path, side: old|new, start, end, quotedText, revisionId}`. Keep `side`, because diff lines need it.
2. Keyboard:
   1. `j`/`k` move between lines and `Shift+j/k` extend the range.
   2. `c` opens the comment box and `Cmd+Enter` adds the remark.
   3. `Esc` cancels and puts focus back on the line.
   4. Make the gutter a roving-tabindex grid.
3. Phone (390px):
   1. Line-number column at least 44px wide, used as the tap target.
   2. The selected range gets a sticky "Comment" button.
   3. The comment box opens as a bottom sheet and stays above the keyboard.
   4. Long lines scroll sideways inside the code, never the whole page.
4. Drafts:
   1. Store them per workspace in local storage so they survive a reload.
   2. Show a pin marker in the gutter on each line that has a remark, and let the user tap it to edit or delete.
5. Send tray. The badge opens one panel with three parts:
   1. The remarks grouped by file, in a list you can reorder.
   2. A picker for the target conversation (an existing one or a new one).
   3. An optional overall note.

   One button sends everything, and nothing is ever sent automatically.

6. Message format: a numbered list, one item per remark: `path:L12-18 (new)`, a fenced quote of the code, then the remark. Numbers let the agent reply "1 done, 2 question".
7. Announce changes through an `aria-live` region ("3 remarks pending"). Return focus to the line after an add.

**4. Idea you would not think of**

**Anchor each remark to its content, not only to line numbers.** Store the quoted text and its revision. If the agent edits the file before you send, find the snippet again. Move the remark if it is found; if not, mark it `stale` in the tray. When a remark points at a line the agent wrote, add which turn made it ("you wrote this in turn 7"). The agent then knows the remark is a fix to its own change, not to old code.

**FEEDBACK NEEDED**

1. Should drafts sync across devices (server storage), or stay on one device (local storage)? Syncing lets you read on the phone and send from the desktop.
```

### DeepSeek 4.1 Flash

```markdown
1. **Products:**

- **GitHub PR review**: best batch workflow—range comments, pending review, submit all.
- **VS Code Copilot Chat “Add to Chat”**: best editor-native selection→context chips and keyboard use.
- **Cursor “Add to Chat”**: best multi-file selection chips plus chat composition.
- **Graphite/Reviewable**: best fast review queue with draft comments and count badges.  
  Why: each separates collecting remarks from explicitly sending them.

2. **Copy / skip:**

- **GitHub:** copy gutter `+`, drag range, inline comment anchored to `file:line`, “Start a review,” pending badge, “Finish review.” Skip approvals, thread resolution, noisy diff controls.
- **Copilot Chat:** copy selected range as a context chip showing `file:line`, keyboard “Add to Chat,” draft chat. Skip auto-send/editor-only commands.
- **Cursor:** copy “Add to Chat” selection and `@file:line` chips. Skip hidden gesture-only affordances.
- **Graphite/Reviewable:** copy draft list, count badge, edit/delete, batch submit. Skip merge/review-status UI.

3. **Build steps:**

- Define anchor model: path, diff side, start/end line, quoted text/hash. Handle removed lines.
- Desktop: click line number to select; Shift-click/Shift+↑↓ to extend; focus gutter, Enter opens composer. Show gutter affordance on hover **and focus**.
- Composer: compact, anchored, shows `file:line-range` and quoted code; text field; primary action **Add to draft**, never Send. Use 44px targets.
- Mobile: tap line number to select, drag handles/tap again for range; bottom-sheet composer; sticky draft tray; no hover-only controls.
- Draft tray: badge count, grouped by file, edit/delete, keyboard reachable, persists across files.
- Submit: preview assembled message; choose existing or new conversation; format as path:line range, fenced quote, remark; explicit **Send**.
- Validate plain files, diffs, 390px, touch, and keyboard-only.

4. **Unexpected idea:** include a machine-readable appendix beside the human-readable message—JSON comments with `{file, side, startLine, endLine, quote, remark}`—so the agent can act reliably per comment and the UI can later track resolved/unresolved annotations.
```

## 2. An anchored comment card on a chat message

### Prompt

```text
Answer from knowledge only; do not run commands or edit files. Keep it under 400 words.

In a team chat with an AI agent, every message has a small "comment" button. Pressing it opens a small floating card to discuss that one message with other people (the agent never reads these comments). The card must show which message it is about, the existing discussion (replies, resolve), and let the person write a new comment. Many messages have no comments yet, so the empty case is the most common. It must say once that only people (not the agent) see these comments. Works on desktop (popover anchored to the button) and on a 390px phone (sheet), keyboard-only, Enter sends.
Users find the card awkward today: too much chrome for an empty discussion, a big empty text box, the "who sees it" note feels misplaced.

1. Which 2-4 products do anchored comment cards best (Slack threads, Linear, Notion, Figma, Google Docs...)? Why?
2. What exactly to copy from each (header/quote treatment, empty state wording, input size/growth, send affordance, visibility note, sizes in px), what to skip.
3. Step by step, how to make this good.
4. One idea we would not think of.
```

### GPT 6.2 Sol

```markdown
OUGABOUGA

**SHOWCASE**

1. **Figma.** A pin makes the target obvious, and the composer is ready immediately. Copy the compact input and trailing send arrow. Skip the dedicated comment mode.
2. **Google Docs.** The text highlight connects the discussion to its source. Highlight the parent message while the card is open, and borrow the single **Resolve** action. Skip the margin rail.
3. **Notion.** Inline comments make starting a discussion feel like one action. Copy the prompt-only opening. Use **Add a comment…** inside the composer. Skip the separate **No comments yet** message.

⚠ Product patterns from recollection. Dimensions are proposed.

**Build it in this order**

4. **Show the source.** Use the author and a two-line message excerpt as the header. On desktop, anchor a **344 px** card **8 px** from the button with **12 px** padding. On a **390 px** phone, use a bottom sheet with **16 px** side padding and **44 px** touch targets.
5. **Make empty feel ready.** Put a **40 px** single-row composer directly under the excerpt, **44 px** on touch. Let it grow to four lines, then scroll internally. Keep the **Send comment** arrow visible and disabled when blank. Put one **12 px** line beneath the composer reading “Only people in this chat can see comments.”
6. **Let the discussion grow.** After the first send, show replies between the excerpt and composer. Change the prompt to **Reply…**. Keep the composer above the phone keyboard and let the reply list scroll independently. Show **Resolve** once a thread exists, then **Reopen** alongside the resolved history.
7. **Finish the keyboard path.** Focus the composer for an empty discussion and the header for an existing one. Enter sends, Shift+Enter adds a line break, and Enter during IME composition confirms the text. Keep focus inside the modal sheet. Escape and the labeled **Close** button dismiss the card and return focus to its trigger.
8. **One extra idea.** Put a private dot on the comment button when someone closes it with an unsent draft. Give the button the accessible label **Resume comment** and restore the draft and caret on reopen.
```

### Claude Opus 5.5

```markdown
OUGABOUGA

## SHOWCASE

### A. Products to copy (from memory, not checked)

1. **Figma comments.** Closest match: a card pinned to one spot, and when nobody has commented yet it is little more than an avatar and a one-line input.
2. **Google Docs.** Best at showing what the comment is about: a quoted snippet, then the thread, then resolve.
3. **Linear.** Best input: starts small, grows with the text, and the send button is quiet.
4. **Slack threads.** Use only for how the original message is shown at the top. Skip the side panel and the "also send to channel" option.

### B. What to copy and what to skip

1. **Header.** No "Comments" title bar. Show the quote first: 2px left border, muted text, 2 lines max with "…", author and time on one small line. Desktop close: Esc or click outside. Phone: drag handle only.
2. **Empty state.** No picture, no "No comments yet". An empty card is just the quote and the input.
3. **Input.** One line, about 36px tall, growing to about 5 lines, then it scrolls. Placeholder: "Comment for teammates…". Put the focus there when the card opens.
4. **Send.** Small arrow inside the input on the right, greyed out until there is text. Enter sends, Shift+Enter adds a new line.
5. **Who sees it.** Show it once, as a small eye-off icon plus "Agent can't see" next to the send arrow. Don't use a banner. With no comments yet, the placeholder can carry it: "Comment for teammates — agent won't see".
6. **Thread.** Like Google Docs: avatar 20px, name and time on one line, a ✓ resolve button at top right that shows on hover or focus. Resolved threads fold into a "1 resolved" row.
7. **Sizes (rough).** Desktop: 320px wide, max 420px tall, 8px corners, 12px padding. Phone: sheet as tall as its content, max 85% of the screen, sits above the keyboard.
8. **Skip:** emoji reactions, formatting toolbar, Slack's side panel, Figma's pin dragging.

### C. Steps

1. Take out the title bar, the empty-state text and the multi-line text box.
2. Lay the card out as: quote → thread (only if there is one) → input row with the note.
3. Keyboard: the button opens the card with focus in the input. Enter sends, Esc closes and keeps the draft, and focus goes back to the button. Tab order: thread, then resolve, then input.
4. Phone: the same component shown as a bottom sheet, with the input fixed to the bottom above the keyboard.
5. Show the comment count on the message's button ("💬 2"), so people know there is a thread before they open it.
6. Test with a screen reader: the card is a dialog labelled with the quote, and new replies are announced.

### D. The idea you might not think of

If someone types `@agent` (or the agent's name) in a comment, the agent will never see it. Catch that and show one line: "Agent can't read this — **Ask in chat**". That button posts the text as a reply in the main chat, quoting the message. It turns the "who sees it" rule into something people learn while using it, not a note they skip.

## FEEDBACK NEEDED

1. Should a draft survive a page reload (saved per message), or only while the page stays open?
2. Is resolve allowed for anyone, or only the person who started the thread?
```

### DeepSeek 4.1 Flash

```markdown
1. **Best products:** Google Docs (single-message quote + thread + resolve), Slack (compact thread header and growing composer), Linear (low-chrome keyboard-first UI), Figma (mobile sheet). Skip Notion: too page-like.

2. **Copy / skip:**

- **Google Docs:** 2-line quoted message at top, muted background, 1px divider; “Resolve” in overflow. Empty: “No comments yet” + “Start the discussion.” Skip document toolbar.
- **Slack:** header “Thread” with quoted parent; composer starts ~36–40px tall, grows to ~120px; Enter sends, Shift+Enter newline; send icon appears when text exists. Skip reactions, edit, reply counts.
- **Linear:** 320–360px desktop popover, 8px radius, 12px padding; 32–36px input; quiet send button. Skip status chips.
- **Figma:** 390px mobile sheet at 60–70vh, 16px padding, drag handle, composer focused. Skip heavy toolbar.

Visibility note: one 12px footer line: **“Only people can see these comments; the agent cannot.”**

3. **Step by step:**

- Anatomy: header “Comment on message”; 2-line quote snippet; thread/resolve in overflow; composer; footer note.
- Make empty the default: quote + tiny “No comments yet — start the discussion” + one-line composer “Add a comment…”. No thread header, no big box.
- Input: 36px min height, auto-grow to 120px; send appears/enables on text. Enter sends; Shift+Enter newline; Esc closes.
- Desktop: 340px wide, max-height 420px, 8px anchor gap, 12px padding, subtle shadow.
- Mobile 390px: bottom sheet, 100% width, max-height 70vh, 16px padding, safe-area, focus opens keyboard.
- Keyboard: open focuses composer; Tab order quote → thread → composer → send → resolve. Announce “Comment card for message…”.
- Existing threads: replies at 12px/16px type; resolve at bottom, not top chrome.

4. **Idea:** Pressing C on a focused message opens a **one-line “whisper” composer** with the quoted text collapsed into a chip; the full card appears only after the first keystroke. Empty discussions stay nearly invisible.
```

## 3. Chat Markdown typography

### Prompt

```text
Answer from knowledge only; do not run commands or edit files. Keep it under 350 words.

A developer tool's chat shows long AI agent replies in Markdown: paragraphs, bullet lists, inline code, bold lead-ins like "Change:" or "Verified", small headings, links. Users say the reply text "looks a bit weird" compared to a sibling app. In a dense developer chat UI (sidebar + panels, 13-15px base text), what are the typography values the best products use (ChatGPT, Claude.ai, Linear, GitHub comments, Slack, VS Code chat): font family, size, line-height, paragraph spacing, list indent and item spacing, inline code chip (font size relative to text, padding, radius, background), heading sizes/weights, bold weight, link colour/underline? Give concrete numbers and which product you'd copy for a dev chat, and the 3 most common mistakes that make chat Markdown look "off".
```

### GPT 6.2 Sol

```markdown
OUGABOUGA

**SHOWCASE**

1. ⚠ **Approximate desktop benchmarks**. Values are font size / line height in px.

   | Product         | Reply font                | Size / line height |
   | --------------- | ------------------------- | ------------------ |
   | ChatGPT         | OpenAI Sans / system sans | 16 / 24–28         |
   | Claude.ai       | Anthropic Serif           | 16 / 26            |
   | Linear          | Inter                     | 13–14 / 20–22      |
   | GitHub comments | System sans               | 14–16 / 21–24      |
   | Slack           | Lato                      | 15 / 22            |
   | VS Code chat    | System sans               | 13 / 19–20         |

   GitHub’s Markdown stylesheet uses 16px block spacing, a `2em` list indent, and `.25em` item gaps. Inline code is `85%` with `.2em .4em` padding, a 6px radius, and muted neutral fill. H1–H3 are `2em`, `1.5em`, and `1.25em`. Headings and bold use 600. Accent links underline on hover.

2. **Copy GitHub comments at VS Code density.**

   1. **Body** — Match the sibling app’s font, with `system-ui, sans-serif` as fallback. Use **14px / 21px** and **8px** between paragraphs.
   2. **Lists** — **21px** indent and **2px** between items. Align wrapped lines with the item text.
   3. **Inline code** — `ui-monospace, SFMono-Regular, Consolas, monospace` at **`0.9em`** (12.6px), **`1px 4px`** padding, and **4px** radius. Fill with black at 6% opacity in light mode or white at 10% in dark mode.
   4. **Headings and bold** — H1 **18/25**, H2 **16/23**, H3 and below **14/21**. Use **600** for headings and bold, with **12px** above headings and **4px** below.
   5. **Links** — **`#0969da`** light, **`#58a6ff`** dark. Use a persistent **1px underline** with **2px** offset in prose.

3. **Three common mistakes**

   1. **Default Markdown spacing.** A 40px list indent eats sidebar width. Paragraph margins inside bullets make list spacing uneven.
   2. **Full-size, padded code chips.** Tall chips can stretch individual lines and make a paragraph look uneven.
   3. **Oversized headings and heavy bold.** When every lead-in looks like a heading, the reply becomes harder to scan.
```

### Claude Opus 5.5

````markdown
OUGABOUGA. Numbers from memory. Check each against devtools before you copy it.

## SHOWCASE

**A. Reference values (approximate)**

1. ⚠ **GitHub comments:** system font stack, 14px, line-height 1.5. Paragraph and list margin 0 0 16px. List `padding-left: 2em`, `li + li { margin-top: .25em }`. Inline code 85%, `padding: .2em .4em`, radius 6px, bg `rgba(175,184,193,.2)`. Headings weight 600 (h2 1.5em, h3 1.25em). Bold 600. Links `#0969da`, underlined in body text.
2. ⚠ **Slack:** 15px, line-height about 1.47. Inline code about 12px with a red tint, border and radius 3px. Tight paragraphs.
3. ⚠ **VS Code chat:** 13px, line-height about 1.5. Uses `--vscode-editor-font-family` for code. Paragraph gap about 8 to 12px.
4. ⚠ **ChatGPT and Claude.ai:** 16px, line-height 1.6 to 1.75, paragraph gap about 1em. Too airy for a dense panel.
5. ⚠ **Linear:** Inter-like font, 14 to 15px, line-height about 1.6, weights 500 and 600.

**B. Values to copy: GitHub, slightly tightened**

```css
.md {
  font: 14px/1.6 var(--font-sans);
}
.md :is(p, ul, ol, pre, blockquote) {
  margin: 0 0 12px;
}
.md > :first-child {
  margin-top: 0;
}
.md > :last-child {
  margin-bottom: 0;
}
.md :is(ul, ol) {
  padding-left: 1.5em;
}
.md li + li {
  margin-top: 4px;
}
.md li > :is(ul, ol) {
  margin: 4px 0 0;
}
.md code {
  font-size: 0.875em;
  padding: 0.15em 0.35em;
  border-radius: 4px;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.md :is(h1, h2, h3) {
  font-weight: 600;
  margin: 20px 0 8px;
  line-height: 1.3;
}
.md h1 {
  font-size: 1.25em;
}
.md h2 {
  font-size: 1.15em;
}
.md h3 {
  font-size: 1em;
}
.md strong {
  font-weight: 600;
}
.md a {
  color: var(--accent);
  text-decoration: underline;
  text-underline-offset: 2px;
  text-decoration-color: color-mix(in srgb, currentColor 40%, transparent);
}
```

**C. The 3 most common mistakes**

1. **Inline code at the wrong size or too loud.** Monospace at 100% looks bigger than the text around it. A heavy background or border, or line-height that grows the line box, makes it worse. Fix: 0.85 to 0.9em, light tint, no border.
2. **Spacing that doesn't match up.** Browser-default `1em` margins, gaps that aren't cleared on the first and last child, list items spaced differently from paragraphs, and loose (`<p>`-wrapped) list items that suddenly double the gap. Fix: one spacing token and a reset on first and last child.
3. **Headings and bold from document defaults.** An h1 at 2em looks huge in a chat bubble. Bold at 700 next to body text at 400 is too heavy, especially in Inter or SF. Fix: headings at 1 to 1.25em and weight 600, with differences carried by weight rather than size.

Bonus: when the reply font, size or line-height differs from the rest of the UI (for example 15px replies in a 13px app), the replies look pasted in. Inherit the app's tokens.

## FEEDBACK NEEDED

1. Should I check these against the sibling app's real computed styles (font, `line-height`, `code` padding and margins) to find the exact difference? That needs devtools access or the app's CSS.
````

### DeepSeek 4.1 Flash

```markdown
Use **Inter/system-ui/SF/Segoe** for UI; **ui-monospace/SFMono/Consolas** for code. Product fonts: ChatGPT Söhne/system, Claude Styrene/system, Linear Inter, GitHub system, Slack Lato, VS Code system UI.

- **Base/line-height:** ChatGPT/Claude 16px/26–28px; GitHub comments 14px/21px; Slack 15px/22px; Linear 13px/20px; VS Code Chat 13px/19.5px. For dense dev chat: **13–14px / 20–22px**.
- **Paragraph spacing:** Linear/VS Code/Slack **8–10px**; ChatGPT/Claude/GitHub **12–16px**. Dense chat: **8–12px**.
- **Lists:** padding-left **18–24px** (GitHub uses 2em/32px); item gap **2–4px**; nested indent **16–20px**.
- **Inline code chip:** **0.88–0.92em** (11–12px at 13px), padding **1–2px 4px**, radius **3–4px**, neutral bg **6–10%** opacity. GitHub: rgba(175,184,193,.2); Linear: rgba(0,0,0,.06); VS Code uses textCodeBlock bg.
- **Headings:** editorial (ChatGPT/GitHub) h1 **1.5–2em/600**, h2 **1.25–1.5em/600**, h3 **1.1–1.25em/600**. Dense chat: h1 **1.25em/600**, h2 **1.1em/600**, h3 **1em/600**.
- **Bold:** **600**; avoid 700 in dense UI. Slack/GitHub can render 600–700.
- **Links:** accent blue, e.g. GitHub **#0969da**, VS Code **#3794ff**, Linear accent; **no underline default, underline hover** (GitHub often underlines in body).

**Copy Linear** for a dense dev chat: 13px/20px, 8px paragraph gaps, 20px list indent, 2px item gaps, 12px code chips, 600 bold, accent links. Borrow GitHub’s Markdown code-chip contrast/headings if needed.

**3 common mistakes:** (1) 16px/28px editorial spacing inside 13–15px panels; (2) inline code styled like a big padded button or too-high-contrast chip; (3) no spacing hierarchy—equal paragraph/list gaps, excessive indent, 700 bold and underlined links everywhere.
```
