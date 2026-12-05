import { Command } from '@effect/ui'
import { Effect, Option, Schema, SchemaGetter, Stream } from 'effect'
import { IslandInstance } from './island.ts'
import { PluginUrl, type PluginUrlValues } from './params.ts'

const where = (): Location | undefined => (typeof globalThis.location === 'undefined' ? undefined : globalThis.location)

/** One parameter's change: a value sets it, `null` removes it, an absent name keeps its place and its value. */
type UrlPatch = Readonly<Record<string, string | null>>

/** Each changed field as the address bar spells it, by field name: `null` for a default, which a link leaves out. */
type FieldTexts = Readonly<Record<string, string | null>>

/** A panel's URL fields: each one a Schema from the text the address bar carries to the value the view reads. */
type PanelUrlFields = Readonly<Record<string, Schema.Codec<unknown, string>>>

/** The values a panel's fields decode to, every one filled in. */
export type PanelUrlValues<Fields extends PanelUrlFields> = Schema.Struct<Fields>['Type']

/** The panel this code runs in (`''` outside one: a slot item, a test host), as the layout names it. */
const instanceId = Effect.map(Effect.serviceOption(IslandInstance), Option.match({ onNone: () => '', onSome: instance => instance.id }))

/**
 * A plugin panel's shareable view state — its filter, sort and search — in the address bar, the plugin's side of the
 * page's `PageUrl`: one declaration names each field, its Schema and its default. Each panel instance writes under its
 * own names (`p.<plugin>.<panel>.<name>`, the layout's panel id), so two panels of one kind keep their own values
 * (rule 7); outside a panel (a slot item, the sidebar list) the names are `p.<plugin>.<name>`, and those are also what
 * every panel of the kind falls back to, so a hand-written link without a panel id still opens the view it names. A
 * value the URL cannot decode reads as its default, never an error; a default is never written, so a link carries only
 * what differs. Drafts, secrets and transient state (an open menu) stay out.
 */
export class PanelUrl<Fields extends PanelUrlFields> {
  readonly plugin: string
  readonly fields: Fields
  readonly defaults: PanelUrlValues<Fields>
  private readonly struct: Schema.Struct<Fields>
  /** Each default as the address bar spells it: what a missing or undecodable parameter reads as. */
  private readonly defaultTexts: Readonly<Record<string, string>>

  /** The Command definition `load` issues, for a scene to resolve with this panel's values. */
  readonly reading
  /** The Command definition `save` issues, for a scene to resolve (`Component.noop`). */
  readonly writing

  private constructor(plugin: string, fields: Fields, defaults: PanelUrlValues<Fields>) {
    this.plugin = plugin
    this.fields = fields
    this.defaults = defaults
    this.struct = Schema.Struct(fields)
    this.defaultTexts = Schema.encodeUnknownSync(this.struct)(defaults)
    this.reading = Command.make(`${plugin}/ReadUrl`, { args: {} }, () => this.open)
    this.writing = Command.make(
      `${plugin}/WriteUrl`,
      // Queued: a burst of keystrokes and a tab pick land in the order they were made, and none blocks the next one.
      { args: { texts: Schema.Record(Schema.String, Schema.NullOr(Schema.String)), mode: Schema.Literals(['push', 'replace']) }, mode: 'queue' },
      ({ texts, mode }) => Effect.map(instanceId, instance => this.commit({ instance, texts, mode })),
    )
  }

  static make<Fields extends PanelUrlFields>(options: {
    readonly plugin: string
    readonly fields: Fields
    readonly defaults: PanelUrlValues<Fields>
  }): PanelUrl<Fields> {
    return new PanelUrl(options.plugin, options.fields, options.defaults)
  }

  /** A set of words as one parameter, `run,session`: what a panel's kind or tag filter writes. */
  static readonly list: Schema.Codec<ReadonlyArray<string>, string> = Schema.String.pipe(
    Schema.decodeTo(Schema.Array(Schema.String), {
      decode: SchemaGetter.transform(text => (text === '' ? [] : text.split(','))),
      encode: SchemaGetter.transform(words => words.join(',')),
    }),
  )

