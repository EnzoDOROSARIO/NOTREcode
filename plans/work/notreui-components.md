---
work: plan
id: x7qa2m9p
workstream: rcjhw814
short: NOTREui reports
audience: internal
---

# Which agent reports need a component?

**Runs and Changes first.** A reader often needs one exact identifier from a report. A generic List can do this with a copy action, but the writer must supply the identifier twice. Both new components accept rows of quoted label, reference and optional detail. One shared drawing uses the existing UI kit Copy button. It copies the full reference alone, never runs a command or navigates to a guessed destination.

## Evidence on 2026-12-27

A read-only sample of agent messages, without tool payloads, other authors and fenced examples, was counted by syntax. Among the messages with a card comment, Card came first, then Metrics and Metric, Table, Badge and Progress; Text and Stack were rare. These are syntax matches, not proof of successful rendering.

The original prompt in plugins/notreui/src/instructions.ts demonstrates the first six names together. It mentions LineChart separately and requires a skill lookup and validation for other components. This is a plausible discovery cost, not causal evidence. List, Timeline, Gallery, Comparison, Checklist and Steps already have drawings. Teach existing shapes before adding more.

The need is how often the syntax appeared in messages without a card, in words; one message can count for several rows. Order weights usefulness beyond the existing catalog. Only the first two add prompt text, about 25 tokens together by character count, model dependent.

| Need | How often | Choice | Added prompt tokens |
| --- | --- | --- | ---: |
| Multiple run or thread references | most often | New Runs with copy per ID | ~13 |
| Multiple file or revision lines | often | New Changes with copy per path or SHA | ~12 |
| Two distinct clock times | often | Timeline and Event already order entries | 0 |
| Two different byte sizes | sometimes | LineChart for timed samples, Comparison for pairs | 0 |
| Decision or comparison tables | sometimes | Table already supports badges | 0 |
| Multiple command → verdict lines | rarely | Table or Runs when an ID exists | 0 |
| Markdown checkboxes | not seen | Steps for reports, Checklist for editable state | 0 |
| Inline Markdown pictures | not seen | Gallery for images, questions for review | 0 |

IDs are distinct 16-digit hex strings or UUIDs. File lines contain a path ending in ts, md, json or css, or a 12-digit hex revision. Clock times can be durations, tables can serve other purposes and IDs can refer to unrelated objects. "Not seen" covers only the literal syntax in this sample.

## References and follow-up

[Vercel Task](https://elements.ai-sdk.dev/components/task) groups work under a label. [assistant-ui ToolFallback](https://www.assistant-ui.com/elements/tool-fallback) separates tool status from details. [Thesys C1](https://docs.thesys.dev/legacy/library) offers a component library for structured responses. [Slack context blocks](https://docs.slack.dev/reference/block-kit/blocks/context-block/) keep metadata compact. Keep visible results and quiet identifiers together, with a specific accessible copy label.

- [ ] “handover open” for Runs and Changes. The orchestrator deferred static checks to the combined pass. Inspected all 12 desktop and phone captures in `.tmp/notreui/2026-12-27/compact/review/` (run 3471092f65a3d486). The comparison page is `compact/index.html`. The orchestrator opens the owner review. Drawing and aggregate-only scripts in `.tmp/notreui/2026-12-27/`. ^v4n7x2aq
