# Chess Eye — userscript

Top-3 Stockfish arrows over the board on taketaketake.com, running entirely on the device.

- `eye.user.js` — the userscript (board reader, arrows, engine client)
- `engine.js` — Stockfish 10 asm.js worker, loaded by URL at runtime

## Install on iPhone

1. App Store → **Userscripts** (free, by quoid) → install, open once.
2. Settings → **Safari** → **Extensions** → **Userscripts** → turn on, allow on `taketaketake.com`.
3. Open the raw `eye.user.js` link in Safari, tap the **aA** icon → **Userscripts** → **Install**.

## What it does

- Finds the board (canvas or DOM), reads the position from React state or from the squares.
- Boots Stockfish in a blob worker, MultiPV 3, depth 12, 1.5 s cap.
- Draws three arrows in an SVG layer on top of the page: green, yellow, orange, with scores.

## Notes

- The engine downloads once from jsDelivr and is cached by the browser.
- Worker freedom depends on the page CSP; this site only sets `frame-ancestors`.
