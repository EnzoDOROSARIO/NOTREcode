---
work: plan
id: dnm4k7q2
workstream: rcjhw814
short: Draft names
audience: internal
---

# Words in a draft become real references while you type

The owner pointed at a video (asks `^p8ysdm5p`, `^5dksnwb2`, `^qyvz0bkh`, 2026-12-27): "make the side panel have 24px
padding" marks "side panel", a drawer joined to the message box asks "Are you talking about the Right panel?" with its
picture, and Yes turns the words into a reference. It replaces the direction of "Read your draft" (ask00068, unlanded on
`keep/read-your-draft-reading-model`): words are grounded before sending, not commented on by a model.

`DECIDED` (owner, 2026-12-27, visual review `125be76d`): Good on all six pictures of the prototype; build it as shown.

- [x] A clickable prototype on invented data, desktop, phone and dark ^dnpr27kq
- [x] Proof that an app's parts and values can be indexed: works for a React dev server with nothing changed in the app, and for our own UI; a production build loses files and most names; other frameworks unknown ^dnpx27kq
- [ ] The matcher and its precision sets as a test, no UI ^dnmt27kq
- [ ] Files and threads with the drawer and the setting, after zen (PR 151) is on main ^dnft27kq
- [ ] Parts by name and file, read from the source of a React project or ours ^dnps27kq
- [ ] A part's picture, padding and scale from the app's dev page, when it is open in a browser we control ^dnpv27kq

The three asks stay open until parts and values work.

## Fixed rules

1. Typing makes no request and calls no model. A test holds it.
2. Enter always sends, the caret stays in the text, and Escape silences the phrase.
3. At most two questions per message. Words nobody confirmed go out as plain words.
4. One setting with three values: ask by itself (default), only when I press, off. Off loads no list.
5. The drawer and the matcher load only when the message box is used. Budgets are not raised.
6. The time per letter is measured in a phone-sized browser on the fleet with 200 threads and 20,000 files.

## What the proof found

| | React app (shadcn-admin, Vite, React 19) | Our web UI |
| --- | --- | --- |
| Own parts with a usable name | 141 of 159 | all of about 73 |
| Right file, 10 random parts by hand | 10 of 10 | 10 of 10 |
| Padding matched to a step of the app's scale | 228 of 236 | 42 of 49 |
| First index of a page | 0.65 to 0.9 s | 0.19 s |

A page knows only what is open, so names and files come from the source and the page adds picture and values. Reuse:
`page.pick` and the source stamps of our Vite plugin; `bippy` (MIT) reads React's own debug data.
