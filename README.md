# Chess Eye — userscript

Stockfish 10 running inside the page, four ranked arrows over the board on taketaketake.com. Nothing leaves the device.

- `chess-eye.user.js` — the userscript (board reader, arrow renderer, engine client)
- `eye.user.js` — same file at the old path, kept so earlier installs keep updating
- `engine.js` — Stockfish 10 asm.js worker, loaded by URL at runtime

## Install on iPhone

1. App Store → **Userscripts** (free, by quoid) → install, open once.
2. Settings → **Safari** → **Extensions** → **Userscripts** → turn on, allow on `taketaketake.com`.
3. Open the raw `chess-eye.user.js` link in Safari, tap **aA** → **Userscripts** → **Install**.

The link must end in `.user.js` and must not carry a query string — the extension only offers
the install sheet for a plain script URL.

If the sheet still shows an old version, the copy is cached inside the extension: delete the
installed script first, then open the link again.

## Install on desktop

Tampermonkey or Violentmonkey, then paste the raw file contents into a new script and save.

## What it does

- Finds the board (canvas or DOM) and reads the position from React state or from the squares.
- Boots Stockfish in a blob worker, MultiPV 6, depth 11, 1 s cap.
- Ranks the engine lines by value and draws four arrows:

| Arrow | Line | Colour |
| --- | --- | --- |
| 1 | best | green |
| 2 | good (2nd) | yellow |
| 3 | bad (4th) | orange |
| 4 | awful (6th) | red |

Every arrow carries its eval on a dark plate pinned to the middle of its own shaft
(`+0.9`, `-0.5`, `#3` for mate), pushed off the line so it never covers the arrow.

All four arrows share one geometry — same shaft width, same head, same alpha — and
appear with a short neon bloom: the shaft draws itself tail to head, the head and the
eval chip fade in a beat later, staggered 70 ms per arrow.

## Gestures

| Gesture | Action |
| --- | --- |
| 3 fingers, triple tap | hide / show the whole HUD |
| 4 fingers, single tap | flip the arrow mirror by hand |

Desktop: `Ctrl+Shift+H` HUD, `Ctrl+Shift+F` mirror.

## Notes

- The engine downloads once from jsDelivr and is cached by the browser.
- Board orientation comes from the board component props (`orientation`, then `flipped`),
  with a DOM fallback. If the site ever draws it the other way round, the four-finger tap
  bends the mirror until reload.
