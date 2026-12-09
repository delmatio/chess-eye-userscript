# Chess Eye — userscript

Stockfish 19 Lite WASM (with automatic offline Stockfish 10 asm.js fallback) running inside the page, four ranked arrows and desktop headphone voice prompter over the board on **taketaketake.com**, **chess.com**, **lichess.org**, **chess24.com**, **chesstempo.com**, **chessarena.com**, **worldchess.com**, and **chesskid.com**. Nothing leaves the device.

- `chess-eye.user.js` — the userscript (board reader, arrow renderer, engine client)
- `eye.user.js` — same file at the old path, kept so earlier installs keep updating
- `engine19.js` / `engine19.wasm` — Stockfish 19 Lite single-threaded WASM worker (~1.85 MB)
- `engine.js` — Stockfish 10 asm.js fallback worker, loaded if WASM is unavailable

## Install on iPhone

1. App Store → **Userscripts** (free, by quoid) → install, open once.
2. Settings → **Safari** → **Extensions** → **Userscripts** → turn on, allow on `taketaketake.com`.
3. Open this link in Safari, tap **aA** → **Userscripts** → **Install**:

   ```
   https://raw.githubusercontent.com/delmatio/chess-eye-userscript/refs/heads/main/chess-eye.user.js
   ```

The link must end in `.user.js` and must not carry a query string — the extension only offers
the install sheet for a plain script URL. The `/refs/heads/main/` form is deliberate: the short
`/main/` path is served from a CDN cache that can hold an old build for minutes, and that cache
is keyed by the exact URL.

If the sheet still shows an old version, the copy is cached inside the extension: delete the
installed script first, then open the link again.

## Install on desktop

Tampermonkey or Violentmonkey, then paste the raw file contents into a new script and save.

## What it does

- Finds the board (canvas or DOM) and reads the position from React state or from the squares.
- Boots Stockfish in a blob worker (two-pass deep + wide search, ~0.4–1 s).
- Supports **3 live modes** from the floating pill bar:
  - **Выигрыш (`win`)**: deep top moves (`#1` best, `#2` good) with slight natural variation among near-equal winning moves and clear contrast on bad/awful moves.
  - **Легит (`legit`, default)**: plays like a human, not like an engine — prefers natural moves (castling, development), avoids naive pawn-guarded traps, tightens technique cleanly in simplified endgames, keeps critical defensive saves, shows a human think-time pacing cue (`⏳` / `✓`) plus live estimated session accuracy (`~XX%`), and always suggests obvious captures/recaptures, queen promotions, and mates-in-1. Tapping **Легит**
    again cycles **75% → 83% → 90%**. The number is how often the engine move survives:
    - `75%` — slips up to ~1.5 pawns, one move in four.
    - `83%` — slips up to ~0.8 pawn, one move in six.
    - `90%` — slips up to ~0.3 pawn, one move in ten.
    The three levels always stay ordered: the same position gives the same roll, and the
    dial only moves the target, so 75% can never come out stronger than 90%.
  - **Проигр. (`lose`)**: wide scan across legal moves to suggest gradual, natural-looking losing slips (without dumping pieces all at once), alongside a heavy blunder and worst line for reference.
- **Stealth Hold-to-Peek**: positions still analyse continuously in the background, while arrows and the HUD stay completely hidden until you press and hold the corner zone (bottom-left `68×68` zone with `safe-area-inset` padding and a `6px` dot inset `16px` from Safari's rounded corner). Release and everything disappears in `0 ms`. While holding the corner, you can tap the HUD with a second finger or slide horizontally from the corner to switch modes (`Выигрыш ↔ Легит 75%/83%/90% ↔ Проигр.`).
- Clean **Chess.com Game Review** style SVG overlay: dominant, thicker cobalt-blue/orange primary arrow with white specular highlight rendered above dimmer alternative lines, translucent destination square highlight (blue for quiet moves, rose/pink with target ring for captures/mates), embedded original Chess.com PNG move classification badges (`!!`, `★`, `!`, `✓`, `📖`, `→`, `?!`, `?`, `??`) driven directly from Stockfish 19 Lite Expected Points, offline ECO opening book (`A00–E99`), and true piece-sacrifice detection, live `SF19`/`SF10` engine badge in the HUD, and frosted eval pills underneath each move.

## Controls & Gestures

| Gesture / Control | Action |
| --- | --- |
| Bottom-left corner (hold) | Hold to peek arrows + HUD; slide horizontally to cycle modes; release to hide immediately |
| Floating pill bar | Switch **Выигрыш / Легит / Проигр.**, cycle Legit `%`, pacing cue (`⏳`/`✓`), live accuracy (`~XX%`), pin/hold (`🔒`/`📌`), mirror (`↻`), hide (`✕`), or drag anywhere |
| 3 fingers, triple tap | hide / show everything (including the corner speck) |
| 4 fingers, single tap | flip the arrow mirror by hand |

Desktop: hold `` ` `` (`Ё`) to peek — while holding, press `1`/`2`/`3`/`M`/`P`/`V`/`R`/`F` or scroll mouse wheel to switch modes; layout-independent shortcuts `Ctrl+Shift+1/2/3` direct mode, `Ctrl+Shift+M` cycle mode, `Ctrl+Shift+V` toggle Russian voice prompter in headphones (`🔊`/`🔇`, default on desktop, off on mobile), `Ctrl+Shift+R` repeat spoken move, `Ctrl+Shift+P` toggle hold/pin, `Ctrl+Shift+H` HUD, `Ctrl+Shift+F` mirror.

## Notes

- The engine downloads once from jsDelivr and is cached by the browser.
- Board orientation comes from the board component props (`orientation`, then `flipped`),
  with a DOM fallback. If the site ever draws it the other way round, the four-finger tap
  bends the mirror until reload.
- Legit levels are seeded per position and per session: the same position keeps the same
  arrow while you play it, but a page reload picks a fresh roll.
