# @maocode/side-chat

A side chat about the current thread (VISION 3.24): a child conversation that reads that thread's transcript as
read-only context, answers in its own thread, and never posts into the parent unless the user copies one answer over.

## Operations

| Operation              | What it does                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `threads.side.open`    | Opens the side chat of one thread and reads it; a parent keeps one side chat, so opening again reuses it.                                                    |
| `threads.side.ask`     | Asks a question in the side chat: the question enters the side thread with the parent transcript as context, and the side thread's agent turn answers there. |
| `threads.side.promote` | Copies one side-chat answer into the parent as a note, attributed to the caller, marked with the `side-chat.note` part.                                      |

The parent transcript is read with `messages.list` and never written: `threads.side.open` and `threads.side.ask` post
only into the side thread, and the only write into the parent is `threads.side.promote`'s note.

## Surfaces

1. Web: the side panel, opened from the thread header or the palette (`Ask in a side chat`), 390 px as a sheet.
2. TUI: the `side` screen (`/side`), rows are the side chat's messages, `a` asks and `p` promotes.
3. CLI, MCP and agents: `mao threads side open|ask|promote`, the exposed tools of the same three operations.

## Settings

`plugins.builtin.side-chat`: `transcriptChars` (default 12000) and `transcriptMessages` (default 40), the bounds of the
context one question carries. One message keeps 1500 characters.

## Tests

`plugins/side-chat/test/side-chat.test.ts` boots the local runtime with SQLite and a scripted model: it proves one side
chat per parent, that opening and asking post nothing into the parent, that the transcript travels into the side thread,
and that promotion copies exactly one visible note while refusing a message from elsewhere.
