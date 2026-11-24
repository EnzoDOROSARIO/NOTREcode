import { layoutActions } from '@maocode/docklayout/actions'
import { Message as LayoutMessage } from '@maocode/docklayout'
import { type PageAction, pageAction } from '@maocode/webmcp/contracts'
import { Schema } from 'effect'
import type { ShellMessage, ShellMessages } from './main.ts'
import { shellKinds } from './layout.ts'
import { themeModes, themeNames } from './theme.ts'
import { Message as ThemeMessage } from './views/theme.ts'

/**
 * The shell's UI-only actions, declared once as data: each sends the Messages the matching click or key sends, so an
 * agent (WebMCP, `page.<name>`) and a test drive the real update instead of CSS selectors. The layout's own actions
 * (`layoutActions`, @maocode/docklayout) are lifted into the shell's `GotPanelsMessage`. A control drawn without an
 * entry here is a gap: add the action next to it. Loaded with the WebMCP bridge only.
 */
export const shellPageActions = (m: ShellMessages): ReadonlyArray<PageAction<ShellMessage>> => [
  pageAction({
    name: 'thread.new',
    title: 'New thread',
    description: 'Shows the new-thread page in the focused thread tab; the next message sent there creates the thread.',
    input: Schema.Struct({}),
    messages: () => [m.PaletteRan({ action: { _tag: 'NewThread' } })],
  }),
  pageAction({
    name: 'thread.open',
    title: 'Open a thread',
    description:
      'Shows a thread (`threads.list` / `threads.search` give ids) in the focused thread tab, or in a new tab beside it with `newTab: true`. The thread is not changed.',
    input: Schema.Struct({ threadId: Schema.String, title: Schema.optionalKey(Schema.String), newTab: Schema.optionalKey(Schema.Boolean) }),
    messages: (input): ReadonlyArray<ShellMessage> =>
      input.newTab === true
        ? [
            m.GotPanelsMessage({
              message: LayoutMessage.OpenedPanel({
                kind: shellKinds.thread,
                params: { threadId: input.threadId },
                ...(input.title === undefined ? {} : { title: input.title }),
              }),
            }),
          ]
        : [m.PaletteRan({ action: { _tag: 'SwitchThread', threadId: input.threadId, title: input.title ?? '' } })],
  }),
  pageAction({
    name: 'settings.open',
    title: 'Open settings',
    description: 'Opens the Settings dialog on its current tab and reads its sections again.',
    input: Schema.Struct({}),
    messages: () => [m.OpenedSettings()],
  }),
  pageAction({
    name: 'settings.tab',
    title: 'Open settings as a tab',
    description: 'Moves Settings from its dialog into the layout as a Settings panel (it splits, moves and docks like any tab).',
    input: Schema.Struct({}),
    messages: () => [m.OpenedSettingsTab()],
  }),
  pageAction({
    name: 'theme.choose',
    title: 'Choose the theme',
    description:
      "Paints the page light, dark or following the system, and/or with a built-in theme (default, warm, contrast); saved as the installation's web.theme. Run only when the user asked.",
    input: Schema.Struct({ mode: Schema.optionalKey(Schema.Literals(themeModes)), name: Schema.optionalKey(Schema.Literals(themeNames)) }),
    messages: input => [
      m.GotThemeMessage({
        message: ThemeMessage.Chose({ ...(input.mode === undefined ? {} : { mode: input.mode }), ...(input.name === undefined ? {} : { name: input.name }) }),
      }),
    ],
  }),
  pageAction({
    name: 'picker.open',
    title: 'Open the agent and model picker',
    description: "Opens the picker of the focused thread's agent and model; the choice itself is the user's.",
    input: Schema.Struct({}),
    messages: () => [m.PaletteRan({ action: { _tag: 'ChangeModel' } })],
  }),
  pageAction({
    name: 'palette.open',
    title: 'Open the command palette',
    description: 'Opens the command palette (⌘K), with `query` typed into it when given.',
    input: Schema.Struct({ query: Schema.optionalKey(Schema.String) }),
    messages: input => [m.OpenedPalette(), ...(input.query === undefined ? [] : [m.PaletteTyped({ value: input.query })])],
  }),
  pageAction({
    name: 'palette.tool',
    title: "Open an operation's form in the palette",
    description:
      'Opens the palette on the generated form of one exposed operation, for the user to fill in and run. To run an operation yourself, call its own tool instead.',
    input: Schema.Struct({ operation: Schema.String }),
    messages: input => [m.OpenedPalette(), m.PaletteRan({ action: { _tag: 'OpenTool', operation: input.operation } })],
  }),
  pageAction({
    name: 'overlays.dismiss',
    title: 'Close the palette or picker',
    description: 'Closes the open command palette or picker, as Escape does.',
    input: Schema.Struct({}),
    messages: () => [m.DismissedOverlays()],
  }),
  pageAction({
    name: 'menu.toggle',
    title: 'Show or hide the app menu',
    description:
      'Opens or closes the app menu (Settings, theme, connection) on a phone-sized page; a wide page shows them at the foot of the left rail. The sidebars themselves are layout areas (layout actions toggleLeft / toggleRight).',
    input: Schema.Struct({}),
    messages: () => [m.ToggledSidebar()],
  }),
  ...layoutActions.map((action): PageAction<ShellMessage> => ({
    ...action,
    messages: input => {
      const messages = action.messages(input)
      return typeof messages === 'string' ? messages : messages.map(message => m.GotPanelsMessage({ message }))
    },
  })),
]
