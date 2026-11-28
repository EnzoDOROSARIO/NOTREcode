import { Option } from 'effect'
import type { Url } from 'foldkit/url'

/** A boot URL for a page: `foldkit/url`'s shape, with `search` as the address bar writes it (no `?`). */
export const pageUrl = (search = ''): Url => ({
  protocol: 'http:',
  host: '127.0.0.1',
  port: Option.none(),
  pathname: '/',
  search: search === '' ? Option.none() : Option.some(search),
  hash: Option.none(),
})
