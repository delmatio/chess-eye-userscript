// ==UserScript==
// @name         Chess Eye
// @namespace    com.killywilliy.chesseye
// @version      1.9.0
// @description  Reads the board, runs Stockfish, draws move arrows with pick/score
// @author       killywilliy
// @match        https://taketaketake.com/*
// @match        https://*.taketaketake.com/*
// @updateURL    https://raw.githubusercontent.com/delmatio/chess-eye-userscript/main/eye.user.js
// @downloadURL  https://raw.githubusercontent.com/delmatio/chess-eye-userscript/main/eye.user.js
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

window.__eyeEngineUrl = "https://cdn.jsdelivr.net/gh/delmatio/chess-eye-userscript@main/engine.js";
window.__eyeReportUrl = "";

// ChessEye reader. Injected at documentStart into the main frame.
//
// Two ways to know the position, tried in this order:
//   1. React state — the site keeps a chess.js instance in the component tree.
//      Works for canvas/WebGPU boards where nothing is in the DOM.
//   2. DOM reading — squares and pieces as elements. Works for plain sites.
//
// Either way the arrows are drawn as SVG in our own fixed layer over the board.
(() => {
  if (window.__eye) return;

  const DEPTH = 12;
  const MOVETIME = 1500;
  const COLORS = ["#35e08a", "#ffd75e", "#ff8a4c"];

  // The picker leans on the top three but does not worship the first one: a
  // move within `allowance` centipawns can take it, and every `dipEvery`
  // positions the pool widens for one deliberately human-looking choice.
  const PICK = {
    allowance: 90,
    dipAllowance: 180,
    dipEvery: 9,
    temperature: 38,
  };

  const LEGIT = { fen: null, pick: null, count: 0 };

  const FILES = "abcdefgh";
  const FEN_SHAPE = /^[rnbqkpRNBQKP1-8]+(\/[rnbqkpRNBQKP1-8]+){7} [wb] /;

  const EYE = (window.__eye = {
    version: 2,
    fen: null,
    turn: "w",
    flipped: false,
    orientation: null,
    flipOverride: null,
    moves: [],
    pick: null,
    best: null,
    status: "boot",
    source: null,
    board: null,
    rect: null,
    lastLog: "",
    log: [],
    hidden: false,
  });

  const log = (...parts) => {
    const line = parts.join(" ");
    EYE.lastLog = line;
    EYE.log.push(line);
    if (EYE.log.length > 40) EYE.log.shift();
    try {
      window.webkit.messageHandlers.eyeLog.postMessage(line);
    } catch (_) {
      /* no bridge, page console only */
    }
    console.log("[eye]", line);
  };

  // ---------------------------------------------------------------- report

  // Remote eyes for the bench: the phone has no console we can read from
  // Windows, so the script posts its own state to a throwaway endpoint.
  let reportAt = 0;
  let dumpOnce = false;

  function report(reason) {
    const url = window.__eyeReportUrl;
    if (!url) return;
    const now = performance.now();
    if (now - reportAt < 2500) return;
    reportAt = now;

    let body;
    try {
      body = JSON.stringify({
        reason,
        href: String(location.href),
        status: EYE.status,
        source: EYE.source,
        fen: EYE.fen,
        turn: EYE.turn,
        flipped: EYE.flipped,
        moves: EYE.moves.map((m) => m.uci),
        board: EYE.board
          ? String(EYE.board.tagName).toLowerCase() + "." + String(EYE.board.className).slice(0, 80)
          : null,
        dump: !dumpOnce && EYE.board ? fiberDump(EYE.board, 34) : null,
        canvases: Array.from(document.querySelectorAll("canvas")).slice(0, 4).map((c) => {
          const r = c.getBoundingClientRect();
          return String(c.width) + "x" + String(c.height) + "@" + Math.round(r.width) + "x" + Math.round(r.height) + "." + String(c.className).slice(0, 40);
        }),
        log: EYE.log.slice(-10),
        view: String(window.innerWidth) + "x" + String(window.innerHeight),
        ua: navigator.userAgent,
      });
      if (EYE.board) dumpOnce = true;
    } catch (error) {
      return;
    }

    try {
      fetch(url, {
        method: "POST",
        mode: "no-cors",
        headers: { "Content-Type": "text/plain" },
        body,
      }).catch(() => {});
    } catch (_) {
      /* network is a luxury */
    }
  }

  // ---------------------------------------------------------------- badge
  let badgeEl = null;
  let readySince = 0;

  function badge() {
    if (!document.documentElement) return;
    if (EYE.hidden) {
      if (badgeEl) badgeEl.style.display = "none";
      return;
    }

    // Once arrows are on the board the badge has done its job: fade it out and
    // leave the game alone. Anything that breaks brings it straight back.
    const ok = EYE.status === "ready" && EYE.moves.length > 0;
    if (ok) {
      if (!readySince) readySince = performance.now();
      if (performance.now() - readySince > 5000) {
        if (badgeEl) badgeEl.style.display = "none";
        return;
      }
    } else {
      readySince = 0;
    }

    if (!badgeEl || !badgeEl.isConnected) {
      badgeEl = document.createElement("div");
      badgeEl.id = "__eye_badge";
      badgeEl.style.cssText = [
        "position:fixed",
        "left:6px",
        "top:6px",
        "z-index:2147483647",
        "font:600 10px/1.25 ui-monospace,Menlo,monospace",
        "color:#22dc78",
        "background:rgba(0,0,0,.62)",
        "padding:2px 5px",
        "border-radius:4px",
        "pointer-events:none",
        "max-width:72vw",
        "white-space:pre-wrap",
        "text-shadow:0 1px 2px #000",
      ].join(";");
      document.documentElement.appendChild(badgeEl);
    }
    badgeEl.style.display = "block";
    const lines = [
      `eye ${EYE.status}`,
      EYE.source ? `src ${EYE.source}` : "",
      EYE.fen ? EYE.fen.split(" ").slice(0, 5).join(" ") : "",
      EYE.fen ? `turn=${EYE.fen.split(" ")[1]} flip=${EYE.flipped}${EYE.flipOverride === null ? "" : " (manual)"} orient=${EYE.orientation || "?"}` : "",
      EYE.moves.length ? EYE.moves.map((m) => m.uci).join(" ") : "",
      EYE.pick && EYE.best && EYE.pick !== EYE.best ? `pick ${EYE.pick} · best ${EYE.best}` : "",
      EYE.lastLog ? `> ${EYE.lastLog}` : "",
    ].filter(Boolean);
    badgeEl.textContent = lines.join("\n");
  }

  // ---------------------------------------------------------------- board

  const SELECTORS = [
    "chess-board",
    "wc-chess-board",
    "cg-board",
    ".cg-board",
    "[data-board]",
    "[class*='board-container']",
    "[class*='BoardContainer']",
    "[class*='chessboard']",
    "[class*='Chessboard']",
  ];

  function boxOf(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 160 || r.height < 160) return null;
    const ratio = r.width / r.height;
    if (ratio < 0.82 || ratio > 1.22) return null;
    return r;
  }

  function looksSquare(el) {
    return boxOf(el) !== null;
  }

  // A canvas board is the whole board: no children to inspect.
  function findCanvasBoard() {
    if (!document.body) return null;
    let best = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll("canvas")) {
      const r = boxOf(el);
      if (!r) continue;
      const area = r.width * r.height;
      if (area > bestArea) {
        best = el;
        bestArea = area;
      }
    }
    return best;
  }

  function findDomBoard() {
    if (!document.body) return null;
    for (const sel of SELECTORS) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (const el of nodes) {
        if (looksSquare(el)) return el;
      }
    }

    let best = null;
    let bestArea = 0;
    for (const el of document.body.querySelectorAll("div, svg")) {
      if (!looksSquare(el)) continue;
      if (el.querySelectorAll("*").length < 32) continue;
      const r = el.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) {
        best = el;
        bestArea = area;
      }
    }
    return best;
  }

  function findBoard() {
    return findCanvasBoard() || findDomBoard();
  }

  // ---------------------------------------------------------------- react state

  function fiberOf(el) {
    const key = Object.keys(el).find((name) => name.startsWith("__reactFiber$"));
    return key ? el[key] : null;
  }

  function looksFen(text) {
    return typeof text === "string" && text.length < 130 && FEN_SHAPE.test(text.trim());
  }

  // chess.js exposes the truth through fen(); some wrappers keep a plain string.
  function fenOf(value) {
    if (!value || typeof value !== "object") return null;
    if (typeof value.fen === "function") {
      try {
        const fen = value.fen();
        if (looksFen(fen)) return fen.trim();
      } catch (_) {
        /* not a chess.js instance */
      }
    }
    if (looksFen(value.fen)) return value.fen.trim();
    return null;
  }

  function flippedOf(props) {
    if (typeof props.flipped === "boolean") return props.flipped;
    const o = String(props.orientation || "").toLowerCase();
    if (o === "blackdown" || o === "black" || o === "b") return true;
    if (o === "whitedown" || o === "white" || o === "w") return false;
    return null;
  }

  // Diagnostics: the phone has no devtools we can reach, so the script
  // describes its own React tree and ships it to the report endpoint.
  function fiberDump(el, limit) {
    const out = [];
    let fiber = fiberOf(el);
    let depth = 0;
    while (fiber && depth++ < (limit || 40)) {
      const props = fiber.memoizedProps || fiber.pendingProps;
      const row = { d: depth, type: null, keys: [], state: [] };
      try {
        const t = fiber.type;
        row.type =
          typeof t === "string"
            ? t
            : (t && (t.displayName || t.name)) || (t && t.$$typeof ? "memo/forward" : String(t));
      } catch (_) {
        row.type = "?";
      }
      if (props && typeof props === "object") {
        row.keys = Object.keys(props).slice(0, 14);
        for (const key of row.keys) {
          let value;
          try {
            value = props[key];
          } catch (_) {
            continue;
          }
          if (typeof value === "string") {
            row[key] = value.length > 60 ? value.slice(0, 60) + "…" : value;
          } else if (typeof value === "number" || typeof value === "boolean") {
            row[key] = value;
          } else if (Array.isArray(value)) {
            row[key] = "array[" + value.length + "]";
          } else if (value && typeof value === "object") {
            const methods = Object.keys(value).filter((k) => typeof value[k] === "function").slice(0, 8);
            row[key] = "obj{" + Object.keys(value).slice(0, 8).join(",") + "}" + (methods.length ? " fn:" + methods.join(",") : "");
          }
        }
      }

      // Hooks: useState/useMemo values hide here, that is where a live game
      // object usually lives when props stay generic.
      let hook = fiber.memoizedState;
      let h = 0;
      while (hook && h++ < 12) {
        const st = hook.memoizedState;
        if (typeof st === "string") {
          row.state.push("s:" + (st.length > 70 ? st.slice(0, 70) + "…" : st));
        } else if (typeof st === "number" || typeof st === "boolean") {
          row.state.push("v:" + String(st));
        } else if (st && typeof st === "object") {
          const methods = Object.keys(st).filter((k) => typeof st[k] === "function").slice(0, 8);
          const fields = Object.keys(st).slice(0, 8);
          row.state.push("o{" + fields.join(",") + "}" + (methods.length ? " fn:" + methods.join(",") : ""));
        }
        hook = hook.next;
      }

      out.push(row);
      fiber = fiber.return;
    }
    return out;
  }

  // taketaketake.com keeps the live game in a chessboard actor:
  // fiber props.game.getTree().positions[id] = { pieces: [{square,color,role}],
  // chess: {sideToMove, castlingRights, enPassant, halfmoves, fullmoves} }.
  // square is rank * 8 + file with a1 = 0.
  const PIECE_LETTER = {
    pawn: "p",
    knight: "n",
    bishop: "b",
    rook: "r",
    queen: "q",
    king: "k",
  };

  function findTakeGame(el) {
    let fiber = fiberOf(el);
    let depth = 0;
    while (fiber && depth++ < 60) {
      const props = fiber.memoizedProps || fiber.pendingProps;
      if (props && props.game && typeof props.game.getTree === "function") return props.game;
      fiber = fiber.return;
    }
    return null;
  }

  function takeFen(game) {
    const tree = game.getTree();
    if (!tree || !tree.positions) return null;
    const ids = Object.keys(tree.positions);
    if (!ids.length) return null;

    // Positions come in two shapes: early ones carry a numeric plyIndexOrInit,
    // later ones ("pos-...") carry nothing. Depth is therefore not usable, and
    // insertion order is: walk from the root down the last child each time.
    let node = tree.positions[tree.rootId] || tree.positions[ids[0]];
    let guard = 0;
    while (node && node.childIds && node.childIds.length && guard++ < 400) {
      const next = tree.positions[node.childIds[node.childIds.length - 1]];
      if (!next) break;
      node = next;
    }

    // Fallback for shapes we do not recognise: the last inserted position.
    const best = node && node.pieces ? node : tree.positions[ids[ids.length - 1]];
    if (!best || !best.pieces) return null;

    const board = new Array(64).fill(null);
    for (const piece of best.pieces) {
      if (piece.captured) continue;
      const letter = PIECE_LETTER[piece.role];
      if (!letter) continue;
      const square = piece.square;
      if (square < 0 || square > 63) continue;
      board[square] = piece.color === "white" ? letter.toUpperCase() : letter;
    }

    // FEN ranks run 8 -> 1, so walk ranks downward.
    const rows = [];
    for (let rank = 7; rank >= 0; rank--) {
      let row = "";
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const cell = board[rank * 8 + file];
        if (cell) {
          if (empty) {
            row += String(empty);
            empty = 0;
          }
          row += cell;
        } else {
          empty++;
        }
      }
      if (empty) row += String(empty);
      rows.push(row);
    }

    const chess = best.chess || {};
    const side = chess.sideToMove === "black" ? "b" : "w";

    // Castling rights arrive as king/rook squares, not FEN letters, so derive
    // them from the pieces that are actually still home.
    let rights = "";
    const kingHome = (color) => board[color === "w" ? 4 : 60];
    const rookHome = (color, kingside) =>
      board[color === "w" ? (kingside ? 7 : 0) : kingside ? 63 : 56];
    if (kingHome("w") === "K") {
      if (rookHome("w", true) === "R") rights += "K";
      if (rookHome("w", false) === "R") rights += "Q";
    }
    if (kingHome("b") === "k") {
      if (rookHome("b", true) === "r") rights += "k";
      if (rookHome("b", false) === "r") rights += "q";
    }
    if (!rights) rights = "-";

    let ep = "-";
    if (typeof chess.enPassant === "string" && /^[a-h][36]$/.test(chess.enPassant)) {
      ep = chess.enPassant;
    } else if (typeof chess.enPassant === "number" && chess.enPassant >= 0 && chess.enPassant < 64) {
      ep = "abcdefgh"[chess.enPassant % 8] + String(Math.floor(chess.enPassant / 8) + 1);
    }

    const half = Number.isFinite(chess.halfmoves) ? chess.halfmoves : 0;
    const full = Number.isFinite(chess.fullmoves) ? chess.fullmoves : 1;

    // The board's orientation does not live on the game object; readReactState
    // resolves it from the board component and overrides this guess.
    const o = String((game && game.orientation) || "").toLowerCase();
    let flipped = null;
    if (o === "blackdown" || o === "black" || o === "b") flipped = true;
    else if (o === "whitedown" || o === "white" || o === "w") flipped = false;
    return { fen: `${rows.join("/")} ${side} ${rights} ${ep} ${half} ${full}`, flipped };
  }

  // Which way the board is drawn is not a property of the position: the game
  // object only holds atoms. The answer sits on the board component itself,
  // as either props.flipped (boolean) or props.orientation ("blackDown").
  // Read that first, otherwise the arrows mirror themselves for black.
  function boardFlipped(el) {
    let fiber = fiberOf(el);
    let depth = 0;
    let flag = null;
    // `orientation` is the board's own prop and wins over any stray boolean
    // picked up from a child component on the way up.
    while (fiber && depth++ < 90) {
      const props = fiber.memoizedProps || fiber.pendingProps;
      if (props && typeof props === "object") {
        const o = String(props.orientation || "").toLowerCase();
        if (o === "blackdown" || o === "black" || o === "b") return true;
        if (o === "whitedown" || o === "white" || o === "w") return false;
        if (flag === null && typeof props.flipped === "boolean") flag = props.flipped;
      }
      fiber = fiber.return;
    }
    return flag;
  }

  // Walk up the React tree from the board element. The nearest component that
  // knows the position wins: that is the live one, parents may hold the start.
  function readReactState(el) {
    const drawn = boardFlipped(el);
    const game = findTakeGame(el);
    if (game) {
      try {
        const take = takeFen(game);
        if (take && looksFen(take.fen)) {
          return { fen: take.fen, flipped: drawn !== null ? drawn : take.flipped };
        }
      } catch (_) {
        /* fall through to the generic walk */
      }
    }
    let fiber = fiberOf(el);
    let depth = 0;
    let flipped = drawn;

    while (fiber && depth++ < 80) {
      const props = fiber.memoizedProps || fiber.pendingProps;
      if (props && typeof props === "object") {
        if (flipped === null) flipped = flippedOf(props);
        const fen =
          fenOf(props.board) ||
          fenOf(props.chess) ||
          fenOf(props.game) ||
          (looksFen(props.fen) ? props.fen.trim() : null);
        if (fen) return { fen, flipped };
      }
      fiber = fiber.return;
    }
    return { fen: null, flipped };
  }

  // ---------------------------------------------------------------- dom pieces

  const NAMES = {
    king: "k",
    queen: "q",
    rook: "r",
    bishop: "b",
    knight: "n",
    pawn: "p",
    k: "k",
    q: "q",
    r: "r",
    b: "b",
    n: "n",
    p: "p",
  };

  function pieceToken(el) {
    const blob = [
      el.getAttribute && el.getAttribute("class"),
      el.getAttribute && el.getAttribute("alt"),
      el.getAttribute && el.getAttribute("data-piece"),
      el.getAttribute && el.getAttribute("aria-label"),
      el.getAttribute && el.getAttribute("data-color"),
      el.className && typeof el.className === "string" ? el.className : "",
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    if (!blob) return null;

    const tokens = blob.split(/[^a-z0-9]+/).filter(Boolean);
    let letter = null;
    let colour = null;

    for (const token of tokens) {
      if (token.length > 1 && NAMES[token]) {
        letter = NAMES[token];
        break;
      }
    }

    if (!letter) {
      for (const token of tokens) {
        if (token.length === 2 && "wb".includes(token[0]) && "kqrbnp".includes(token[1])) {
          colour = token[0];
          letter = token[1];
          break;
        }
      }
    }

    if (!letter) {
      for (const token of tokens) {
        if (token.length === 1 && "kqrbnp".includes(token)) {
          letter = token;
          break;
        }
      }
    }

    if (!letter) return null;

    if (!colour) {
      if (tokens.includes("white") || tokens.includes("light") || tokens.includes("w")) colour = "w";
      else if (tokens.includes("black") || tokens.includes("dark") || tokens.includes("b")) colour = "b";
      else {
        const bg = getComputedStyle(el).backgroundImage || "";
        colour = /(^|[-_ ./])(b|black)(?=[-_./])/i.test(bg) ? "b" : "w";
      }
    }

    return colour === "b" ? letter : letter.toUpperCase();
  }

  // Screen-space grid: row 0 is the top of the board as drawn.
  function readScreenGrid(board) {
    const rect = board.getBoundingClientRect();
    const cell = rect.width / 8;
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));

    for (const el of board.querySelectorAll("img, svg, div, span, piece")) {
      const token = pieceToken(el);
      if (!token) continue;

      const box = el.getBoundingClientRect();
      if (box.width < cell * 0.5 || box.height < cell * 0.5) continue;

      const cx = box.left + box.width / 2 - rect.left;
      const cy = box.top + box.height / 2 - rect.top;
      if (cx < 0 || cy < 0 || cx >= rect.width || cy >= rect.height) continue;

      const col = Math.min(7, Math.floor(cx / cell));
      const row = Math.min(7, Math.floor(cy / cell));
      grid[row][col] = token;
    }
    return grid;
  }

  function isWhite(token) {
    return token === token.toUpperCase();
  }

  function detectFlip(board, screen) {
    const attr = String((board.getAttribute && board.getAttribute("data-orientation")) || "").toLowerCase();
    if (attr.includes("black")) return true;
    if (attr.includes("white")) return false;

    const bottom = screen[7];
    let white = 0;
    let black = 0;
    for (const token of bottom) {
      if (!token) continue;
      if (isWhite(token)) white++;
      else black++;
    }
    if (black > white) return true;
    if (white > black) return false;
    return EYE.flipped;
  }

  function orient(screen, flipped) {
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) {
        const rank = flipped ? row : 7 - row;
        const file = flipped ? 7 - col : col;
        grid[rank][file] = screen[row][col];
      }
    }
    return grid;
  }

  function gridToFen(grid, turn) {
    const rows = [];
    for (let rank = 7; rank >= 0; rank--) {
      let row = "";
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const token = grid[rank][file];
        if (!token) {
          empty++;
          continue;
        }
        if (empty) {
          row += empty;
          empty = 0;
        }
        row += token;
      }
      if (empty) row += empty;
      rows.push(row);
    }
    return `${rows.join("/")} ${turn} - - 0 1`;
  }

  function moverColor(prev, next) {
    const appeared = [];
    const vanished = [];
    for (let rank = 0; rank < 8; rank++) {
      for (let file = 0; file < 8; file++) {
        const before = prev[rank][file];
        const after = next[rank][file];
        if (before === after) continue;
        if (after) appeared.push(after);
        if (before) vanished.push(before);
      }
    }

    if (appeared.length && appeared.every((t) => isWhite(t) === isWhite(appeared[0]))) {
      return isWhite(appeared[0]) ? "w" : "b";
    }
    if (vanished.length && vanished.every((t) => isWhite(t) === isWhite(vanished[0]))) {
      return isWhite(vanished[0]) ? "b" : "w";
    }
    return null;
  }

  function scanTurnHint() {
    const text = (document.body && document.body.innerText) || "";
    if (/black to move/i.test(text)) return "b";
    if (/white to move/i.test(text)) return "w";
    return null;
  }

  // ---------------------------------------------------------------- engine

  // Centipawns, mates pinned far outside any real evaluation so the pool
  // filter cannot mix them up with ordinary moves.
  function cpOf(move) {
    if (!move) return null;
    if (move.kind === "mate") return move.mate > 0 ? 100000 - move.mate : -100000 - move.mate;
    return Math.round((move.score ?? 0) * 100);
  }

  // One pick per position, not per analysis: the suggestion must not jitter
  // while killywilliy is still thinking about it.
  function chooseMove(ordered, fen) {
    const best = ordered[0];
    if (!best) return null;
    if (LEGIT.fen === fen && LEGIT.pick) {
      const kept = ordered.find((m) => m.uci === LEGIT.pick);
      if (kept) return kept;
    }

    const bestCp = cpOf(best);
    const pool = ordered.filter((m) => bestCp - cpOf(m) <= PICK.allowance);
    if (pool.length < 2) {
      LEGIT.fen = fen;
      LEGIT.pick = best.uci;
      return best;
    }

    LEGIT.count += 1;
    const dip = LEGIT.count % PICK.dipEvery === 0;
    const widened = dip ? ordered.filter((m) => bestCp - cpOf(m) <= PICK.dipAllowance) : pool;
    const candidates = widened.length ? widened : pool;
    const temperature = dip ? PICK.temperature * 1.8 : PICK.temperature;

    const weights = candidates.map((m) => Math.exp(-Math.max(0, bestCp - cpOf(m)) / temperature));
    const total = weights.reduce((a, b) => a + b, 0);
    let roll = Math.random() * total;
    let picked = candidates[candidates.length - 1];
    for (let i = 0; i < candidates.length; i++) {
      roll -= weights[i];
      if (roll <= 0) {
        picked = candidates[i];
        break;
      }
    }

    LEGIT.fen = fen;
    LEGIT.pick = picked.uci;
    return picked;
  }

  const Engine = {
    worker: null,
    lines: [],
    depth: 0,
    multi: {},
    best: null,
    pending: null,
    busy: false,

    queued: null,

    async boot() {
      let source = window.__eyeEngineSrc;
      if (!source && window.__eyeEngineUrl) {
        try {
          const response = await fetch(window.__eyeEngineUrl, { cache: "force-cache" });
          source = await response.text();
        } catch (error) {
          log("engine fetch failed", String(error));
          return;
        }
      }
      if (!source) {
        log("engine source missing");
        return;
      }
      const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      this.worker = new Worker(url);
      this.worker.onmessage = (event) => this.onLine(String(event.data));
      this.worker.postMessage("uci");
      this.worker.postMessage("setoption name MultiPV value 3");
      this.worker.postMessage("setoption name Hash value 16");
      log("engine started", source.length);
      if (this.queued) {
        const fen = this.queued;
        this.queued = null;
        this.analyse(fen, true);
      }
    },

    onLine(line) {
      if (line === "__eye_ready") {
        this.worker.postMessage("uci");
        this.worker.postMessage("setoption name MultiPV value 3");
        return;
      }
      if (line.startsWith("info") && line.includes(" pv ")) {
        this.onInfo(line);
        return;
      }
      if (line.startsWith("bestmove")) {
        this.busy = false;
        this.emit();
      }
    },

    onInfo(line) {
      const depth = Number((line.match(/\bdepth (\d+)/) || [])[1] || 0);
      if (depth < this.depth) return;

      const multi = Number((line.match(/\bmultipv (\d+)/) || [])[1] || 1);
      const scoreMatch = line.match(/\bscore (cp|mate) (-?\d+)/);
      const pvMatch = line.match(/\bpv (.+)$/);
      if (!scoreMatch || !pvMatch) return;

      const kind = scoreMatch[1];
      const raw = Number(scoreMatch[2]);
      const uci = pvMatch[1].trim().split(/\s+/)[0];

      this.depth = depth;
      const entry = this.multi[multi] || { depth: 0 };
      if (depth >= entry.depth) {
        this.multi[multi] = {
          depth,
          uci,
          kind,
          score: kind === "cp" ? raw / 100 : null,
          mate: kind === "mate" ? raw : null,
        };
      }
    },

    emit() {
      const ordered = Object.keys(this.multi)
        .map(Number)
        .sort((a, b) => a - b)
        .map((k) => this.multi[k])
        .filter((m) => m && m.depth > 0);

      if (!ordered.length) return;

      const picked = chooseMove(ordered, EYE.fen || ordered[0].uci);
      const rest = ordered.filter((m) => m !== picked);
      EYE.moves = [picked].concat(rest).slice(0, 3);
      EYE.best = ordered[0].uci;
      EYE.pick = picked ? picked.uci : null;
      EYE.status = "ready";
      drawArrows();
      log("moves", EYE.moves.map((m) => `${m.uci} ${m.score ?? "M" + m.mate}`).join(" | "));
      report("moves");
    },

    analyse(fen, force) {
      if (!this.worker) {
        this.queued = fen;
        return;
      }
      if (!force && this.pending === fen && (this.busy || EYE.moves.length)) return;
      this.pending = fen;
      this.depth = 0;
      this.multi = {};
      this.busy = true;
      this.worker.postMessage("stop");
      this.worker.postMessage("ucinewgame");
      this.worker.postMessage(`position fen ${fen}`);
      this.worker.postMessage(`go depth ${DEPTH} movetime ${MOVETIME}`);
    },
  };

  // ---------------------------------------------------------------- arrows

  let layer = null;
  let toastEl = null;
  let toastTimer = 0;

  function toast(text) {
    if (!document.body) return;
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.id = "__eye_toast";
      toastEl.style.cssText = [
        "position:fixed",
        "left:50%",
        "top:14px",
        "transform:translateX(-50%)",
        "padding:6px 14px",
        "border-radius:999px",
        "font:600 13px/1.4 ui-monospace,Menlo,monospace",
        "color:#0b0d10",
        "background:#22dc78",
        "box-shadow:0 6px 18px rgba(0,0,0,.35)",
        "z-index:2147483647",
        "pointer-events:none",
        "transition:opacity .18s ease",
      ].join(";");
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.opacity = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.style.opacity = "0";
    }, 1100);
  }

  function reroll() {
    LEGIT.fen = null;
    LEGIT.pick = null;
    if (EYE.moves.length) {
      const ordered = EYE.moves.slice().sort((a, b) => cpOf(b) - cpOf(a));
      const rolled = chooseMove(ordered, null);
      if (rolled) {
        EYE.pick = rolled.uci;
        EYE.moves = [rolled].concat(EYE.moves.filter((m) => m !== rolled));
        drawArrows();
        log("reroll", rolled.uci);
        toast(`reroll ${rolled.uci}`);
      }
    }
    if (EYE.fen) Engine.analyse(EYE.fen, true);
  }


  function ensureStyle() {
    if (document.getElementById("__eye_style")) return;
    const style = document.createElement("style");
    style.id = "__eye_style";
    style.textContent = [
      "@keyframes __eyeIn{from{opacity:0;transform:translate(var(--tx,0px),var(--ty,0px))}to{opacity:1;transform:translate(0,0)}}",
      "#__eye_layer svg>g{animation:__eyeIn .24s cubic-bezier(.22,.9,.24,1) both}",
    ].join("");
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    layer = document.createElement("div");
    layer.id = "__eye_layer";
    layer.style.cssText = [
      "position:fixed",
      "left:0",
      "top:0",
      "width:100%",
      "height:100%",
      "pointer-events:none",
      "z-index:2147483647",
    ].join(";");
    document.documentElement.appendChild(layer);
    return layer;
  }

  function squareCenter(square, rect, flipped) {
    const file = FILES.indexOf(square[0]);
    const rank = Number(square[1]) - 1;
    const cell = rect.width / 8;
    const col = flipped ? 7 - file : file;
    const row = flipped ? rank : 7 - rank;
    return {
      x: rect.left + col * cell + cell / 2,
      y: rect.top + row * cell + cell / 2,
      cell,
    };
  }

  function drawArrows() {
    const board = EYE.board;
    if (EYE.hidden) {
      const el = document.getElementById("__eye_layer");
      if (el) el.replaceChildren();
      return;
    }
    if (!board || !EYE.moves.length) return;

    const rect = board.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    ensureStyle();
    const root = ensureLayer();
    root.replaceChildren();

    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const w = Math.round(rect.width);
    const h = Math.round(rect.height);
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(h));
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.style.cssText = `position:absolute;left:${Math.round(rect.left)}px;top:${Math.round(rect.top)}px;overflow:visible`;
    const defs = document.createElementNS(ns, "defs");
    svg.appendChild(defs);

    const lx = (x) => x - rect.left;
    const ly = (y) => y - rect.top;
    const pts = (list) => list.map(([x, y]) => `${lx(x).toFixed(1)},${ly(y).toFixed(1)}`).join(" ");

    EYE.moves.forEach((move, index) => {
      if (!/^[a-h][1-8][a-h][1-8]/.test(move.uci)) return;

      const from = squareCenter(move.uci.slice(0, 2), rect, EYE.flipped);
      const to = squareCenter(move.uci.slice(2, 4), rect, EYE.flipped);
      const cell = from.cell;
      const color = COLORS[index] || COLORS[COLORS.length - 1];
      const strong = index === 0;

      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (length < 1) return;

      const ux = dx / length;
      const uy = dy / length;
      const px = -uy;
      const py = ux;

      const headLen = Math.min(cell * (strong ? 0.40 : 0.32), length * 0.44);
      const headHalf = Math.min(cell * (strong ? 0.235 : 0.19), length * 0.30);
      const tail = { x: from.x + ux * cell * 0.20, y: from.y + uy * cell * 0.20 };
      const tip = { x: to.x + ux * cell * 0.04, y: to.y + uy * cell * 0.04 };
      const neck = { x: tip.x - ux * headLen, y: tip.y - uy * headLen };
      const shaftEnd = { x: neck.x + ux * headLen * 0.22, y: neck.y + uy * headLen * 0.22 };
      const w1 = cell * (strong ? 0.175 : 0.125);
      const w2 = w1 * 0.86;

      const g = document.createElementNS(ns, "g");
      g.style.setProperty("--tx", `${(-ux * cell * 0.14).toFixed(1)}px`);
      g.style.setProperty("--ty", `${(-uy * cell * 0.14).toFixed(1)}px`);
      g.setAttribute("opacity", strong ? "1" : "0.82");

      const gradId = `__eye_grad_${index}`;
      const grad = document.createElementNS(ns, "linearGradient");
      grad.setAttribute("id", gradId);
      grad.setAttribute("gradientUnits", "userSpaceOnUse");
      grad.setAttribute("x1", String(lx(tail.x)));
      grad.setAttribute("y1", String(ly(tail.y)));
      grad.setAttribute("x2", String(lx(tip.x)));
      grad.setAttribute("y2", String(ly(tip.y)));
      const stop = (offset, op) => {
        const s = document.createElementNS(ns, "stop");
        s.setAttribute("offset", offset);
        s.setAttribute("stop-color", color);
        s.setAttribute("stop-opacity", String(op));
        return s;
      };
      grad.appendChild(stop("0", "0.55"));
      grad.appendChild(stop("1", "1"));
      defs.appendChild(grad);

      const shaftPoints = [
        [tail.x + px * w1, tail.y + py * w1],
        [shaftEnd.x + px * w2, shaftEnd.y + py * w2],
        [shaftEnd.x - px * w2, shaftEnd.y - py * w2],
        [tail.x - px * w1, tail.y - py * w1],
      ];
      const headPoints = [
        [tip.x, tip.y],
        [neck.x + px * headHalf, neck.y + py * headHalf],
        [neck.x - px * headHalf, neck.y - py * headHalf],
      ];

      // Landing square wash first: it reads as the target before the arrow does.
      if (strong) {
        const wash = document.createElementNS(ns, "rect");
        wash.setAttribute("x", String(lx(to.x - cell / 2 + cell * 0.04)));
        wash.setAttribute("y", String(ly(to.y - cell / 2 + cell * 0.04)));
        wash.setAttribute("width", String(cell * 0.92));
        wash.setAttribute("height", String(cell * 0.92));
        wash.setAttribute("rx", String(cell * 0.12));
        wash.setAttribute("fill", color);
        wash.setAttribute("opacity", "0.13");
        g.appendChild(wash);
      }

      // Wide translucent copy = glow without an SVG filter to pay for.
      if (strong) {
        const glowShaft = document.createElementNS(ns, "polygon");
        glowShaft.setAttribute(
          "points",
          pts([
            [tail.x + px * w1 * 1.9, tail.y + py * w1 * 1.9],
            [shaftEnd.x + px * w2 * 1.9, shaftEnd.y + py * w2 * 1.9],
            [shaftEnd.x - px * w2 * 1.9, shaftEnd.y - py * w2 * 1.9],
            [tail.x - px * w1 * 1.9, tail.y - py * w1 * 1.9],
          ])
        );
        glowShaft.setAttribute("fill", color);
        glowShaft.setAttribute("opacity", "0.16");
        g.appendChild(glowShaft);

        const glowHead = document.createElementNS(ns, "polygon");
        glowHead.setAttribute(
          "points",
          pts([
            [tip.x + ux * cell * 0.06, tip.y + uy * cell * 0.06],
            [neck.x + px * headHalf * 1.45, neck.y + py * headHalf * 1.45],
            [neck.x - px * headHalf * 1.45, neck.y - py * headHalf * 1.45],
          ])
        );
        glowHead.setAttribute("fill", color);
        glowHead.setAttribute("opacity", "0.16");
        g.appendChild(glowHead);
      }

      const shaft = document.createElementNS(ns, "polygon");
      shaft.setAttribute("points", pts(shaftPoints));
      shaft.setAttribute("fill", `url(#${gradId})`);
      g.appendChild(shaft);

      const head = document.createElementNS(ns, "polygon");
      head.setAttribute("points", pts(headPoints));
      head.setAttribute("fill", `url(#${gradId})`);
      g.appendChild(head);

      const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

      // Rank badge: top-right corner of the landing square.
      const bx = clamp(to.x + cell * 0.27, cell * 0.22, rect.width - cell * 0.22);
      const by = clamp(to.y - cell * 0.27, cell * 0.22, rect.height - cell * 0.22);
      const badgeCircle = document.createElementNS(ns, "circle");
      badgeCircle.setAttribute("cx", String(lx(bx)));
      badgeCircle.setAttribute("cy", String(ly(by)));
      badgeCircle.setAttribute("r", String(cell * 0.135));
      badgeCircle.setAttribute("fill", color);
      badgeCircle.setAttribute("opacity", strong ? "0.95" : "0.72");
      g.appendChild(badgeCircle);

      const badgeText = document.createElementNS(ns, "text");
      badgeText.setAttribute("x", String(lx(bx)));
      badgeText.setAttribute("y", String(ly(by)));
      badgeText.setAttribute("fill", "#0b0d10");
      badgeText.setAttribute("font-size", String(Math.round(cell * 0.185)));
      badgeText.setAttribute("font-weight", "800");
      badgeText.setAttribute("font-family", "ui-monospace, Menlo, monospace");
      badgeText.setAttribute("text-anchor", "middle");
      badgeText.setAttribute("dominant-baseline", "central");
      badgeText.textContent = String(index + 1);
      g.appendChild(badgeText);

      // Eval chip: bottom-left corner, on a dark plate so it survives any board.
      const score = move.kind === "mate" ? `#${move.mate}` : (move.score ?? 0).toFixed(1);
      const fontSize = Math.round(cell * (strong ? 0.235 : 0.195));
      const chipW = Math.max(cell * 0.42, score.length * fontSize * 0.66 + cell * 0.14);
      const chipH = fontSize * 1.5;
      const cx = clamp(to.x - cell * 0.28, cell * 0.5, rect.width - cell * 0.5);
      const cy = clamp(to.y + cell * 0.27, cell * 0.5, rect.height - cell * 0.5);

      const chip = document.createElementNS(ns, "rect");
      chip.setAttribute("x", String(lx(cx - chipW / 2)));
      chip.setAttribute("y", String(ly(cy - chipH / 2)));
      chip.setAttribute("width", String(chipW));
      chip.setAttribute("height", String(chipH));
      chip.setAttribute("rx", String(chipH / 2));
      chip.setAttribute("fill", "rgba(6,8,12,.78)");
      chip.setAttribute("stroke", color);
      chip.setAttribute("stroke-width", strong ? "1.2" : "0.8");
      chip.setAttribute("stroke-opacity", "0.7");
      g.appendChild(chip);

      const chipText = document.createElementNS(ns, "text");
      chipText.setAttribute("x", String(lx(cx)));
      chipText.setAttribute("y", String(ly(cy)));
      chipText.setAttribute("fill", color);
      chipText.setAttribute("font-size", String(fontSize));
      chipText.setAttribute("font-weight", "700");
      chipText.setAttribute("font-family", "ui-monospace, Menlo, monospace");
      chipText.setAttribute("text-anchor", "middle");
      chipText.setAttribute("dominant-baseline", "central");
      chipText.textContent = score;
      g.appendChild(chipText);

      svg.appendChild(g);
    });

    root.appendChild(svg);
    EYE.rect = { left: rect.left, top: rect.top, width: rect.width };
  }

  // Arrows live in viewport coordinates; a scroll or a resize leaves them behind.
  function keepArrowsPlaced() {
    if (!EYE.board || !EYE.moves.length || !EYE.rect) return;
    const rect = EYE.board.getBoundingClientRect();
    const prev = EYE.rect;
    if (
      Math.abs(rect.left - prev.left) > 1 ||
      Math.abs(rect.top - prev.top) > 1 ||
      Math.abs(rect.width - prev.width) > 1
    ) {
      drawArrows();
    }
  }

  function clearArrows() {
    if (layer) layer.replaceChildren();
    EYE.rect = null;
  }

  // ---------------------------------------------------------------- loop

  let lastFen = "";
  let lastGrid = null;
  let lastHintScan = 0;
  let pendingFen = "";
  let pendingSince = 0;
  let badgeAt = 0;

  function setSource(next) {
    if (EYE.source === next) return;
    EYE.source = next;
    log("source", next);
  }

  function applyFlipped(value) {
    if (value === null || value === undefined) return;
    const target = EYE.flipOverride === null ? value : EYE.flipOverride;
    const changed = EYE.flipped !== target;
    EYE.flipped = target;
    EYE.orientation = target ? "blackDown" : "whiteDown";
    if (changed) drawArrows();
  }

  // Safety valve: if the site ever draws the board the other way round, one
  // gesture bends the mirror by hand and keeps it there.
  function toggleMirror() {
    EYE.flipOverride = !EYE.flipped;
    applyFlipped(EYE.flipOverride);
    log("mirror", EYE.flipped ? "blackDown" : "whiteDown");
    toast(`mirror ${EYE.flipped ? "blackDown" : "whiteDown"}`);
  }

  function readPosition(board) {
    // 1. canvas / WebGPU board: only React knows the position
    if (String(board.tagName).toUpperCase() === "CANVAS") {
      const state = readReactState(board);
      if (!state.fen) {
        EYE.status = "canvas, no state";
        return null;
      }
      if (state.flipped !== null) applyFlipped(state.flipped);
      setSource("react");
      return { fen: state.fen, turn: state.fen.split(" ")[1] || "w" };
    }

    // 2. React state on a DOM board: exact FEN, no guessing
    const state = readReactState(board);
    if (state.fen) {
      if (state.flipped !== null) applyFlipped(state.flipped);
      setSource("react");
      lastGrid = null;
      return { fen: state.fen, turn: state.fen.split(" ")[1] || "w" };
    }

    // 3. plain DOM board: read squares, infer the side to move
    setSource("dom");
    const screen = readScreenGrid(board);
    const filled = screen.flat().filter(Boolean).length;
    if (filled < 4) {
      EYE.status = "empty grid";
      return null;
    }

    EYE.flipped = detectFlip(board, screen);
    EYE.orientation = EYE.flipped ? "blackDown" : "whiteDown";
    applyFlipped(EYE.flipped);
    const grid = orient(screen, EYE.flipped);

    if (lastGrid) {
      const mover = moverColor(lastGrid, grid);
      if (mover === "w") EYE.turn = "b";
      else if (mover === "b") EYE.turn = "w";
    } else if (Date.now() - lastHintScan > 1500) {
      lastHintScan = Date.now();
      const hint = scanTurnHint();
      if (hint) EYE.turn = hint;
    }
    lastGrid = grid;

    return { fen: gridToFen(grid, EYE.turn), turn: EYE.turn };
  }

  function scanOnce() {
    const board = findBoard();
    if (board !== EYE.board) {
      EYE.board = board;
      lastGrid = null;
      clearArrows();
      if (board) log("board", String(board.tagName).toLowerCase(), String(board.className).slice(0, 40));
    }
    if (!board) {
      EYE.status = "no board";
      return null;
    }

    const position = readPosition(board);
    if (!position) return null;

    EYE.fen = position.fen;
    EYE.turn = position.turn;
    return { fen: position.fen, turn: position.turn, flipped: EYE.flipped, source: EYE.source };
  }

  function tick() {
    requestAnimationFrame(tick);
    keepArrowsPlaced();

    if (performance.now() - badgeAt > 300) {
      badgeAt = performance.now();
      badge();
      report("tick");
    }

    const state = scanOnce();
    if (!state) return;

    if (state.fen !== lastFen) {
      // Pages rebuild the board mid-animation; wait for it to settle first.
      if (state.fen !== pendingFen) {
        pendingFen = state.fen;
        pendingSince = performance.now();
        return;
      }
      if (performance.now() - pendingSince < 120) return;
      lastFen = state.fen;
      EYE.status = "analysing";
      Engine.analyse(state.fen);
    }
  }

  // Three-finger triple tap hides the whole overlay; the same gesture brings
  // it back. Fingers land on the board, so this listens in the capture phase
  // and never blocks the site's own touches.
  let tapTimes = [];
  let lastTwoTap = 0;
  let tapArmed = false;

  function toggleHud() {
    EYE.hidden = !EYE.hidden;
    log("hud", EYE.hidden ? "hidden" : "shown");
    if (EYE.hidden) {
      const el = document.getElementById("__eye_layer");
      if (el) el.replaceChildren();
      if (badgeEl) badgeEl.style.display = "none";
    } else {
      badge();
      drawArrows();
    }
  }

  function installHudToggle() {
    if (tapArmed) return;
    tapArmed = true;
    if (typeof window.addEventListener !== "function") return;

    const onStart = (event) => {
      if (!event.touches) return;
      const now = performance.now();

      // Two fingers, double tap: re-roll the recommendation.
      if (event.touches.length === 2) {
        if (now - lastTwoTap < 700) {
          lastTwoTap = 0;
          reroll();
        } else {
          lastTwoTap = now;
        }
        return;
      }

      // Four fingers, one tap: flip the arrow mirror by hand.
      if (event.touches.length === 4) {
        toggleMirror();
        return;
      }

      if (event.touches.length !== 3) return;
      tapTimes = tapTimes.filter((t) => now - t < 900);
      tapTimes.push(now);
      if (tapTimes.length < 3) return;
      tapTimes = [];
      toggleHud();
    };

    window.addEventListener("touchstart", onStart, { passive: true, capture: true });
    // Desktop testing path: same gestures with the control key held.
    window.addEventListener("keydown", (event) => {
      if (!event.ctrlKey || !event.shiftKey) return;
      const key = String(event.key).toLowerCase();
      if (key === "h") {
        event.preventDefault();
        toggleHud();
      } else if (key === "m") {
        event.preventDefault();
        reroll();
      } else if (key === "f") {
        event.preventDefault();
        toggleMirror();
      }
    });
  }

  function boot() {
    log("boot", EYE.version);
    installHudToggle();
    Engine.boot();
    tick();
    badge();
    new MutationObserver(() => {}).observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
    });
  }

  // Read-only surface for the HUD and the offline test harness.
  EYE.debug = {
    findBoard,
    readScreenGrid,
    orient,
    gridToFen,
    moverColor,
    readReactState,
    findTakeGame,
    takeFen,
    scanOnce,
    chooseMove,
    cpOf,
    LEGIT,
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
// ==/UserScript==
