# Web thread UX (DSH parity) evidence

Plan: [plans/work/web-thread-ux.md](../../../../plans/work/web-thread-ux.md). Captured with
`node verification/src/scratch/main.ts shot` on a scratch home (scripted model, no tokens), light scheme, default
theme, seed: default scripted replies plus `mao -p "hello there"`.

| File                           | Viewport | Actions                                    | Expect          |
| ------------------------------ | -------- | ------------------------------------------ | --------------- |
| `composer-empty-desktop.png`   | 1280×800 | none (new-thread page)                     | `New thread`    |
| `composer-thread-desktop.png`  | 1280×800 | `--at /?panel=p1&view=thread&thread=<id>`  | `Scratch reply` |
| `composer-thread-phone.png`    | 390×844  | same                                       | `Scratch reply` |
| `composer-picker-desktop.png`  | 1280×800 | same, `--select '#model-chip'`             | `Scratch reply` |
| `composer-picker-phone.png`    | 390×844  | same                                       | `Scratch reply` |
| `composer-context-desktop.png` | 1280×800 | same, `--select '#context-meter'`          | `Scratch reply` |
| `composer-context-phone.png`   | 390×844  | same                                       | `Scratch reply` |
| `composer-effort-desktop.png`  | 1280×800 | `#model-chip`, then `[data-effort="high"]` | `Scratch reply` |
