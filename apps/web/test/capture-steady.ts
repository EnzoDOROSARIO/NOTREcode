import type { Page } from '@playwright/test'

declare global {
  interface Window {
    /** The page text a capture last saw, and since when it has not changed (`settledForCapture`). */
    notrecodeCaptureQuiet?: { readonly text: string; readonly since: number }
    /** The text nodes `steadyCapture` read, between reading them and writing them back. */
    notrecodeCaptureNodes?: ReadonlyArray<Text>
  }
}

/**
 * A committed capture must not change between two runs a minute apart (golden rule 9: evidence, not build output). A
 * live page shows what its run was: a relative age (`2m`, `2m ago`), a duration (`987ms`), a clock time and the ids the
 * run minted (`bf87168f`, a UUID). Those are rewritten to fixed characters of the same shape before the picture is
 * taken, the way `steady` and `scrub` keep a CLI recording stable, so the layout stays the one the person sees and only
 * the run-specific characters are constant.
 *
 * The page clock is Playwright's: installed before the page loads, flowing as usual, and paused once the page has
 * settled, so no ticker redraws a rewritten age between the rewrite and the screenshot.
 */

/**
 * Waits until the page has nothing left to read: no drawn busy region (`aria-busy`, a panel body still loading), no
 * `Reading…`/`Loading…` line, and its text unchanged for half a second. A read over the page's WebSocket is invisible
 * to Playwright's `networkidle`, so a capture taken on it alone showed a section's loading line on one run and its
 * answer on the next. A page that never goes quiet (a ticker) is captured after the timeout anyway, and the answer
 * names what kept it busy (`undefined` once quiet): `steadyCapture` keeps ticking characters fixed.
 */
export const settledForCapture = async (page: Page, timeout = 15_000): Promise<string | undefined> => {
  const quiet = await page
    .waitForFunction(
      () => {
        // Only what is drawn: a closed drawer's list may wait for its first open, and nobody sees it.
        const busy = [...document.querySelectorAll('[aria-busy="true"], [data-wb-body-loading]')].some(element => element.checkVisibility())
        const text = document.body.innerText
        const loading = /^(?:Reading|Loading|Checking|Fetching|Connecting)\b[^\n]*…$/mu.test(text)
        const last = window.notrecodeCaptureQuiet
        const now = performance.now()
        if (busy || loading || last === undefined || last.text !== text) {
          window.notrecodeCaptureQuiet = { text, since: now }
          return false
        }
        return now - last.since >= 500
      },
      undefined,
      { timeout, polling: 100 },
    )
    .then(
      () => true,
      () => false,
    )
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  if (quiet) return undefined
  return page.evaluate(() => {
    const busy = [...document.querySelectorAll('[aria-busy="true"], [data-wb-body-loading]')].find(element => element.checkVisibility())
    if (busy !== undefined) return `busy ${busy.outerHTML.slice(0, busy.outerHTML.indexOf('>') + 1)}`
    const line = /^(?:Reading|Loading|Checking|Fetching|Connecting)\b[^\n]*…$/mu.exec(document.body.innerText)
    return line === null ? 'its text kept changing' : `still says “${line[0]}”`
  })
}

/**
 * The screenshot style of a capture: the hover tooltip is where the last press left the pointer, shown on one run and
 * not yet on the next, and the devtools overlay is not the app.
 */
export const captureStyle = '#foldkit-devtools, [data-shell-tip] { display: none !important; }'

/** Before the page loads: the clock the capture later pauses. */
export const installCaptureClock = (page: Page) => page.clock.install()

/** The run-specific characters a page shows. */
const volatileIds: ReadonlyArray<string> = [
  // A UUID, then a hex id the run minted (a short change, run or commit id): at least one digit and one letter.
  String.raw`\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`,
  String.raw`\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b`,
  // An id chip that happens to hold no letter this run: the whole text of its node.
  String.raw`^\s*[0-9a-f]{7,64}\s*$`,
]

/** Times and dates: their width never changes, so each digit becomes `1`. */
const volatileTimes: ReadonlyArray<string> = [
  String.raw`\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?`,
  String.raw`\b\d{1,2}:\d{2}(?::\d{2})?\b`,
]

/**
 * Durations and ages, whose width grows with the run (`1m`, then `11m`), so each run of digits becomes one `1`: a duration,
 * an age with or without `ago`, and an age written tight (a row's `2m`, `connected 1s`; a lifetime's spaced `8 h` stays).
 */
const volatileAmounts: ReadonlyArray<string> = [
  String.raw`\b\d+(?:\.\d+)? ?(?:ms|µs)\b`,
  String.raw`\b\d+\.\d+ ?s\b`,
  String.raw`\b\d+ ?(?:s|m|h|d|w|mo|y) ago\b`,
  String.raw`\bin \d+ ?(?:s|m|h|d|w|mo|y)\b`,
  String.raw`\b\d+(?:s|m|h|d|w|mo|y)\b`,
]

const idPatterns = volatileIds.map(source => new RegExp(source, 'gu'))
const timePatterns = volatileTimes.map(source => new RegExp(source, 'gu'))
const amountPatterns = volatileAmounts.map(source => new RegExp(source, 'gu'))

/** The characters every id is rewritten to, by position: the same whatever the run minted, so its shape never moves. */
const idCharacters = 'a1b2c3d4e5f6'

const steadyId = (id: string) => {
  let at = 0
  return id.replace(/[0-9a-f]/gu, () => idCharacters[at++ % idCharacters.length] ?? 'a')
}

/**
 * One text with its volatile characters fixed: each digit of a time becomes `1`, each number of a duration or an age one
 * `1`, an id becomes the same
 * characters every run, and each literal a run chose (its scratch directory) its stand-in.
 */
export const steadyText = (text: string, literals: ReadonlyArray<readonly [string, string]> = []): string => {
  const scrubbed = literals.reduce((steady, [literal, standIn]) => steady.replaceAll(literal, standIn), text)
  const ids = idPatterns.reduce((steady, pattern) => steady.replace(pattern, steadyId), scrubbed)
  const times = timePatterns.reduce((steady, pattern) => steady.replace(pattern, value => value.replace(/\d/gu, '1')), ids)
  return amountPatterns.reduce((steady, pattern) => steady.replace(pattern, value => value.replace(/\d+/gu, '1')), times)
}

/**
 * Pauses the page clock, then rewrites every text node with `steadyText`: `987ms` reads `1ms` and `bf87168f` reads
 * `a1b2c3d4` on every run.
 */
export const steadyCapture = async (page: Page, literals: ReadonlyArray<readonly [string, string]> = []) => {
  // The page's own clock, a second ahead: Playwright pauses only at or after the time the page is at.
  const pageNow = await page.evaluate(() => performance.timeOrigin + performance.now())
  await page.clock.pauseAt(pageNow + 1_000).catch(() => undefined)
  const texts = await page.evaluate(() => {
    const nodes: Array<Text> = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
      if (node instanceof Text && node.parentElement?.closest('script, style') === null) nodes.push(node)
    window.notrecodeCaptureNodes = nodes
    return nodes.map(node => node.data)
  })
  await page.evaluate(
    next => {
      const nodes = window.notrecodeCaptureNodes ?? []
      next.forEach((text, index) => {
        const node = nodes[index]
        if (node !== undefined && node.data !== text) node.data = text
      })
      delete window.notrecodeCaptureNodes
    },
    texts.map(text => steadyText(text, literals)),
  )
}