  /** `search` with `patch` applied: `null` removes a parameter, a value sets it, the others keep their order. */
  static apply(options: { readonly search: string; readonly patch: UrlPatch }): string {
    const search = new URLSearchParams(options.search)
    for (const [name, value] of Object.entries(options.patch)) {
      if (value === null) search.delete(name)
      else search.set(name, value)
    }
    const query = search.toString()
    return query === '' ? '' : `?${query}`
  }

  /** The name one field is written under: `p.activity.p3.level`, or `p.activity.level` outside a panel. */
  nameOf(options: { readonly instance: string; readonly name: string }): string {
    return options.instance === '' ? `p.${this.plugin}.${options.name}` : `p.${this.plugin}.${options.instance}.${options.name}`
  }

  /** What one search string carries for one panel, decoded, every field filled in. */
  decode(options: { readonly instance: string; readonly search: string }): PanelUrlValues<Fields> {
    const search = new URLSearchParams(options.search)
    const read = (name: string) => search.get(this.nameOf({ instance: options.instance, name })) ?? search.get(this.nameOf({ instance: '', name }))
    const texts: Record<string, string> = {}
    for (const [name, schema] of Object.entries(this.fields)) {
      const carried = read(name)
      texts[name] = carried !== null && Option.isSome(Schema.decodeUnknownOption(schema)(carried)) ? carried : (this.defaultTexts[name] ?? '')
    }
    return Schema.decodeUnknownSync(this.struct)(texts)
  }

  /**
   * The patch writing one panel's changed fields: a default removes its name, an absent field keeps its value, and a
   * panel's write takes the field over from a panel-less link, whose name goes with it.
   */
  patch(options: { readonly instance: string; readonly values: Partial<PanelUrlValues<Fields>> }): UrlPatch {
    return this.named({ instance: options.instance, texts: this.texts(options.values) })
  }

  /**
   * The Command a view's `init` runs (and a Back or Forward, through `changes`) to read this panel's values into its
   * Model: `$.set(model).run(url.load(values => Message.ReadUrl(values)))`. A view's `init` cannot see which panel it is
   * drawn in; a Command can.
   */
  load<Message>(toMessage: (values: PanelUrlValues<Fields>) => Message) {
    return Command.map(this.reading.make({}), toMessage)
  }

  /** The Command an `update` runs to write this panel's changed fields: `$.evolve({ query }).run(url.save({ q: query }))`. */
  save(values: Partial<PanelUrlValues<Fields>>, mode: 'push' | 'replace' = 'replace') {
    return this.writing.make({ texts: this.texts(values), mode }).pipe(Command.asNoop)
  }

  /**
   * The panel-less values now (`p.<plugin>.<name>`), for state that is one per page and drawn from its first `init`
   * before any Command runs (the thread list): `writeShared` writes them back. A panel reads its own through `load`.
   */
  readShared(): PanelUrlValues<Fields> {
    return this.decode({ instance: '', search: where()?.search ?? '' })
  }

  /** Writes the panel-less values: see `readShared`. */
  writeShared(values: Partial<PanelUrlValues<Fields>>, mode: 'push' | 'replace' = 'replace'): void {
    this.commit({ instance: '', texts: this.texts(values), mode })
  }

  /** This panel's values as the address bar carries them now; the defaults outside a browser. */
  get read(): Effect.Effect<PanelUrlValues<Fields>> {
    return Effect.map(instanceId, instance => this.decode({ instance, search: where()?.search ?? '' }))
  }

  /**
   * This panel's values as it opens: `read`, and a panel-less link (`p.activity.level`, written by hand or by a page
   * outside a panel) is taken over by this panel — moved under its own names, replacing the history entry — so the
   * address bar names each value once and the panel's later changes, defaults included, are the only ones it carries.
   */
  get open(): Effect.Effect<PanelUrlValues<Fields>> {
    return Effect.map(instanceId, instance => {
      const search = where()?.search ?? ''
      const values = this.decode({ instance, search })
      if (instance === '') return values
      const carried = new URLSearchParams(search)
      const claimed: Record<string, string | null> = {}
      for (const name of Object.keys(this.fields)) {
        const linked = carried.get(this.nameOf({ instance: '', name }))
        if (linked === null) continue
        claimed[this.nameOf({ instance: '', name })] = null
        if (!carried.has(this.nameOf({ instance, name }))) claimed[this.nameOf({ instance, name })] = linked
      }
      if (Object.keys(claimed).length > 0) this.navigate(PanelUrl.apply({ search, patch: claimed }), 'replace')
      return values
    })
  }

