---
readme: plugins/whiteboard/README.md
recommended: yes
---

Excalidraw whiteboards per thread and project that agents can draw on, read back and export. Off by default.

## Use cases

1. **Ask an agent for a diagram**: it draws boxes and bound arrows with `whiteboard.draw`, and you open the board to move things around.
2. **Attach a diagram to a review**: `whiteboard.export` returns PNG or SVG without a browser.
3. **Explain a system to a newcomer**: ask an agent to draw the services and how requests flow between them on the project's board, then keep the board next to the project for the next person.

## Key settings

1. `whiteboard.maxSceneBytes`: the largest scene one board stores.
