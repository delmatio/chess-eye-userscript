# Chess Eye — userscript

Stockfish 10 running inside the page, arrows over the board on taketaketake.com. Nothing leaves the device.

- `eye.user.js` — the userscript (board reader, arrow renderer, engine client)
- `engine.js` — Stockfish 10 asm.js worker, loaded by URL at runtime

## Install on iPhone

1. App Store → **Userscripts** (free, by quoid) → install, open once.
2. Settings → **Safari** → **Extensions** → **Userscripts** → turn on, allow on `taketaketake.com`.
3. Open the raw `eye.user.js` link in Safari, tap **aA** → **Userscripts** → **Install**.

## Install on desktop

Tampermonkey or Violentmonkey, then paste the raw file contents into a new script and save.

## What it does

- Finds the board (canvas or DOM) and reads the position from React state or from the squares.
- Boots Stockfish in a blob worker, MultiPV 3, depth 12, 1.5 s cap.
- Picks one move from the pool around the best (`PICK.allowance` = 90 cp), weighted by
  centipawn loss, with a deliberate dip every 9th position. The pick is pinned to the FEN,
  so the arrow never jitters while you think.
- Draws the recommendation first with a landing-square wash, a halo, a rank badge and a
  score chip; two runners-up follow in yellow and orange.

## Gestures

| Gesture | Action |
| --- | --- |
| 3 fingers, triple tap | hide / show the whole HUD |
| 2 fingers, double tap | re-roll the recommendation |
| 4 fingers, single tap | flip the arrow mirror by hand |

Desktop: `Ctrl+Shift+H` HUD, `Ctrl+Shift+M` re-roll, `Ctrl+Shift+F` mirror.

## Notes

- The engine downloads once from jsDelivr and is cached by the browser.
- Board orientation comes from the board component props (`orientation`, then `flipped`),
  with a DOM fallback. If the site ever draws it the other way round, the four-finger tap
  bends the mirror until reload.
