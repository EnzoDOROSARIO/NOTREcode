**Screen A scores:** Layout **8/10**, density **6/10**, type **7/10**, states **6/10**, polish **7/10**. Overall next to GitHub reference b1: **7/10**. b1 is clearer on change semantics and action hierarchy; A keeps the quiet settings shell.

**Top fixes, by impact**

1. **Fix clipping/overlap (a1/a2).** The Shorten note is cut under the sticky bar; the red archived block has no bottom breathing room. Use a scroll region with bottom padding and let diff blocks grow.
2. **Resolve the duplicate action model (a1/a4).** Checkbox + sticky “Apply selected” coexists with per-item Apply/Skip; a1’s checked item loses row actions while a4’s unchecked items show them. Choose row actions always, or selection-only with the sticky bar; after apply, replace row actions with the folded decided row.
3. **Reconcile counts/state (a4).** “Applied 1 change” sits above “Apply all 2” and Review “2”. Show pending vs decided counts; Apply all should reflect remaining items, and keep the decided row visible.
4. **Strengthen diff semantics (a1/a2/a4).** Only red archived + neutral “=” kept. Add a positive/green resulting note or label “Resulting note” and label archived source explicitly; this is the main gap vs b1.
5. **Phone header/targets (a2).** “Settings / Back Memory / Memory” repeats; reduce to one Memory heading. Make Clear and checkbox hit areas 44 px, and ensure per-item buttons stay 44 px if shown on phone.

**Ship as is?** No. Fix 1–3 first; then it’s close.
