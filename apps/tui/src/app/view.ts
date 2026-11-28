import { InboxActions } from '@maocode/inbox/contracts'
import type { Schema } from 'effect'
import { type Cursor } from '../render/paint.ts'
import { Canvas, type Rect, type Screen } from '../render/screen.ts'
import type { Style } from '../render/style.ts'
import { Text } from '../render/text.ts'
import { Layout } from './layout.ts'
import { Pastes } from './pastes.ts'
import { Selection } from './selection.ts'
import { Lists, type Row } from './lists.ts'
import { type Line, markdownLines, type Span } from './markdown.ts'
import { KeyHelp } from './key-help.ts'
import type { AffordanceAction, Field, Model, Overlay, Target } from './model.ts'
import { Results, type ResultRow } from './result-content.ts'
import { ScreenRegistry } from './screens/index.ts'
import { ScreenSpecs } from './screens/spec.ts'
import { MentionsMenu } from './mentions.ts'
import { Slash } from './slash.ts'
import type { Theme, ThemeRole } from './theme.ts'
import type { Item } from './timeline.ts'
import { Update } from './update.ts'

/** A drawn region a mouse event can land on. Later entries are drawn on top. */
export interface Hit {
  readonly rect: Rect
  readonly target: Target
}

export interface Frame {
  readonly screen: Screen
  readonly cursor: Cursor
  /** What each drawn region, row and button stands for, so a click lands on what is drawn (`hitTest`). */
  readonly hits: ReadonlyArray<Hit>
}

/** The topmost target under a cell, or null. */
export const hitTest = (hits: ReadonlyArray<Hit>, x: number, y: number): Target | null => hits.findLast(hit => Layout.contains(hit.rect, x, y))?.target ?? null

/** Draws spans left to right from `x`, clipped at `maxX`; returns the next column. */
const drawSpans = (screen: Screen, x: number, y: number, spans: ReadonlyArray<Span>, maxX: number): number => {
  let column = x
  for (const span of spans) column = Canvas.put(screen, column, y, span.text, span.style, maxX)
  return column
}

const json = (value: Schema.Json | undefined): string => {
  if (value === undefined) return ''
  try {
    return JSON.stringify(value, null, 2) ?? ''
  } catch {
    return String(value)
  }
}

/** A one-line summary of a tool input: its string fields as `key=value`, else compact JSON. */
const summarize = (input: Schema.Json): string => {
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) {
    const fields = Object.entries(input)
      .filter(([, value]) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
      .map(([key, value]) => `${key}=${String(value).replace(/\s+/gu, ' ')}`)
    if (fields.length > 0) return fields.join(' ')
    if (Object.keys(input).length === 0) return ''
  }
  return JSON.stringify(input) ?? ''
}

const statusGlyph = (status: Extract<Item, { _tag: 'Tool' }>['status'], theme: Theme): Span => {
  switch (status) {
    case 'running':
      return { text: '… running', style: theme.accent }
    case 'approval':
      return { text: '⏸ approval', style: theme.warn }
    case 'done':
      return { text: '✓', style: theme.ok }
    case 'failed':
      return { text: '✗ failed', style: theme.error }
    case 'idle':
      return { text: '·', style: theme.faint }
  }
}

interface TimelineLine extends Line {
  readonly item?: number
  /** A line of the inline card; `buttons` marks its `[a] approve  [r] reject …` line. */
  readonly card?: 'body' | 'buttons'
}

const capLines = (text: string, width: number, max: number, style: Style, theme: Theme): ReadonlyArray<TimelineLine> => {
  const rows = text.split('\n').flatMap(row => Text.wrap(row, Math.max(1, width)))
  const shown = rows.slice(0, max).map(row => ({ spans: [{ text: `    ${row}`, style }] }))
  return rows.length > max ? [...shown, { spans: [{ text: `    … ${rows.length - max} more lines`, style: theme.faint }] }] : shown
}

/** One attached file as a chip: ` ▤ shot.png · image/png · 7 KB `. Images are not drawn in a terminal. */
const fileChip = (file: { readonly name: string; readonly mediaType: string; readonly size: number | undefined }) => {
  const size = file.size === undefined ? '' : file.size < 1024 ? ` · ${file.size} B` : ` · ${Math.round(file.size / 1024)} KB`
  return ` ▤ ${file.name} · ${file.mediaType}${size} `
}