  /**
   * Writes this panel's changed fields: `push` adds a history entry (a preset, a pick), `replace` refines the current
   * one (a keystroke in a search). An unchanged search touches nothing; a no-op outside a browser.
   */
  write(values: Partial<PanelUrlValues<Fields>>, mode: 'push' | 'replace' = 'replace'): Effect.Effect<void> {
    return Effect.map(instanceId, instance => this.commit({ instance, texts: this.texts(values), mode }))
  }

  /** This panel's values each time Back or Forward changes the address bar under the page. */
  get changes(): Stream.Stream<PanelUrlValues<Fields>> {
    return PluginUrlState.changes.pipe(Stream.mapEffect(() => this.read))
  }

  private texts(values: Partial<PanelUrlValues<Fields>>) {
    return Object.fromEntries(
      Object.entries(values).flatMap(([name, value]) => {
        const schema = this.fields[name]
        if (schema === undefined || value === undefined) return []
        const text = Option.getOrNull(Schema.encodeUnknownOption(schema)(value))
        return [[name, text === null || text === this.defaultTexts[name] ? null : text] as const]
      }),
    )
  }

  private named(options: { readonly instance: string; readonly texts: FieldTexts }): UrlPatch {
    return Object.fromEntries(
      Object.entries(options.texts).flatMap(([name, text]) => [
        ...(options.instance === '' ? [] : [[this.nameOf({ instance: '', name }), null] as const]),
        [this.nameOf({ instance: options.instance, name }), text] as const,
      ]),
    )
  }

  private commit(options: { readonly instance: string; readonly texts: FieldTexts; readonly mode: 'push' | 'replace' }): void {
    const search = where()?.search
    if (search === undefined) return
    this.navigate(PanelUrl.apply({ search, patch: this.named(options) }), options.mode)
  }

  /** Moves the address bar to `next`; an unchanged search touches nothing. */
  private navigate(next: string, mode: 'push' | 'replace'): void {
    const location = where()
    if (location === undefined || typeof globalThis.history === 'undefined' || next === location.search) return
    const url = `${location.pathname}${next}${location.hash}`
    if (mode === 'push') globalThis.history.pushState(null, '', url)
    else globalThis.history.replaceState(null, '', url)
  }
}

/**
 * A plugin island's own URL parameters as live state (`PluginUrl` names them): what the address bar carries now, a
 * write as the page's `PageUrl.write` does one, and Back and Forward. Its own module, so the page's entry, which only
 * names and reads parameters, carries none of it.
 */
export class PluginUrlState {
  /** What the address bar carries for one plugin now; nothing outside a browser (a test, a worker). */
  static current(options: { readonly plugin: string; readonly params: Schema.Struct<Schema.Struct.Fields> }) {
    return PluginUrl.read({ ...options, search: where()?.search ?? '' })
  }

  /**
   * Writes a plugin's parameters into the address bar: `push` adds a history entry, `replace` refines the current one,
   * and an unchanged search touches nothing. A no-op outside a browser.
   */
  static write(options: { readonly plugin: string; readonly values: PluginUrlValues; readonly mode?: 'push' | 'replace' }): void {
    const location = where()
    if (location === undefined || typeof globalThis.history === 'undefined') return
    const next = PanelUrl.apply({ search: location.search, patch: PluginUrl.patch(options) })
    if (next === location.search) return
    const url = `${location.pathname}${next}${location.hash}`
    if (options.mode === 'push') globalThis.history.pushState(null, '', url)
    else globalThis.history.replaceState(null, '', url)
  }

  /** Back and Forward: the address bar changed under the page, so an island reads its parameters again. */
  static readonly changes: Stream.Stream<void> = Stream.suspend(() =>
    typeof globalThis.window === 'undefined'
      ? Stream.empty
      : Stream.fromEventListener<PopStateEvent>(globalThis.window, 'popstate').pipe(Stream.map(() => undefined)),
  )
}
