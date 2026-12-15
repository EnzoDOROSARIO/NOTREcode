# Skills › Show: the instructions follow the skill asked for last

Settings › Skills reads one skill's instructions at a time (`apps/web/src/web/views/islands/skills-component.ts`,
`LoadDetail` → `skills.get`). The answer could land after the person moved on, and the section drew it anyway: Back over
an open skill kept its instructions for a moment, a second row's Show could be overwritten by the first row's slower
answer, and a failure for a skill Back had closed showed as the section's error.

The section now keeps the skill it asked for (`requested`) apart from the detail it draws (`detail`). `LoadedDetail`
carries the skill's own name — the tag the update checks — and a `FailedDetail` carries the name it failed for, so an
answer for a skill the section no longer waits on changes nothing. Opening a skill (Show, or Forward to `?skill=`)
clears the instructions it replaces and draws a reading row naming the skill it waits on; Back or a cleared URL waits
on nothing, so the reading row and the obsolete answer both go. The address bar's ownership is unchanged: `skill` and
`skillsQ` are still written by the view alone (`url-state.ts`), and a dropped answer never writes them back.

## Proof

`apps/web/test/h3-skills-history-race.effect.test.ts` — four cases, no mocks:

1. request A, Back (`OpenedByUrl` with no name) before the answer, then deliver A's detail and A's failure: no
   instructions, no error, and `skill` stays absent from the address bar;
2. A→B: the earlier answer, arriving while the section waits on B, is not drawn, and B is;
3. the mounted section: alpha's instructions are on screen, beta's Show replaces them with the reading row, and no
   stale instructions remain;
4. the mounted section after Back: no reading row, no detail, and a late answer draws nothing and raises no alert.

Red on the previous revision: `LoadedDetail` accepted any detail (`skills-component.ts`), the Model had no
`requested`, and no reading row existed — the three assertions failed. Green after the change.

## Captures

The four cells are one scripted scratch instance (scripted model, no tokens) on the Skills section, two real skill
folders under the scratch home, Show on the first row then Back, settled on `[data-skill-loading]` / the row's own
`[data-skill-detail]`:

| File                | Viewport | Scheme | Settles on                                   |
| ------------------- | -------- | ------ | -------------------------------------------- |
| `desktop-light.png` | 1280×800 | light  | the reading row for the Show just pressed    |
| `desktop-dark.png`  | 1280×800 | dark   | the same, after `notre config set web.theme` |
| `phone-light.png`   | 390×844  | light  | the same, touch emulation                    |
| `phone-dark.png`    | 390×844  | dark   | the same, after the theme change             |

Not captured here: this work order ran on the owner's interactive Mac, where the fleet executor is told not to start
browsers or builds, so the four PNGs are pending a capture host. The behaviour above is proven by the effect test, which
needs no browser; a phone capture would only add the rendered reading row at 390 px, not a claim the test does not
already pin.