/** Every row the timeline would draw at `width`, each tagged with the item it belongs to. */
const timelineLines = (model: Model, width: number, theme: Theme): ReadonlyArray<TimelineLine> => {
  const items = Update.items(model)
  const lines: Array<TimelineLine> = []
  let previousSpeaker = ''
  let previousAnswer = ''
  items.forEach((item, index) => {
    const selected = model.focus === 'timeline' && model.timeline.selected === index
    const mark = selected ? '›' : ' '
    switch (item._tag) {
      case 'User': {
        if (lines.length > 0) lines.push({ spans: [] })
        const steer = item.steer === undefined ? '' : ` · steer ${item.steer.mode} · ${item.steer.state}`
        lines.push({
          spans: [
            { text: `${mark}${item.author ?? 'you'}`, style: theme.user },
            { text: steer, style: theme.muted },
          ],
          item: index,
        })
        for (const file of item.files)
          lines.push({
            spans: [
              { text: '  ', style: theme.text },
              { text: fileChip(file), style: theme.codeLabel },
            ],
            item: index,
          })
        if (item.text !== '')
          for (const row of Text.wrap(item.text, Math.max(1, width - 3))) lines.push({ spans: [{ text: `  ${row}`, style: theme.text }], item: index })
        previousSpeaker = 'user'
        return
      }
      case 'Prose': {
        const speaker = item.author ?? 'agent'
        if (speaker !== previousSpeaker) {
          if (lines.length > 0) lines.push({ spans: [] })
          lines.push({ spans: [{ text: `${mark}${speaker}`, style: theme.agent }], item: index })
        }
        previousSpeaker = speaker
        // A model with nothing reachable answers every turn with the same words (the offline fallback): the paragraph is
        // drawn once, and each repeat keeps one row so the timeline still selects and clicks it.
        if (item.text !== '' && !item.live && item.text === previousAnswer) {
          lines.push({ spans: [{ text: `${mark}  ↳ the same answer as above`, style: theme.faint }], item: index })
          return
        }
        previousAnswer = item.text
        const body = markdownLines(item.text + (item.live ? '▍' : ''), Math.max(1, width - 3), theme)
        for (const line of body)
          lines.push({ spans: [{ text: '  ', style: theme.text }, ...line.spans], ...(line.fill === undefined ? {} : { fill: line.fill }), item: index })
        return
      }
      case 'Tool': {
        const expanded = model.timeline.expanded.includes(item.callId)
        const glyph = statusGlyph(item.status, theme)
        const head = `${mark} ${expanded ? '▾' : '▸'} ${item.tool} `
        const room = Math.max(0, width - Text.width(head) - Text.width(glyph.text) - 2)
        lines.push({
          spans: [
            { text: head, style: theme.accent },
            { text: Text.fit(summarize(item.input), room), style: theme.muted },
            { text: ' ', style: theme.text },
            glyph,
          ],
          item: index,
        })
        if (expanded) {
          lines.push({ spans: [{ text: '    input', style: theme.faint }], item: index })
          lines.push(...capLines(json(item.input), width - 4, 12, theme.text, theme).map(line => ({ ...line, item: index })))
          if (item.result !== undefined) {
            lines.push({
              spans: [{ text: item.result.isError ? '    error' : '    output', style: item.result.isError ? theme.error : theme.faint }],
              item: index,
            })
            const output = typeof item.result.output === 'string' ? item.result.output : json(item.result.output)
            lines.push(...capLines(output, width - 4, 20, theme.text, theme).map(line => ({ ...line, item: index })))
          }
        }
        return
      }
      case 'Notice':
        lines.push({ spans: [{ text: `  ── ${item.text} ──`, style: theme.faint }], item: index })
        return
    }
  })
  return lines
}

/** The inline card under the timeline: a parked approval first, else a review waiting for a decision. */
const cardLines = (model: Model, width: number, theme: Theme): ReadonlyArray<TimelineLine> => {
  const focused = model.focus === 'card'
  const title = (text: string): TimelineLine => ({
    spans: [{ text: ` ${text}`, style: { ...theme.card, ...theme.warn, bg: theme.card.bg } }],
    fill: theme.card,
    card: 'body',
  })
  const body = (text: string): ReadonlyArray<TimelineLine> =>
    Text.wrap(text, Math.max(1, width - 4)).map(row => ({ spans: [{ text: ` ${row}`, style: theme.card }], fill: theme.card, card: 'body' }))
  const keys = (text: string): TimelineLine => ({
    spans: [{ text: ` ${text}`, style: { ...theme.card, bold: focused } }],
    fill: theme.card,
    card: focused ? 'buttons' : 'body',
  })
  if (model.question !== null)
    return [
      { spans: [] },
      title('❓ Agent asks'),
      ...body(model.question.question),
      ...model.question.options.flatMap((option, index) => {
        const picked = model.questionPick.includes(option.label)
        const digit = index < 9 ? String(index + 1) : '·'
        const description = option.description === undefined ? '' : ` — ${option.description}`
        return body(`${picked ? '●' : '○'} [${digit}] ${option.label}${description}`)
      }),
      keys(focused ? '[1-9] pick  [enter] send  [tab] type  [esc] palette' : 'tab to answer · esc palette'),
    ]
  if (model.pending !== null)
    return [
      { spans: [] },
      title('⏸ Approval needed'),
      ...body(model.pending.reason),
      keys(focused ? '[a] approve  [r] reject  [esc] later' : 'tab to answer · a approve'),
    ]
  if (model.review !== null)
    return [
      { spans: [] },
      title(`◆ Review: ${model.review.agent} · round ${model.review.round}`),
      ...body(`${model.review.files} files · ${model.review.comments} comments`),
      keys(focused ? '[a] accept  [c] request changes  [x] reject  [esc] later' : 'tab to decide'),
    ]
  return []
}

