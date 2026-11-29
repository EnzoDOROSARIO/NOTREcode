# Setup app evidence

Every file here comes from the real app: `node apps/setup/src/build.ts`, then `mao setup --web --port 0` on a scratch
`MAOCODE_HOME` with the plain-file secret store and `MAOCODE_OPEN=0`, driven in Chromium with Playwright.

- `setup-desktop-*.png`: 1280×900, one session that turns `advisor` on.
- `setup-phone-*.png`: 390×844, a second session on the same installation that turns `activity` off, so the picker
  opens from the switches the first pass wrote.
- `*‑09-accounts` and `*‑10-accounts-adopted`: the logins step, taken on a scratch home with a fake `~/.claude` and
  `~/.codex` login (a directory each; detection opens nothing inside). `09` is the step with both waiting, `10` is the
  same step after one click on adopt: that row says `Adopted as claude-default` and offers no second click. The phone
  pass runs on the same installation, so it opens with `claude` already adopted and `codex` still waiting.

The flow each pass proves: welcome → filter the picker → open one plugin's detail → key step → review the exact
`mao config set` line → apply → finish (the bridge stops). The key pasted is a sentinel; it is stored (answered by
`secret:anthropic`) and appears in no screenshot, in no answer and in no server output. The viewport never scrolls
sideways at either width.

`08-finished` is the page after the session ends: the bridge stops, so the tab says so instead of pretending to be
connected.

The flow itself is also walked by `docs/test/setup-web.system.test.ts`: it builds this app when the checkout has no
`dist`, starts `mao setup --web` with no `--page` (so the default that prefers it is what it proves), and drives welcome →
built-ins → key → review → done in Chromium at 1280 and at 390, without the screenshots.

The logins step is also walked without a browser by `apps/cli/test/setup-accounts.system.test.ts`, which drives the two
routes over loopback: a fake `~/.claude` login is listed by kind with no path, an id that was never detected is refused
with the detect command, and adopting the row creates `claude-default`.

These are viewport captures, not full pages: the picker lists 79 built-ins, and a full-page shot of it would be tens of
thousands of pixels tall and unreadable. The filter screenshot is what a reader uses there.
