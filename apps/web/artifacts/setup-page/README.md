# Setup page evidence

The full-page first run (`?setup`, `src/web/views/onboarding-component.ts` in its page layout), captured from a scratch
instance (`node verification/src/scratch/main.ts up`: scripted model, no provider key, fresh home) with Playwright at
1280×800 (`setup-desktop-*`) and 390×844 touch (`setup-phone-*`), one `?setup=<screen>` load per file:

1. `01-welcome`, `02-theme`, `03-accounts`, `05-plugins`, `07-done`: the screens in flow order (the scratch home reports
   eleven screens; the step screens between accounts and the project are the generic ones).
2. `setup-desktop-dark-accounts.png`: after picking Dark on the theme screen, which repainted the page and saved
   `web.theme` (a reload stays dark).

Also driven live in the same session: → moved welcome to theme and wrote `?setup=theme`, the focus landed on Continue,
Enter pressed it (accounts), and the browser's Back returned to theme.

`settings-setup-{desktop,phone}.png`: Settings › Setup on the same instance (`/?settings=setup`; the phone taps the row),
whose one button opens `?setup`. The first-run card's own `Open setup` link is proven by
`test/onboarding.effect.test.ts`: the scratch home reports every required step done, so it draws no card to capture.
