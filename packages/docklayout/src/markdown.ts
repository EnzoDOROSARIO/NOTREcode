/**
 * The block shapes a timeline draws: enough Markdown for model answers, split once for every shell. The terminal renders
 * rows (`markdownLines` in apps/tui) and the web renders elements (`markdownView` in apps/web); both split the same way.
 */
export type Block =
  | { readonly _tag: 'Paragraph'; readonly text: string }
  | { readonly _tag: 'Heading'; readonly level: number; readonly text: string }
  | { readonly _tag: 'List'; readonly ordered: boolean; readonly items: ReadonlyArray<string> }
  | { readonly _tag: 'Code'; readonly language: string; readonly text: string }
  | { readonly _tag: 'Quote'; readonly text: string }

const fence = /^\s*(```|~~~)\s*([\w+-]*)\s*$/u
const bullet = /^\s*[-*+]\s+(.*)$/u
const numbered = /^\s*\d+[.)]\s+(.*)$/u
const heading = /^(#{1,6})\s+(.*)$/u
const quote = /^>\s?(.*)$/u

/**
 * Splits Markdown into blocks. An unclosed fence (a code block still streaming) runs to the end, so a partial answer
 * draws as code instead of jumping between shapes as it arrives.
 */
export const parseBlocks = (source: string): ReadonlyArray<Block> => {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n')
  const blocks: Array<Block> = []
  let paragraph: Array<string> = []
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ _tag: 'Paragraph', text: paragraph.join('\n') })
    paragraph = []
  }
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const opened = fence.exec(line)
    if (opened !== null) {
      flush()
      const marker = opened[1] ?? '```'
      const body: Array<string> = []
      index += 1
      while (index < lines.length && !(lines[index] ?? '').trim().startsWith(marker)) {
        body.push(lines[index] ?? '')
        index += 1
      }
      blocks.push({ _tag: 'Code', language: opened[2] ?? '', text: body.join('\n') })
      index += 1
      continue
    }
    const title = heading.exec(line)
    if (title !== null) {
      flush()
      blocks.push({ _tag: 'Heading', level: (title[1] ?? '#').length, text: title[2] ?? '' })
      index += 1
      continue
    }
    const listPattern = bullet.test(line) ? bullet : numbered.test(line) ? numbered : undefined
    if (listPattern !== undefined) {
      flush()
      const items: Array<string> = []
      while (index < lines.length && listPattern.test(lines[index] ?? '')) {
        items.push(listPattern.exec(lines[index] ?? '')?.[1] ?? '')
        index += 1
      }
      blocks.push({ _tag: 'List', ordered: listPattern === numbered, items })
      continue
    }
    if (quote.test(line)) {
      flush()
      const quoted: Array<string> = []
      while (index < lines.length && quote.test(lines[index] ?? '')) {
        quoted.push(quote.exec(lines[index] ?? '')?.[1] ?? '')
        index += 1
      }
      blocks.push({ _tag: 'Quote', text: quoted.join('\n') })
      continue
    }
    if (line.trim() === '') flush()
    else paragraph.push(line)
    index += 1
  }
  flush()
  return blocks
}
