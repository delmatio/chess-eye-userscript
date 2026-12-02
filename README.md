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
- Boots Stockfish in a blob worker (two-pass deep + wide search, ~0.4–1 s).
- Supports **3 live modes** from the floating pill bar:
  - **Победа (`win`)**: deep top moves (`#1` best, `#2` good) + clear contrast on bad/awful moves.
  - **Легит (`legit`, default)**: human-like move selection (cycles **75% / 83% / 90%** by tapping **Легит** again) to avoid 100% engine-accuracy patterns while still spotting obvious recaptures and mates-in-1.
  - **Проигр. (`lose`)**: wide scan across legal moves to suggest graded losing options from subtle inaccuracies to a natural-looking blunder or fastest throw.
- Smooth curved SVG arrows for knight moves and overlapping corridors, gentle gradients with a crisp dark rim, and collision-free eval pills.

## Controls & Gestures

| Gesture / Control | Action |
| --- | --- |
| Floating pill bar | Switch **Победа / Легит / Проигр.**, cycle Legit `%`, flip mirror (`↻`), hide (`✕`), or drag anywhere |
| 3 fingers, triple tap | hide / show the whole HUD and arrows |
| 4 fingers, single tap | flip the arrow mirror by hand |

Desktop: `Ctrl+Shift+H` HUD, `Ctrl+Shift+F` mirror, `Ctrl+Shift+M` cycle mode, `Ctrl+Shift+1/2/3` direct mode.

## Notes

- The engine downloads once from jsDelivr and is cached by the browser.
- Board orientation comes from the board component props (`orientation`, then `flipped`),
  with a DOM fallback. If the site ever draws it the other way round, the four-finger tap
  bends the mirror until reload.
