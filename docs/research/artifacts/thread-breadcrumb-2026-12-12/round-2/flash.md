OUGABOUGA

**SHOWCASE**

**1. Changes, ranked**
1. ⌄ carries two meanings. Parent crumb opens parent, but ⌄ on the current title opens the parent's sub-threads — siblings sit on the wrong segment. Give siblings to the parent crumb (`⌥←/→`), and let the title ⌄ open the current thread's own children (`⌥↓`). One control, one meaning.
2. Machine rule breaks on phone. "Only when other than my machine" — web app on phone has no local machine, so chip always shows or never. Rule should be: differs from last thread opened on this device; phone keeps it in ⋯, icon only. Also cover same-host, different worker.
3. Chip order undefined. PR, ticket, backlog, workstream — pick one rule (provenance first, or PR > ticket > backlog > workstream). "The rest in +N" needs a stable sort or chips jump.
4. Phone ⋯ must hold machine, refs, and collapsed ancestors. Otherwise 390 loses the tree entirely, since `…` crumb has no slot there.

**2. Drop / keep**
- Drop: type-ahead filter in the sibling menu. Six entries: arrows plus first-letter is enough; a filter adds a focus trap and eats 44 px.
- Drop: my sibling counter and per-machine colour border (already cut, agree).
- Keep: parent opens at the spawning message; icon plus short id chips; conditional machine chip on desktop; single row; no helper text; 44 px targets; links open in place; `…` menu for deep trees.

**3. Score: 8/10.** Sound skeleton. Loses two points for the double-duty ⌄ and the phone machine rule.

**FEEDBACK NEEDED**
1. Who owns siblings: the parent crumb or the title ⌄? I argued parent crumb — confirm before it hardens.
