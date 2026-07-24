# Liuqi public chat

This directory is the static interaction frontend served at `vtuber.nowob.me`.

- `index.html`, `styles.css`, and `app.js` provide the public chat experience.
- `runtime-config.js` points only to the public HTTPS runtime. It never contains provider keys.
- Each browser receives an isolated, short-lived conversation session.
- The public site does not expose nowob's private memory, creator tools, or portfolio evidence.
- When the runtime is offline, the page says so honestly instead of generating canned replies.

Gemini, TTS, Discord, YouTube, and VTube Studio credentials remain on the runtime machine.
