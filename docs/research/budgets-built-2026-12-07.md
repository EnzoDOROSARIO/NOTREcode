# Budgets, built (r85 forms round, 2026-12-07)

The owner called Settings › Budgets "HORRIBLE": an array of budgets that each opened a 15-field form, empty inputs with red
borders, raw metric names ("Cost micros"), and a validation sentence floating above the form. The list had already
been rebuilt by the time of this round; the form is what this note covers. The design and its references are in
[settings-forms-2026-12-07.md](settings-forms-2026-12-07.md) (§ Budgets).

## Decision (owner, 2026-12-07)

The three-question form: what to limit, where, and how much per how often.

## What the form is now

| Before                                                        | Now                                                                                       | Reference                         |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------- |
| Four labelled selects (Counts, Window, For) + Limit + Name     | Three segmented rows: Limit (Spend / Tokens / Model calls), Over (Each day…), For (who)  | Vercel budget scope first         |
| `Limit (USD)` as a bare number, micro-dollars in the payload  | `$` inside the field, typed dollars → micro-dollars, `inputmode=decimal`                  | OpenAI monthly limit, Stripe money |
| "Give the budget a limit above zero." in the page alert       | One line under the amount, only after something was typed wrong; Save off before that    | linear.app/docs/settings          |
| Save at the foot beside Cancel                                | `Pin` next to the amount, disabled (grey, not shorter) until the sentence is true         | GitHub Dependabot alert actions   |
| Name field always shown; `spend-month` placeholder            | "Name this budget…" folded away; the form names the budget itself                        | Vercel (auto-named budgets)       |
| No statement of what is being created                         | One sentence under the fields: `Spend at most $25 each month for the installation.`        | AWS Billing review step           |
| No thresholds visible                                         | `Warn at 80% ($20), stop runs at 100% ($25).` under the sentence                          | Vercel 50/75/100 notifications    |

The sentence is the gate: `canSave` is `Number(limit) > 0 && problemOf(draft) === null`, so `Saved` can change nothing, and
the page's alert never carries a form error again (`plugins/budgets/src/ui/budget-form.ts`).

## Captures

`apps/web/artifacts/improve-r85/` (the folder this helper was given), one scratch instance:

| File                        | Viewport | State                                              |
| --------------------------- | -------- | -------------------------------------------------- |
| `budgets-list-desktop.png`  | 1280×800 | two budgets (`spend-day`, `tokens-month`)          |
| `budgets-list-phone.png`    | 390×844  | the same                                           |
| `budgets-form-desktop.png`  | 1280×800 | New budget open, nothing typed                     |
| `budgets-form-phone.png`    | 390×844  | the same                                           |

## Council

Not run for this screen in this session: the round budget and time went to the Improve screen, whose council is in
[improve-built-2026-12-07.md](improve-built-2026-12-07.md). This is a gap, stated rather than skipped: the Budgets form
lands without the replicate-best council score the brief asks for, and the lead decides whether to hold it.

## Left

1. A project / account picker: `One project` still saves by the form's own default, no picker yet (the design's scope
   picker, not built).
2. Run time and subscription-quota limits stay CLI-only (`mao budgets set`): the form offers what it can save.
3. The "would have warned N times last month" simulation from the ask: not built.
