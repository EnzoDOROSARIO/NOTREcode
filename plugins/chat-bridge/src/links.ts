import type { ChatLink, ChatLinkStatus } from './contracts.ts'

const urlPattern = /https?:\/\/[^\s<>()[\]"'`]+/gu

const glyphs = { idea: '○ idea', planned: '◐ planned', adopted: '✓ adopted', rejected: '✗ rejected' } satisfies Record<ChatLinkStatus, string>

/** A links channel's entries: which links a post carries, their file names and contents, and what the agent is asked. */
export class ChatLinks {
  /** Where a links channel records its entries, relative to the channel's project. */
  static readonly directory = 'docs/inbox/links'

  /** The links in a post, in order, once each; trailing punctuation a sentence put after one is not part of it. */
  static readonly in = (text: string) => [...new Set(Array.from(text.matchAll(urlPattern), match => match[0].replace(/[.,;:!?*_~]+$/u, '')))]

  /** A file-name slug for a link: its host (no `www.`) and path, lowercase, dashes, at most 60 characters. */
  static readonly slugOf = (link: string) => {
    const url = URL.parse(link)
    const raw = url === null ? link : `${url.hostname.replace(/^www\./u, '')}${url.pathname}`
    const slug = raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+|-+$/gu, '')
      .slice(0, 60)
      .replace(/-+$/u, '')
    return slug === '' ? 'link' : slug
  }

  /** One entry file, written whole from what the bridge stored: the same link always renders the same way. */
  static readonly entryMarkdown = (link: ChatLink) =>
    [
      `# ${link.url}`,
      '',
      `- Status: ${glyphs[link.status]}`,
      `- Reason: ${link.reason ?? 'pending research'}`,
      `- Link: <${link.url}>`,
      `- Posted: ${new Date(link.postedAt).toISOString().slice(0, 10)} by ${link.postedBy} on ${link.platform}`,
      `- Thread: ${link.thread}`,
      '',
      '## Summary',
      '',
      link.summary ?? 'Pending: an agent researches this link and records a verdict with `chatBridge.links.verdict`.',
      '',
    ].join('\n')

  /** What the bridge asks the channel's agent to do with the links it just tracked. */
  static readonly researchRequest = (input: { readonly thread: string; readonly links: ReadonlyArray<ChatLink> }) =>
    [
      'Links mode: each link below is tracked in the repository with status ○ idea. For each one:',
      '1. Research what it is (open it; read the repository, article, video description or post).',
      '2. Describe the need it serves neutrally, then debate whether notrecode should have the same, adapt it, or where it could be useful; compare with how notrecode does it today and name the products that solve it best.',
      `3. Call chatBridge.links.verdict with thread "${input.thread}", the entry, a status (idea, planned, adopted or rejected), a one-line reason and a short summary.`,
      'Record a verdict for every link, also when it is not for us. Do not commit, land or push anything.',
      '',
      ...input.links.map(link => `- ${link.entry}: ${link.url}`),
    ].join('\n')
}
