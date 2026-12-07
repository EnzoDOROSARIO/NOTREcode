# How wide should a settings page's content be, and who resizes it?

Owner r70 #4: Settings' shown section was a fixed 880 px column centred in a 1920 px window, and he had asked for it to
be resizable with a wider default on a large screen.

## References

1. **VS Code settings editor** (seen: [settingsEditor2.css](https://github.com/microsoft/vscode/blob/main/src/vs/workbench/contrib/preferences/browser/media/settingsEditor2.css),
   [docs screenshot](https://code.visualstudio.com/docs/configure/settings)): the editor and each row's contents cap at
   `max-width: 1400px` and centre (`margin: auto`), 24 px side padding; the table of contents sits in a split view with a
   draggable sash and hides under a narrow width (`.narrow-width`). Controls keep their own widths (text 420 px, enum
   320 px), so the content grows into whitespace on the right rather than stretching inputs. No handle on the content's
   own width: it follows the editor's width up to 1400 px.
2. **Linear settings** _(recall, not re-checked)_: a fixed narrow centred column (about 640 px) beside the settings
   navigation; no resize.

| element                    | best at it | maocode before            | verdict                                                                      |
| -------------------------- | ---------- | ------------------------- | ---------------------------------------------------------------------------- |
| content cap on a wide pane | VS Code    | 880 px fixed              | adapt: grows with the pane, `max(880px, min(1200px, 75cqi))`                 |
| list / content boundary    | VS Code    | splitter, per panel       | keep                                                                         |
| user-chosen content width  | nobody     | none                      | build (owner's ask): a handle on the content's right edge, per panel, kept   |
| sash look                  | VS Code    | splitter shows its rule   | copy for the new handle: invisible until hovered or focused                  |
| phone / narrow pane        | VS Code    | list above section        | keep: no handle in a stacked pane                                            |

## What maocode does now

1. The shown section's content defaults to 880 px and grows with a wide pane up to 1200 px (VS Code's 1400 px cap less
   the section list beside it).
2. Its right edge is a handle (`role="separator"`): drag it (the centred content grows both ways from its middle), the
   arrows nudge it (Shift further), Home or a double-click resets it. 560–2400 px.
3. Each Settings panel keeps its own content width and its list width, on this device, across reloads
   (`maocode.settings.widths`). The Settings tab and the Settings dialog share the layout, so both have it; a section
   kept in the sidebar as its own tab draws without the layout and is unchanged.

Captures: `apps/web/artifacts/r70-settings-width/sheet-{1280,390,1920}.png` (main | after | VS Code).

## Not done

1. The visual council of replicate-best §5 did not run in this change: ⚠ unscored.
