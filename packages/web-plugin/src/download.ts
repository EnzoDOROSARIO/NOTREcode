import { Effect } from 'effect'

/**
 * Saving a file the server streams, through the browser's own download (VS Code's explorer Download…, GitHub's Download
 * raw file): the bytes go from the server to the browser's downloads over plain HTTP, never through the page's
 * connection, so a file of any size arrives with the browser's progress and its usual place on disk.
 */

/** Where every plugin byte stream lives on the app's origin (`contributeHttpStream`): the only links a page downloads this way. */
const pluginStreams = '/plugins/'

/**
 * `url` on the server this page is connected to. A served page and its server share one address; `pnpm dev` and a page
 * connected to another machine name theirs in the `notrecode-server` meta, and there the page's own `/plugins/…` is its HTML.
 */
const onServer = (url: string): string => {
  const server = document.querySelector('meta[name="notrecode-server"]')?.getAttribute('content') ?? ''
  return URL.canParse(url, server) ? new URL(url, server).href : url
}

/**
 * Starts the download of `url`, a link of this page's server under `/plugins/`, saved under the name its last segment
 * spells; `false` for any other link, which this never follows.
 */
export const startDownload = (url: string): Effect.Effect<boolean> =>
  Effect.sync(() => {
    if (!url.startsWith(pluginStreams)) return false
    const link = document.createElement('a')
    link.href = onServer(url)
    link.download = ''
    link.rel = 'noopener'
    link.style.display = 'none'
    document.body.append(link)
    link.click()
    link.remove()
    return true
  })
