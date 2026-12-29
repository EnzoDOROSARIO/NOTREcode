import { checkImages } from '@notrecode/threads/web/attachment-io'
import type { KernelClient } from '@notrecode/web-plugin/client'
import { InlineRefs } from '@notrecode/web-plugin/inline-refs'
import { Effect } from 'effect'

/** The images a thread's messages name in their text: loaded with the first message that may name one. */

/** A message's text, and the paths its message already holds a copy of or a reason for. */
interface Entry {
  readonly text: string
  readonly skip: ReadonlyArray<string>
}

const webImage = /^https?:\/\//iu

/** A path on the server's disk that the page itself has to ask for: no web address, no stored file, none its message covers. */
const isAsked = (entry: Entry, uri: string) => !webImage.test(uri) && !uri.startsWith('artifact:') && !entry.skip.includes(uri)

export class NamedImages {
  /** The images `texts` name, in the order they are named, once each. */
  static readonly of = (texts: ReadonlyArray<string>) => {
    const images = new Map(texts.flatMap(text => InlineRefs.imagesOf(text)).map(image => [image.uri, image.name]))
    return [...images].map(([uri, name]) => ({ uri, name }))
  }
  /** The paths the texts show in place (`![](path)`). */
  static readonly embedded = (entries: ReadonlyArray<Entry>) =>
    entries.flatMap(entry =>
      InlineRefs.embedsOf(entry.text)
        .filter(embed => embed.kind === 'image' && isAsked(entry, embed.uri))
        .map(embed => embed.uri),
    )
  /** The named paths a read would refuse, each with its reason, asked in one call. */
  static readonly unreadable = (client: KernelClient['Service'], request: { readonly entries: ReadonlyArray<Entry>; readonly threadId: string }) => {
    const paths = request.entries.flatMap(entry =>
      InlineRefs.imagesOf(entry.text)
        .map(image => image.uri)
        .filter(uri => isAsked(entry, uri)),
    )
    return paths.length === 0 ? Effect.succeed([]) : checkImages(client, { paths: [...new Set(paths)], threadId: request.threadId })
  }
}
