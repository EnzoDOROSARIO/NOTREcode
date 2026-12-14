---
readme: plugins/tweet-context/README.md
recordings: plugins/tweet-context/artifacts/tweet-context.txt, plugins/tweet-context/artifacts/animations-frames.txt
---

Two agent tools for visual references. `tweets.context` reads a public X post — text, photos, the quoted post, the author's own thread replies and stills from its video — through the FxEmbed API, so you can hand an agent a link instead of screenshots. `animations.frames` reads a local screen recording, video or GIF and answers when each motion starts and ends, which part of the frame moves, the nearest CSS timing function and key frames, so an agent can rebuild the animation in code. Images are stored as artifacts and reach vision models automatically. Off by default: `notre plugins enable tweet-context`.

## Use cases

1. **"Build this" from a post**: paste an x.com link with a UI demo; the agent gets the text, the screenshots and stills from the video, and the author's follow-ups that explain it.
2. **Reverse engineer an animation**: record the animation you like, then `notre animations frames clip.mp4`; the agent gets the timing (`ease-out`, 0.32 s) and the frames before, during and after each motion.
3. **Keep the thread, not just the first post**: up to 12 same-author follow-ups come back in order; replies from other people are left out.

## Key settings

1. `tweet-context.ffmpeg`: the command that runs ffmpeg (`["ffmpeg"]` from PATH by default; `["comma", "ffmpeg"]` runs it from nixpkgs). Video stills and animations need it; post text and photos do not.