/** The `[k] label` buttons of a card line, as column ranges from the line's start. */
const cardButtons = (text: string): ReadonlyArray<{ readonly key: string; readonly from: number; readonly width: number }> =>
  [...text.matchAll(/\[(\w+)\] [^[]*?(?=\s{2}|$)/gu)].map(match => ({
    key: match[1] ?? '',
    from: Text.width(text.slice(0, match.index)),
    width: Text.width(match[0]),
  }))

const drawTimeline = (screen: Screen, rect: Rect, model: Model, theme: Theme, hits: Array<Hit>) => {
  hits.push({ rect, target: { _tag: 'Region', focus: 'timeline' } })
  const focused = model.focus === 'timeline' || model.focus === 'card'
  const thread = model.threads.find(entry => entry.id === model.selected)
  const title = Text.truncate(model.selected === null ? 'new thread' : (thread?.title ?? 'thread'), rect.width - 6)
  Canvas.box(screen, rect, focused ? theme.focusBorder : theme.border, title)
  // The title names the open thread: a click takes the list of threads, as `/threads` does.
  hits.push({
    rect: { x: rect.x + 2, y: rect.y, width: Math.max(0, Math.min(Text.width(` ${title} `), rect.width - 4)), height: 1 },
    target: { _tag: 'Affordance', action: 'threads' },
  })
  const inner: Rect = { x: rect.x + 1, y: rect.y + 1, width: rect.width - 2, height: rect.height - 2 }
  if (inner.width <= 0 || inner.height <= 0) return
  const banner: Array<TimelineLine> =
    model.error === '' ? [] : Text.wrap(`! ${model.error}`, inner.width - 1).map(row => ({ spans: [{ text: ` ${row}`, style: theme.error }] }))
  const lines = [...timelineLines(model, inner.width, theme), ...cardLines(model, inner.width, theme)]
  const room = inner.height - banner.length
  let start = Math.max(0, lines.length - room - model.timeline.scroll)
  const selected = model.timeline.selected
  if (model.timeline.follow && selected !== null && model.focus === 'timeline') {
    const first = lines.findIndex(line => line.item === selected)
    if (first !== -1 && (first < start || first >= start + room)) start = Math.max(0, Math.min(first, lines.length - room))
  }
  banner.forEach((line, row) => drawSpans(screen, inner.x, inner.y + row, line.spans, inner.x + inner.width))
  lines.slice(start, start + room).forEach((line, row) => {
    const y = inner.y + banner.length + row
    if (line.fill !== undefined) Canvas.fill(screen, { x: inner.x, y, width: inner.width, height: 1 }, line.fill)
    drawSpans(screen, inner.x, y, line.spans, inner.x + inner.width)
    const lineRect = { x: inner.x, y, width: inner.width, height: 1 }
    if (line.item !== undefined) hits.push({ rect: lineRect, target: { _tag: 'Item', index: line.item } })
    if (line.card !== undefined) hits.push({ rect: lineRect, target: { _tag: 'Region', focus: 'card' } })
    if (line.card === 'buttons') {
      const text = line.spans.map(span => span.text).join('')
      for (const button of cardButtons(text))
        hits.push({ rect: { x: inner.x + button.from, y, width: button.width, height: 1 }, target: { _tag: 'CardKey', key: button.key } })
    }
    if (model.focus === 'timeline' && selected !== null && line.item === selected && line === lines.find(entry => entry.item === selected))
      Canvas.restyle(screen, { x: inner.x, y, width: inner.width, height: 1 }, style => ({ ...style, ...theme.selected }))
  })
  if (model.selection !== null) {
    const order = Selection.order(model.selection)
    const right = inner.x + inner.width - 1
    const bottom = inner.y + inner.height - 1
    for (let y = Math.max(inner.y, order.from.y); y <= Math.min(bottom, order.to.y); y++) {
      const startX = y === order.from.y ? Math.max(inner.x, order.from.x) : inner.x
      const endX = y === order.to.y ? Math.min(right, order.to.x) : right
      Canvas.restyle(screen, { x: startX, y, width: Math.max(0, endX - startX + 1), height: 1 }, style => ({ ...style, ...theme.selected }))
    }
  }
  const below = lines.length - room - start
  if (below > 0) Canvas.put(screen, rect.x + rect.width - 12, rect.y + rect.height - 1, ` ↓ ${below} `, theme.muted, rect.x + rect.width - 1)
  if (start > 0 && rect.width > 30) Canvas.put(screen, rect.x + rect.width - 12, rect.y, ` ↑ ${start} `, theme.muted, rect.x + rect.width - 1)
}

const drawSidebar = (screen: Screen, rect: Rect, model: Model, theme: Theme, hits: Array<Hit>) => {
  hits.push({ rect, target: { _tag: 'Region', focus: 'sidebar' } })
  const focused = model.focus === 'sidebar'
  Canvas.box(screen, rect, focused ? theme.focusBorder : theme.border, `threads ${model.threads.length}`)
  const x = rect.x + 1
  const width = rect.width - 2
  const searching = model.sidebar.searching
  const query = model.sidebar.query.text
  Canvas.put(screen, x, rect.y + 1, Text.fit(searching ? `/ ${query}` : '/ search', width), searching ? theme.text : theme.faint)
  const threads = Lists.sidebarThreads(model)
  const start = Update.sidebarStart(model)
  const rows = rect.height - 3
  if (threads.length === 0 && model.connection === 'ready')
    Canvas.put(screen, x, rect.y + 2, Text.fit(searching ? ' no match' : ' no threads yet', width), theme.faint)
  threads.slice(start, start + rows).forEach((thread, offset) => {
    const index = start + offset
    const current = thread.id === model.selected
    const marker = index === model.sidebar.index && focused ? '›' : current ? '●' : ' '
    const style = index === model.sidebar.index && focused ? theme.selected : current ? theme.accent : theme.text
    Canvas.put(screen, x, rect.y + 2 + offset, Text.fit(`${marker} ${thread.title}`, width), style)
    hits.push({ rect: { x, y: rect.y + 2 + offset, width, height: 1 }, target: { _tag: 'Thread', id: thread.id } })
  })
}

/**
 * The draft's starter tasks (`starters.list`), one numbered row each, drawn right above the composer. A row is a press
 * target: picking it writes the prompt into the composer without sending. Open threads never draw the block.
 */
const drawStarters = (screen: Screen, rect: Rect, model: Model, theme: Theme, hits: Array<Hit>) => {
  Canvas.box(screen, rect, theme.border, 'starter tasks')
  Layout.starterTasks(model).forEach((task, index) => {
    const y = rect.y + 1 + index
    Canvas.put(screen, rect.x + 2, y, Text.truncate(`${index + 1} ${task.title}`, Math.max(1, rect.width - 4)), theme.muted, rect.x + rect.width - 2)
    hits.push({ rect: { x: rect.x + 1, y, width: rect.width - 2, height: 1 }, target: { _tag: 'Starter', index } })
  })
}

const composerTitle = (model: Model): string => {
  if (model.selected === null) return 'new thread · enter sends'
  if (model.run !== null && model.run.state !== 'waitingApproval') return 'steer · enter next step · meta+enter now'
  return 'message · enter sends · ctrl+j newline'
}

const drawComposer = (screen: Screen, rect: Rect, model: Model, theme: Theme, hits: Array<Hit>): Cursor => {
  hits.push({ rect, target: { _tag: 'Region', focus: 'composer' } })
  const focused = model.focus === 'composer' && model.overlay._tag === 'None'
  Canvas.box(screen, rect, focused ? theme.focusBorder : theme.border, Text.truncate(composerTitle(model), rect.width - 6))
  const padding = theme.contentPadding
  const width = Math.max(1, rect.width - padding * 2)
  const view = Pastes.view(model.composer, model.pastes, width)
  const rows = view.rows
  const visible = rect.height - 2
  const caret = view.caret
  const start = Math.max(0, Math.min(rows.length - visible, caret.row - visible + 1))
  rows.slice(start, start + visible).forEach((row, offset) => {
    const index = start + offset
    const block = view.blocks.find(entry => index >= entry.row && index <= entry.endRow)
    const style = block === undefined ? theme.text : index === block.row ? theme.accent : theme.codeBlock
    Canvas.put(screen, rect.x + padding, rect.y + 1 + offset, row, style, rect.x + rect.width - padding)
    if (block !== undefined && index === block.row)
      hits.push({ rect: { x: rect.x + padding, y: rect.y + 1 + offset, width, height: 1 }, target: { _tag: 'Paste', index: block.index } })
  })
  const anchor = model.composer.anchor
  const selected =
    anchor === undefined || anchor === model.composer.caret
      ? null
      : { from: Math.min(anchor, model.composer.caret), to: Math.max(anchor, model.composer.caret) }
  if (selected !== null) {
    const from = view.position(selected.from)
    const to = view.position(selected.to)
    for (let row = from.row; row <= to.row; row++) {
      const y = rect.y + 1 + row - start
      if (y < rect.y + 1 || y >= rect.y + 1 + visible) continue
      const startX = row === from.row ? from.column : 0
      const endX = row === to.row ? to.column : width
      Canvas.restyle(screen, { x: rect.x + padding + startX, y, width: Math.max(0, endX - startX), height: 1 }, style => ({ ...style, ...theme.selected }))
    }
  }
  return focused ? { x: rect.x + padding + caret.column, y: rect.y + 1 + caret.row - start } : null
}

interface RunLabel {
  readonly text: string
  readonly style: ThemeRole
}

const runLabel = (model: Model): RunLabel => {
  if (model.connection === 'connecting') return { text: '○ connecting', style: 'muted' }
  if (model.connection === 'failed') return { text: '✗ offline', style: 'error' }
  if (model.run !== null) {
    if (model.run.state === 'waitingApproval') return { text: '⏸ approval', style: 'warn' }
    if (model.run.state === 'running') return { text: `▶ step ${model.run.step}`, style: 'accent' }
    return { text: `▶ ${model.run.state}`, style: 'accent' }
  }
  if (model.lastRun !== null)
    return { text: model.lastRun.state === 'completed' ? '✓ done' : `✗ ${model.lastRun.state}`, style: model.lastRun.state === 'completed' ? 'ok' : 'error' }
  return { text: '● idle', style: 'muted' }
}

/**
 * A chip that is a hit target: its role's style with an underline, the one cue a terminal draws before a press. SGR 1002
 * reports motion only while a button is down (`paint` never asks for 1003), so there is no hover state to style.
 */
const clickable = (style: Style): Style => ({ ...style, underline: true })

const drawStatus = (screen: Screen, rect: Rect, model: Model, theme: Theme, hits: Array<Hit>) => {
  Canvas.fill(screen, rect, theme.statusBar)
  const bar = (style: Style): Style => ({ ...style, bg: theme.statusBar.bg, ...(theme.statusBar.inverse === true ? { inverse: true } : {}) })
  // Each chip is drawn left to right, and the cells it took become the hit that opens what it names.
  let column = rect.x
  const chip = (text: string, style: Style, action: AffordanceAction | null): void => {
    const end = Canvas.put(screen, column, rect.y, text, style, rect.x + rect.width)
    if (action !== null && end > column) hits.push({ rect: { x: column, y: rect.y, width: end - column, height: 1 }, target: { _tag: 'Affordance', action } })
    column = end
  }
  const label = runLabel(model)
  chip(` ${model.channel} `, clickable(theme.statusKey), 'connection')
  chip(` ${label.text} `, clickable(bar(theme[label.style])), 'connection')
  const choice = `${model.choice.agent ?? 'default'}${model.choice.model === null ? '' : ` · ${model.choice.model}`}`
  chip(` ${choice} `, clickable(theme.statusBar), 'picker')
  if (model.budget !== null) chip(` budget ${model.budget.percent}% `, bar(model.budget.state === 'ok' ? theme.muted : theme.warn), null)
  if (model.context !== null) {
    if (model.context.mode === 'plan') chip(' plan ', clickable(bar(theme.warn)), 'mode')
    const cache = model.context.hitPercent === null ? '' : ` · cache ${model.context.hitPercent}%`
    chip(` ctx ${model.context.percent}%${cache} `, bar(theme.muted), null)
  }
  if (model.goal !== null)
    chip(
      ` goal ${model.goal.rounds}/${model.goal.maxRounds}${model.goal.phase === 'active' ? '' : ` ${model.goal.phase}`} `,
      bar(model.goal.phase === 'active' || model.goal.phase === 'complete' ? theme.muted : theme.warn),
      null,
    )
  // An unread row, or one nobody has seen yet: the badge shows at 0 too, because something is waiting to be opened.
  if (model.inbox !== null && (model.inbox.unread > 0 || (model.inbox.unseen ?? 0) > 0))
    chip(` ✉ ${model.inbox.unread}${model.inbox.needsYou > 0 ? ` !${model.inbox.needsYou}` : ''} `, clickable(theme.badge), 'inbox')
  // The lease an agent drives this terminal through: its id is what `tui.call` names, and a press revokes it.
  if (model.pairing !== null) chip(` pair ${model.pairing.id.slice(0, 8)} `, clickable(theme.statusKey), 'pairing')
  if (model.notice !== '') chip(` ${model.notice} `, bar(theme.accent), null)
  // The keys of what the user is doing now, right-aligned in what the facts left; the whole groups only, never a cut key.
  const room = rect.x + rect.width - column - 2
  const shown = KeyHelp.footer(model, room)
  if (shown.length === 0) return
  const text = KeyHelp.footerText(shown)
  const startX = rect.x + rect.width - Text.width(text) - 1
  Canvas.put(screen, startX, rect.y, text, theme.statusBar)
  // A group that spells one key is a target too: a click presses it, so the footer lists what a click does.
  for (const span of KeyHelp.spans(shown)) {
    if (KeyHelp.press(span.keys) === null) continue
    hits.push({ rect: { x: startX + span.at, y: rect.y, width: Text.width(span.text), height: 1 }, target: { _tag: 'Hint', keys: span.keys } })
  }
}

const overlayRect = (model: Model, wanted: { readonly width: number; readonly height: number }): Rect => {
  const width = Math.min(wanted.width, model.width - 4)
  const height = Math.min(wanted.height, model.height - 3)
  return { x: Math.floor((model.width - width) / 2), y: Math.max(1, Math.floor((model.height - 1 - height) / 3)), width, height }
}

/** A drawn row: what a list needs, so the palette's rows and the `@` menu's own shape both fit. */
interface ListRow {
  readonly label: string
  readonly detail: string
}

const drawList = <Entry extends ListRow>(
  screen: Screen,
  rect: Rect,
  rows: ReadonlyArray<Entry>,
  index: number,
  theme: Theme,
  hits: Array<Hit>,
  list: 'overlay' | 'slash' | 'mention' = 'overlay',
) => {
  const visible = rect.height
  const start = Math.max(0, index - visible + 1)
  rows.slice(start, start + visible).forEach((row, offset) => {
    const y = rect.y + offset
    hits.push({ rect: { x: rect.x, y, width: rect.width, height: 1 }, target: { _tag: 'Row', list, index: start + offset } })
    const active = start + offset === index
    const labelWidth = Math.min(Math.max(...rows.map(entry => Text.width(entry.label)), 10) + 2, Math.floor(rect.width * 0.55))
    Canvas.put(screen, rect.x, y, Text.fit(`${active ? '›' : ' '} ${row.label}`, labelWidth), active ? theme.selected : theme.overlay)
    Canvas.put(
      screen,
      rect.x + labelWidth,
      y,
      Text.fit(` ${row.detail}`, rect.width - labelWidth),
      active ? theme.selected : { ...theme.overlay, ...theme.faint, bg: theme.overlay.bg },
    )
  })
  if (rows.length === 0) Canvas.put(screen, rect.x, rect.y, '  nothing matches', { ...theme.overlay, ...theme.faint, bg: theme.overlay.bg })
}

const drawQueryLine = (screen: Screen, rect: Rect, prompt: string, field: Field, theme: Theme): Cursor => {
  const text = `${prompt}${field.text}`
  Canvas.put(screen, rect.x, rect.y, Text.fit(text, rect.width), theme.overlay)
  const caret = Math.min(rect.width - 1, Text.width(prompt) + Text.width(field.text.slice(0, field.caret)))
  return { x: rect.x + caret, y: rect.y }
}

/** Fills an overlay's box and records it as the overlay's area (a press outside it closes the overlay). */
const overlayBox = (screen: Screen, rect: Rect, theme: Theme, hits: Array<Hit>) => {
  Canvas.fill(screen, rect, theme.overlay)
  hits.push({ rect, target: { _tag: 'Overlay' } })
}

/** What an overlay drew: where its caret goes when it types, and the rectangle it owns (`null` when none is open). */
interface OverlayDraw {
  readonly cursor: Cursor | undefined
  readonly rect: Rect | null
}

const drawOverlay = (screen: Screen, model: Model, theme: Theme, hits: Array<Hit>): OverlayDraw => {
  const overlay = model.overlay
  switch (overlay._tag) {
    case 'None':
      return { cursor: undefined, rect: null }
    case 'Palette':
    case 'Picker': {
      const rows: ReadonlyArray<Row<unknown>> = overlay._tag === 'Palette' ? Lists.palette(model, overlay.query.text) : Lists.picker(model, overlay.query.text)
      const rect = overlayRect(model, { width: 76, height: Math.min(18, Math.max(6, rows.length + 3)) })
      overlayBox(screen, rect, theme, hits)
      Canvas.box(screen, rect, theme.focusBorder, overlay._tag === 'Palette' ? 'palette' : 'agent · model')
      const inner = { x: rect.x + 2, y: rect.y + 1, width: rect.width - 4, height: rect.height - 3 }
      const cursor = drawQueryLine(screen, { ...inner, height: 1 }, '› ', overlay.query, theme)
      drawList(screen, { ...inner, y: inner.y + 1, height: inner.height }, rows, overlay.index, theme, hits)
      return { cursor, rect }
    }
    case 'Inbox': {
      const rect = overlayRect(model, { width: 76, height: 16 })
      overlayBox(screen, rect, theme, hits)
      Canvas.box(screen, rect, theme.focusBorder, `inbox ${model.inbox?.unread ?? 0}`)
      const rows: ReadonlyArray<Row<string>> = model.inboxItems.map(item => ({
        key: item.id,
        label: `${item.needsYou ? '!' : ' '} ${item.title}`,
        detail: item.body.replace(/\s+/gu, ' '),
        action: item.id,
      }))
      const selected = model.inboxItems[overlay.index]
      const now = Date.now()
      // `a`/`d` are the sign-in answer; a confirmed action takes `u`, and only the first one, so the single key the card
      // shows is the single action the key sends.
      const confirmed = selected === undefined ? [] : InboxActions.confirmed(selected, now).slice(0, 1)
      const keys =
        selected === undefined
          ? []
          : [
              ...InboxActions.oneClick(selected, now).flatMap(action =>
                action.id === 'approve' ? [`a ${action.label}`] : action.id === 'deny' ? [`d ${action.label}`] : [],
              ),
              ...confirmed.map(action => `u ${action.label}`),
            ]
      const asking = confirmed.find(action => action.id === overlay.confirming)
      const inner = { x: rect.x + 2, y: rect.y + 1, width: rect.width - 4, height: rect.height - 2 }
      if (keys.length === 0) {
        drawList(screen, inner, rows, overlay.index, theme, hits)
        return { cursor: null, rect }
      }
      const prompt = asking?.confirmation?.title
      const code = selected?.notification?.kind === 'web.access-request' ? (selected.notification.subject.label ?? '') : ''
      const footer = 1 + (code === '' ? 0 : 1) + (prompt === undefined ? 0 : 1)
      drawList(screen, { ...inner, height: inner.height - footer }, rows, overlay.index, theme, hits)
      const bottom = inner.y + inner.height
      Canvas.put(screen, inner.x, bottom - 1, keys.join('   '), theme.overlay, inner.x + inner.width)
      if (code !== '') Canvas.put(screen, inner.x, bottom - 2, `Match code: ${code}`, { ...theme.overlay, bold: true }, inner.x + inner.width)
      if (prompt !== undefined) Canvas.put(screen, inner.x, bottom - 1 - (code === '' ? 1 : 2), prompt, { ...theme.overlay, bold: true }, inner.x + inner.width)
      return { cursor: null, rect }
    }
    case 'Help': {
      // The page fits the terminal: at 60×20 it scrolls instead of losing its last rows.
      const rect = overlayRect(model, { width: 76, height: model.height - 3 })
      overlayBox(screen, rect, theme, hits)
      const rows = rect.height - 2
      const help = KeyHelp.page(model, overlay.page, rows, overlay.scroll)
      Canvas.box(screen, rect, theme.focusBorder, `keys · ${help.title}`)
      help.rows.forEach((entry, index) => {
        Canvas.put(screen, rect.x + 2, rect.y + 1 + index, Text.fit(entry.keys, KeyHelp.keysWidth), { ...theme.overlay, bold: true }, rect.x + rect.width - 1)
        Canvas.put(screen, rect.x + 2 + KeyHelp.keysWidth, rect.y + 1 + index, entry.what, theme.overlay, rect.x + rect.width - 2)
      })
      return { cursor: null, rect }
    }
    case 'OpForm': {
      const rect = overlayRect(model, { width: 76, height: 12 })
      overlayBox(screen, rect, theme, hits)
      Canvas.box(screen, rect, theme.focusBorder, overlay.tool.operation)
      const inner = { x: rect.x + 2, width: rect.width - 4 }
      const description = Text.wrap(overlay.tool.description, inner.width).slice(0, rect.height - 6)
      description.forEach((row, index) => Canvas.put(screen, inner.x, rect.y + 1 + index, row, { ...theme.overlay, ...theme.muted, bg: theme.overlay.bg }))
      const inputY = rect.y + rect.height - 4
      const cursor = drawQueryLine(screen, { x: inner.x, y: inputY, width: inner.width, height: 1 }, 'input › ', overlay.input, theme)
      const footer = overlay.confirming
        ? `${overlay.tool.operation} is destructive: enter again to run it`
        : `${overlay.tool.kind}${overlay.tool.readOnly ? ' · read-only' : ''} · enter runs · esc closes`
      Canvas.put(
        screen,
        inner.x,
        rect.y + rect.height - 2,
        Text.truncate(footer, inner.width),
        overlay.confirming ? { ...theme.overlay, ...theme.warn, bg: theme.overlay.bg } : theme.overlay,
      )
      return { cursor, rect }
    }
    case 'Screen': {
      const spec = ScreenRegistry.of(overlay.id)
      const sections = ScreenSpecs.sections(overlay.rows)
      const section = sections[overlay.section] ?? sections[0] ?? ''
      const rect = overlayRect(model, { width: 90, height: Math.min(22, Math.max(7, overlay.rows.length + 4)) })
      overlayBox(screen, rect, theme, hits)
      Canvas.box(screen, rect, theme.focusBorder, `${spec?.title ?? overlay.id}${section === '' ? '' : ` · ${section}`} · ${overlay.rows.length}`)
      const inner = { x: rect.x + 2, y: rect.y + 1, width: rect.width - 4, height: rect.height - 3 }
      const rows: ReadonlyArray<Row<number>> = overlay.rows.map((row, index) => ({ key: row.key, label: row.label, detail: row.detail, action: index }))
      drawList(screen, inner, rows, overlay.index, theme, hits)
      const footer = rect.y + rect.height - 2
      const actions = (spec?.actions ?? []).map(action => `[${action.key}] ${action.label}${action.confirm ? ' twice' : ''}`).join('  ')
      Canvas.put(
        screen,
        inner.x,
        footer,
        Text.fit(
          overlay.confirming === null
            ? `${actions === '' ? '' : `${actions}  `}[esc] close`
            : `press ${overlay.confirming} again to run it · any other key cancels`,
          inner.width,
        ),
        overlay.confirming === null ? { ...theme.overlay, ...theme.muted, bg: theme.overlay.bg } : { ...theme.overlay, ...theme.warn, bg: theme.overlay.bg },
      )
      if (overlay.error !== '')
        Canvas.put(screen, inner.x, footer, Text.fit(` ! ${overlay.error}`, inner.width), { ...theme.overlay, ...theme.error, bg: theme.overlay.bg })
      return { cursor: null, rect }
    }
    case 'OpResult': {
      const rect = overlayRect(model, { width: 90, height: model.height - 4 })
      overlayBox(screen, rect, theme, hits)
      const rows = Results.layout(model, overlay).rows
      const width = rect.width - 4
      const visible = rect.height - 3
      // A following log shows its newest lines; anywhere else the scroll is what the reader moved to.
      const start = overlay.follow ? Results.tail(rows.length, visible) : Math.min(Math.max(0, overlay.scroll), Math.max(0, rows.length - visible))
      const title = `${overlay.operation}${overlay.isError ? ' failed' : ''}${overlay.pollMs > 0 ? (overlay.follow ? ' · following' : ' · paused') : ''}`
      Canvas.box(screen, rect, overlay.isError ? theme.error : theme.focusBorder, title)
      rows
        .slice(start, start + visible)
        .forEach((row, index) =>
          Canvas.put(screen, rect.x + 2, rect.y + 1 + index, Text.fit(row.text, width), rowStyle(overlay.isError, row.kind, theme), rect.x + rect.width - 2),
        )
      Canvas.put(
        screen,
        rect.x + 2,
        rect.y + rect.height - 2,
        Text.fit(resultFooter(overlay), width),
        { ...theme.overlay, ...theme.muted, bg: theme.overlay.bg },
        rect.x + rect.width - 2,
      )
      return { cursor: null, rect }
    }
  }
}

/**
 * A patch row's look: additions green and removals red, the same row also carrying its `+`/`-` glyph, so a monochrome
 * terminal reads the diff from the signs. Anything else keeps the overlay's own text color.
 */
const rowStyle = (isError: boolean, kind: ResultRow['kind'], theme: Theme) => {
  if (isError) return { ...theme.overlay, ...theme.error }
  switch (kind) {
    case 'add':
      return { ...theme.overlay, ...theme.ok }
    case 'remove':
      return { ...theme.overlay, ...theme.error }
    case 'hunk':
      return { ...theme.overlay, ...theme.accent }
    case 'file':
      return { ...theme.overlay, ...theme.heading }
    default:
      return theme.overlay
  }
}

/** What the result view's own keys do, and where a following or paused log stands: only the keys that apply. */
const resultFooter = (overlay: Extract<Overlay, { _tag: 'OpResult' }>): string => {
  const keys = ['↑↓ scroll', ...(overlay.patch ? ['n/N hunk'] : []), 'c copy', '[esc] close']
  if (overlay.pollMs === 0) return keys.join(' · ')
  return `${overlay.follow ? 'following' : 'paused'} · f ${overlay.follow ? 'pause' : 'follow'} · ${keys.join(' · ')}`
}

/** The slash completion list, drawn over the timeline's bottom edge right above the composer. */
const drawSlash = (screen: Screen, composer: Rect, model: Model, theme: Theme, hits: Array<Hit>) => {
  if (!Slash.isOpen(model)) return
  const rows = Slash.rows(model)
  const height = Math.min(Math.max(1, rows.length), 8, Math.max(1, composer.y - 2)) + 2
  const rect: Rect = { x: composer.x, y: composer.y - height, width: Math.min(composer.width, 78), height }
  overlayBox(screen, rect, theme, hits)
  Canvas.box(screen, rect, theme.focusBorder, `commands ${rows.length}`)
  drawList(screen, { x: rect.x + 1, y: rect.y + 1, width: rect.width - 2, height: rect.height - 2 }, rows, model.slash.index, theme, hits, 'slash')
}

/**
 * The composer's `@` menu, drawn where the slash list sits: the files of the thread's workspace, the other threads and
 * the agents, the active row marked. The border says how many rows there are, or what could not be listed.
 */
const drawMentions = (screen: Screen, composer: Rect, model: Model, theme: Theme, hits: Array<Hit>) => {
  if (!MentionsMenu.isOpen(model)) return
  const rows = MentionsMenu.rows(model)
  const height = Math.min(Math.max(1, rows.length), 8, Math.max(1, composer.y - 2)) + 2
  const rect: Rect = { x: composer.x, y: composer.y - height, width: Math.min(composer.width, 78), height }
  overlayBox(screen, rect, theme, hits)
  const title = model.mentions.error === '' ? `mentions ${rows.length}` : `mentions · ${model.mentions.error}`
  Canvas.box(screen, rect, theme.focusBorder, title)
  drawList(screen, { x: rect.x + 1, y: rect.y + 1, width: rect.width - 2, height: rect.height - 2 }, rows, model.mentions.index, theme, hits, 'mention')
}

/** The whole frame for a model: pure, so a test renders any state at any size without a terminal. */
export const view = (model: Model, theme: Theme): Frame => {
  const screen = Canvas.create(model.width, model.height)
  const layout = Layout.of(model)
  if (layout.tooSmall) {
    const message = Text.truncate(`need ${Layout.minimum.width}×${Layout.minimum.height}, have ${model.width}×${model.height}`, model.width)
    Canvas.put(screen, Math.max(0, Math.floor((model.width - Text.width(message)) / 2)), Math.floor(model.height / 2), message, theme.warn)
    return { screen, cursor: null, hits: [] }
  }
  const hits: Array<Hit> = []
  if (layout.sidebar !== null) drawSidebar(screen, layout.sidebar, model, theme, hits)
  drawTimeline(screen, layout.timeline, model, theme, hits)
  if (layout.starters !== null) drawStarters(screen, layout.starters, model, theme, hits)
  const composerCursor = drawComposer(screen, layout.composer, model, theme, hits)
  drawSlash(screen, layout.composer, model, theme, hits)
  drawMentions(screen, layout.composer, model, theme, hits)
  drawStatus(screen, layout.status, model, theme, hits)
  const overlay = drawOverlay(screen, model, theme, hits)
  // An overlay owns the screen: the frame it sits on steps back instead of showing through around it.
  if (overlay.rect !== null) Canvas.scrim(screen, overlay.rect, layout.status.y)
  const overlayCursor = overlay.cursor
  const searchCursor =
    model.sidebar.searching && model.focus === 'sidebar' && layout.sidebar !== null && overlayCursor === undefined
      ? {
          x: layout.sidebar.x + 3 + Math.min(layout.sidebar.width - 5, Text.graphemes(model.sidebar.query.text.slice(0, model.sidebar.query.caret)).length),
          y: layout.sidebar.y + 1,
        }
      : null
  return { screen, cursor: overlayCursor !== undefined ? overlayCursor : (searchCursor ?? composerCursor), hits }
}
