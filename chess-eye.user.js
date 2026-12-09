// ==UserScript==
// @name         Chess Eye
// @namespace    com.killywilliy.chesseye
// @version      2.7.2
// @description  Reads chess.com, lichess.org, taketaketake.com & more; runs Stockfish 19/10; draws curved arrows + Russian headphone voice prompter
// @author       killywilliy
// @match        https://taketaketake.com/*
// @match        https://*.taketaketake.com/*
// @match        https://www.chess.com/*
// @match        https://*.chess.com/*
// @match        https://lichess.org/*
// @match        https://*.lichess.org/*
// @match        https://chess24.com/*
// @match        https://*.chess24.com/*
// @match        https://chesstempo.com/*
// @match        https://*.chesstempo.com/*
// @match        https://www.chesskid.com/*
// @match        https://*.chesskid.com/*
// @match        https://chessarena.com/*
// @match        https://*.chessarena.com/*
// @match        https://worldchess.com/*
// @match        https://*.worldchess.com/*
// @require      https://cdn.jsdelivr.net/gh/delmatio/chess-eye-userscript@main/engine-src.js
// @updateURL    https://raw.githubusercontent.com/delmatio/chess-eye-userscript/main/chess-eye.user.js
// @downloadURL  https://raw.githubusercontent.com/delmatio/chess-eye-userscript/main/chess-eye.user.js
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

window.__eyeEngine19Url = "https://cdn.jsdelivr.net/gh/delmatio/chess-eye-userscript@main/engine19.js";
window.__eyeEngine19WasmUrl = "https://cdn.jsdelivr.net/gh/delmatio/chess-eye-userscript@main/engine19.wasm";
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

  const DEPTH = 11;
  const MOVETIME = 1000;
  // Which engine line each arrow takes in classic rankMoves: 1st = best,
  // 2nd = good, 4th = bad, 6th = awful.
  const RANK_INDEX = [0, 1, 3, 5];
  // Clean Chess.com Game Review / live coach palette (cobalt blue primary,
  // warm orange secondary, amber inaccuracy, crimson blunder).
  const COLORS = ["#3b82f6", "#f97316", "#e68a2e", "#ef4444"];
  const PALETTE_WIN = [
    { from: "#3b82f6", to: "#2563eb", glow: "#60a5fa", text: "#60a5fa" },
    { from: "#fb923c", to: "#f97316", glow: "#fb923c", text: "#fdba74" },
    { from: "#f59e0b", to: "#e68a2e", glow: "#f59e0b", text: "#fbbf24" },
    { from: "#ef4444", to: "#ca3431", glow: "#f43f5e", text: "#fca5a5" },
  ];
  const PALETTE_LEGIT = {
    picked: { from: "#3b82f6", to: "#2563eb", glow: "#60a5fa", text: "#60a5fa" },
    ref: { from: "#fb923c", to: "#f97316", glow: "#fb923c", text: "#fdba74" },
    alt: { from: "#eab308", to: "#ca8a04", glow: "#facc15", text: "#fde047" },
    warn: { from: "#ef4444", to: "#ca3431", glow: "#f43f5e", text: "#fca5a5" },
  };
  const PALETTE_LOSE = {
    mild: { from: "#eab308", to: "#ca8a04", glow: "#facc15", text: "#fde047" },
    throw: { from: "#f59e0b", to: "#e68a2e", glow: "#f59e0b", text: "#fbbf24" },
    heavy: { from: "#fb923c", to: "#ea580c", glow: "#f97316", text: "#fdba74" },
    worst: { from: "#ef4444", to: "#ca3431", glow: "#f43f5e", text: "#fca5a5" },
  };
  const MODES = ["win", "legit", "lose"];
  const LEGIT_LEVELS = ["soft", "medium", "strong"];
  // strength: how often the engine move is played when the position is sharp.
  // minDrift..maxDrift: distinct centipawn drift bands so 75% / 83% / 90%
  // always stay ordered and pick visibly different moves when switched.
  const LEGIT_PRESETS = {
    soft: {
      label: "75%",
      strength: 0.75,
      minDrift: 55,
      maxDrift: 165,
      openMin: 30,
      openMax: 90,
      maxLoss: 175,
      openingMaxLoss: 95,
    },
    medium: {
      label: "83%",
      strength: 0.83,
      minDrift: 20,
      maxDrift: 95,
      openMin: 12,
      openMax: 52,
      maxLoss: 115,
      openingMaxLoss: 60,
    },
    strong: {
      label: "90%",
      strength: 0.9,
      minDrift: 0,
      maxDrift: 38,
      openMin: 0,
      openMax: 22,
      maxLoss: 70,
      openingMaxLoss: 35,
    },
  };
  const CFG_KEY = "__eye_cfg_v1";
  // SF Rounded on iOS, system rounded elsewhere.
  const FONT = 'ui-rounded, "SF Pro Rounded", -apple-system, "Segoe UI", sans-serif';

  const FILES = "abcdefgh";
  const FEN_SHAPE = /^[rnbqkpRNBQKP1-8]+(\/[rnbqkpRNBQKP1-8]+){7} [wb] /;

  function loadCfg() {
    try {
      const raw = window.localStorage && window.localStorage.getItem(CFG_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  const IS_MOBILE =
    typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || "");

  function saveCfg() {
    try {
      if (!window.localStorage) return;
      window.localStorage.setItem(
        CFG_KEY,
        JSON.stringify({
          mode: EYE.mode,
          legitLevel: EYE.legitLevel,
          hudPos: EYE.hudPos,
          peekOnly: EYE.peekOnly,
          voice: EYE.voice,
        })
      );
    } catch (_) {
      /* storage blocked in private/sandbox contexts */
    }
  }

  const savedCfg = loadCfg();

  const EYE = (window.__eye = {
    version: 3,
    fen: null,
    turn: "w",
    flipped: false,
    orientation: null,
    flipOverride: null,
    mode: MODES.includes(savedCfg.mode) ? savedCfg.mode : "legit",
    legitLevel: LEGIT_LEVELS.includes(savedCfg.legitLevel) ? savedCfg.legitLevel : "medium",
    hudPos: savedCfg.hudPos && Number.isFinite(savedCfg.hudPos.left) && Number.isFinite(savedCfg.hudPos.top)
      ? savedCfg.hudPos
      : null,
    peekOnly: typeof savedCfg.peekOnly === "boolean" ? savedCfg.peekOnly : true,
    voice: typeof savedCfg.voice === "boolean" ? savedCfg.voice : !IS_MOBILE,
    peeking: false,
    thinkMs: 0,
    fenSince: 0,
    legitAcc: null,
    lastSpoken: "",
    picked: null,
    moves: [],
    best: null,
    engine: null,
    status: "boot",
    source: null,
    board: null,
    rect: null,
    lastLog: "",
    log: [],
    hidden: false,
  });

  let peekArmed = false;
  let legitStats = { moves: 0, totalLossCp: 0, lastFen: "" };
  let lastSpokenKey = "";

  const PIECE_RU = { p: "пешка", n: "конь", b: "слон", r: "ладья", q: "ферзь", k: "король" };
  const PROMO_RU = { q: "ферзя", r: "ладью", b: "слона", n: "коня" };
  const FILE_RU = { a: "а", b: "бэ", c: "цэ", d: "дэ", e: "е", f: "эф", g: "жэ", h: "аш" };
  const RANK_RU = { 1: "один", 2: "два", 3: "три", 4: "четыре", 5: "пять", 6: "шесть", 7: "семь", 8: "восемь" };

  function spokenSquare(sq) {
    if (!sq || sq.length < 2) return sq || "";
    const f = FILE_RU[sq[0]] || sq[0];
    const r = RANK_RU[sq[1]] || sq[1];
    return `${f} ${r}`;
  }

  function formatMoveSpeech(move, fen) {
    if (!move || !/^[a-h][1-8][a-h][1-8]/.test(move.uci)) return "";
    const from = move.uci.slice(0, 2);
    const to = move.uci.slice(2, 4);
    const parsed = parseFenBoard(fen);
    const fromIdx = squareIndex(from);
    const pieceCh = parsed && fromIdx >= 0 ? parsed.board[fromIdx] : null;
    const role = pieceCh ? pieceCh.toLowerCase() : null;

    if (role === "k") {
      const df = FILES.indexOf(to[0]) - FILES.indexOf(from[0]);
      if (df === 2) return "короткая рокировка";
      if (df === -2) return "длинная рокировка";
    }

    const pieceWord = (role && PIECE_RU[role]) || "ход";
    let text = `${pieceWord} с ${spokenSquare(from)} на ${spokenSquare(to)}`;
    if (move.uci.length >= 5 && PROMO_RU[move.uci[4]]) {
      text += `, в ${PROMO_RU[move.uci[4]]}`;
    }
    if (move.kind === "mate" && move.mate === 1) {
      text += ", мат";
    }
    return text;
  }

  function speakText(text) {
    if (!text) return;
    EYE.lastSpoken = text;
    try {
      const synth = window.speechSynthesis;
      const Utter = window.SpeechSynthesisUtterance;
      if (!synth || typeof Utter !== "function") return;
      if (synth.paused && typeof synth.resume === "function") synth.resume();
      if (typeof synth.cancel === "function") synth.cancel();
      const u = new Utter(text);
      u.lang = "ru-RU";
      u.rate = 1.08;
      if (typeof synth.getVoices === "function") {
        const ru = synth.getVoices().find((v) => v && /^ru/i.test(v.lang || ""));
        if (ru) u.voice = ru;
      }
      synth.speak(u);
    } catch (_) {
      /* ignore blocked/unsupported speech */
    }
  }

  function maybeSpeakPicked(picked, fen, force) {
    if (!picked) return;
    const parts = fen ? String(fen).trim().split(/\s+/) : [];
    const turn = parts[1] === "b" ? "b" : parts[1] === "w" ? "w" : EYE.turn;
    const playerTurn = EYE.flipped ? "b" : "w";
    if (!force && (!EYE.voice || turn !== playerTurn)) return;

    const key = `${fen || ""}|${picked.uci}|${EYE.mode}|${EYE.legitLevel}`;
    if (!force && key === lastSpokenKey) return;
    const phrase = formatMoveSpeech(picked, fen);
    if (!phrase) return;
    lastSpokenKey = key;
    speakText(phrase);
  }

  function toggleVoice() {
    EYE.voice = !EYE.voice;
    saveCfg();
    renderHud();
    toast(EYE.voice ? "Озвучка: вкл" : "Озвучка: выкл");
    log("voice", EYE.voice ? "on" : "off");
    if (EYE.voice && EYE.moves.length) {
      const picked = EYE.moves.find((m) => m.picked) || EYE.moves[0];
      if (picked) maybeSpeakPicked(picked, EYE.fen, true);
    } else if (!EYE.voice) {
      try {
        if (window.speechSynthesis && typeof window.speechSynthesis.cancel === "function") {
          window.speechSynthesis.cancel();
        }
      } catch (_) {
        /* ignore */
      }
    }
  }

  function estimatedLegitAccuracy() {
    if (legitStats.moves < 2) return null;
    const avgCpl = legitStats.totalLossCp / legitStats.moves;
    return Math.round(Math.max(55, Math.min(99, 103.1668 * Math.exp(-0.04354 * avgCpl) - 3.1669)));
  }

  function isOverlayShown() {
    if (EYE.hidden) return false;
    if (EYE.peekOnly && peekArmed && !EYE.peeking) return false;
    return true;
  }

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
    renderPeekDot();
    renderHud();
    if (!isOverlayShown()) {
      if (badgeEl) badgeEl.style.display = "none";
      return;
    }

    // Once arrows are on the board the debug badge has done its job: fade it out
    // and leave the game clean. Any error brings it straight back.
    const ok = EYE.status === "ready" && EYE.moves.length > 0;
    if (ok) {
      if (!readySince) readySince = performance.now();
      if (performance.now() - readySince > 3500) {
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
        "left:8px",
        "bottom:8px",
        "z-index:2147483647",
        "font:600 10px/1.25 ui-monospace,Menlo,monospace",
        "color:#34d399",
        "background:rgba(8,10,16,.72)",
        "padding:3px 7px",
        "border-radius:6px",
        "border:1px solid rgba(255,255,255,.08)",
        "pointer-events:none",
        "max-width:72vw",
        "white-space:pre-wrap",
        "text-shadow:0 1px 2px #000",
      ].join(";");
      document.documentElement.appendChild(badgeEl);
    }
    badgeEl.style.display = "block";
    const lines = [
      `eye ${EYE.status}${EYE.engine ? " " + EYE.engine : ""} [${EYE.mode}${EYE.mode === "legit" ? ":" + EYE.legitLevel : ""}]`,
      EYE.source ? `src ${EYE.source}` : "",
      EYE.fen ? EYE.fen.split(" ").slice(0, 5).join(" ") : "",
      EYE.fen ? `turn=${EYE.fen.split(" ")[1]} flip=${EYE.flipped}${EYE.flipOverride === null ? "" : " (manual)"} orient=${EYE.orientation || "?"}` : "",
      EYE.moves.length ? EYE.moves.map((m) => (m.picked ? "*" : "") + m.uci).join(" ") : "",
      EYE.lastLog ? `> ${EYE.lastLog}` : "",
    ].filter(Boolean);
    badgeEl.textContent = lines.join("\n");
  }

  // ---------------------------------------------------------------- board

  const SELECTORS = [
    "wc-chess-board",
    "chess-board",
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

  function hasDomPieces(el) {
    try {
      const root = el.shadowRoot || el;
      if (!root || typeof root.querySelectorAll !== "function") return false;
      let count = 0;
      for (const kid of root.querySelectorAll("img, svg, div, span, piece")) {
        if (pieceToken(kid)) {
          count++;
          if (count >= 4) return true;
        }
      }
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  function findDomBoard() {
    if (!document.body) return null;
    let bestSel = null;
    let bestSelArea = Infinity;
    let fallbackSel = null;
    for (const sel of SELECTORS) {
      let nodes;
      try {
        nodes = document.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (const el of nodes) {
        const r = boxOf(el);
        if (!r) continue;
        const area = r.width * r.height;
        if (!fallbackSel) fallbackSel = el;
        if ((hasDomPieces(el) || readSiteState(el) || readReactState(el).fen) && area < bestSelArea) {
          bestSel = el;
          bestSelArea = area;
        }
      }
      if (bestSel) return bestSel;
    }
    if (fallbackSel) return fallbackSel;

    let best = null;
    let bestArea = Infinity;
    for (const el of document.body.querySelectorAll("div, svg")) {
      const r = boxOf(el);
      if (!r) continue;
      if (el.querySelectorAll("*").length < 32) continue;
      const area = r.width * r.height;
      if (hasDomPieces(el) && area < bestArea) {
        best = el;
        bestArea = area;
      }
    }
    if (best) return best;

    let maxArea = 0;
    for (const el of document.body.querySelectorAll("div, svg")) {
      const r = boxOf(el);
      if (!r) continue;
      if (el.querySelectorAll("*").length < 32) continue;
      const area = r.width * r.height;
      if (area > maxArea) {
        best = el;
        maxArea = area;
      }
    }
    return best;
  }

  function findBoard() {
    const canvas = findCanvasBoard();
    if (canvas) {
      const st = readReactState(canvas);
      if (st && st.fen) return canvas;
    }
    return findDomBoard() || canvas;
  }

  function boardRect(board) {
    const raw = board.getBoundingClientRect();
    if (!board || String(board.tagName).toUpperCase() === "CANVAS") return raw;
    try {
      const root = board.shadowRoot || board;
      if (!root || typeof root.querySelectorAll !== "function") return raw;
      const flipped = detectFlip(board, null);
      const cells = [];
      const lefts = [];
      const tops = [];
      for (const el of root.querySelectorAll("img, svg, div, span, piece")) {
        const cls = (el.getAttribute && el.getAttribute("class")) || "";
        if (/\b(ghost|dragging|fade|anim)\b/i.test(cls)) continue;
        if (el.style && (el.style.visibility === "hidden" || el.style.display === "none")) continue;
        const m = cls.match(/\bsquare-([1-8])([1-8])\b/);
        if (!m || !pieceToken(el)) continue;
        const box = el.getBoundingClientRect();
        if (box.width < 15 || box.height < 15) continue;
        if (Math.abs(box.width - box.height) > box.width * 0.25) continue;

        const fileNum = Number(m[1]);
        const rankNum = Number(m[2]);
        const col = flipped ? 8 - fileNum : fileNum - 1;
        const row = flipped ? rankNum - 1 : 8 - rankNum;
        cells.push(box.width);
        lefts.push(box.left - col * box.width);
        tops.push(box.top - row * box.height);
        if (cells.length >= 12) break;
      }
      if (cells.length >= 2) {
        const med = (arr) => {
          const s = arr.slice().sort((a, b) => a - b);
          return s[Math.floor(s.length / 2)];
        };
        const cell = med(cells);
        const left = med(lefts);
        const top = med(tops);
        const size = cell * 8;
        return { left, top, width: size, height: size, right: left + size, bottom: top + size };
      }
    } catch (_) {
      /* ignore */
    }
    return raw;
  }

  function readSiteState(board) {
    try {
      const target =
        board && board.game
          ? board
          : board && typeof board.querySelector === "function"
          ? board.querySelector("wc-chess-board, chess-board")
          : null;
      const g = target && target.game;
      if (g && typeof g.getFEN === "function") {
        const fen = g.getFEN();
        if (looksFen(fen)) {
          let flipped = null;
          if (typeof g.getOptions === "function") {
            const opts = g.getOptions();
            if (opts && typeof opts.flipped === "boolean") flipped = opts.flipped;
          }
          if (flipped === null && target.classList && typeof target.classList.contains === "function") {
            if (target.classList.contains("flipped")) flipped = true;
          }
          return { fen: fen.trim(), flipped, source: "chesscom" };
        }
      }
    } catch (_) {
      /* not a chess.com board controller */
    }
    return null;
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
    const rect = boardRect(board);
    const cell = rect.width / 8;
    const grid = Array.from({ length: 8 }, () => Array(8).fill(null));
    const root = board.shadowRoot || board;

    for (const el of root.querySelectorAll("img, svg, div, span, piece")) {
      const cls = (el.getAttribute && el.getAttribute("class")) || "";
      if (/\b(ghost|dragging|fade|anim)\b/i.test(cls)) continue;
      if (el.style && (el.style.visibility === "hidden" || el.style.display === "none")) continue;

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
    let cur = board;
    let steps = 0;
    while (cur && steps++ < 5) {
      const attr = String((cur.getAttribute && cur.getAttribute("data-orientation")) || "").toLowerCase();
      if (attr.includes("black")) return true;
      if (attr.includes("white")) return false;

      const df = String((cur.getAttribute && cur.getAttribute("data-flipped")) || "").toLowerCase();
      if (df === "true") return true;
      if (df === "false") return false;

      const cls = String(
        (cur.getAttribute && cur.getAttribute("class")) || (typeof cur.className === "string" ? cur.className : "")
      ).toLowerCase();
      if (/\borientation-black\b|\bblackdown\b|\bflipped\b/.test(cls)) return true;
      if (/\borientation-white\b|\bwhitedown\b/.test(cls)) return false;

      cur = cur.parentElement;
    }

    if (!screen || !screen[7]) return EYE.flipped;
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

  function countGridDiffs(prev, next) {
    let diffs = 0;
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        if (prev[r][f] !== next[r][f]) diffs++;
      }
    }
    return diffs;
  }

  function scanTurnHint(flipped) {
    try {
      if (typeof document.querySelector === "function") {
        if (document.querySelector(".rclock-bottom.running, .clock-bottom.clock-player-turn")) {
          return flipped ? "b" : "w";
        }
        if (document.querySelector(".rclock-top.running, .clock-top.clock-player-turn")) {
          return flipped ? "w" : "b";
        }
      }
      if (typeof document.querySelectorAll === "function") {
        const plies = document.querySelectorAll("[data-ply]");
        if (plies && plies.length) {
          let maxPly = 0;
          for (const el of plies) {
            const p = Number(el.getAttribute && el.getAttribute("data-ply"));
            if (Number.isFinite(p) && p > maxPly) maxPly = p;
          }
          if (maxPly > 0) return maxPly % 2 === 1 ? "b" : "w";
        }
        const lichessMoves = document.querySelectorAll("l4x kwdb, .tview2 move, .moves kwdb");
        if (lichessMoves && lichessMoves.length) {
          return lichessMoves.length % 2 === 1 ? "b" : "w";
        }
      }
    } catch (_) {
      /* ignore selector differences */
    }
    const text = (document.body && document.body.innerText) || "";
    if (/black to move|ход ч[её]рных/i.test(text)) return "b";
    if (/white to move|ход белых/i.test(text)) return "w";
    if (/your turn|ваш ход/i.test(text)) return flipped ? "b" : "w";
    return null;
  }

  // ---------------------------------------------------------------- engine

  let sessionSalt = Math.floor(Math.random() * 0xffffffff) >>> 0;

  // Centipawns, mates pinned far outside any real evaluation so ranking cannot
  // mix them up with ordinary moves.
  function cpOf(move) {
    if (!move) return -Infinity;
    if (move.kind === "mate") return move.mate > 0 ? 100000 - move.mate : -100000 - move.mate;
    return Math.round((move.score ?? 0) * 100);
  }

  // Deterministic [0, 1) roll per position+session so legit arrows never flicker.
  function hash01(key) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return (h >>> 0) / 4294967296;
  }

  function sortByStrength(list) {
    return list.slice().sort((a, b) => {
      const pa = a.pass === 2 ? 1 : 0;
      const pb = b.pass === 2 ? 1 : 0;
      if (pa !== pb) return pb - pa;
      return cpOf(b) - cpOf(a);
    });
  }

  function sortDescCp(list) {
    return list.slice().sort((a, b) => cpOf(b) - cpOf(a));
  }

  function cloneMove(move, role, picked) {
    return Object.assign({}, move, {
      role: role || move.role || null,
      picked: Boolean(picked),
    });
  }

  function closestUnused(pool, targetCp, used, maxCp) {
    let best = null;
    let bestDiff = Infinity;
    for (const m of pool) {
      if (!m || used.has(m.uci)) continue;
      const cp = cpOf(m);
      if (maxCp !== undefined && cp > maxCp) continue;
      const diff = Math.abs(cp - targetCp);
      if (diff < bestDiff) {
        best = m;
        bestDiff = diff;
      }
    }
    return best;
  }

  // Classic fixed-index ranking, preserved for API & test compatibility.
  function rankMoves(ordered) {
    if (!ordered.length) return [];
    const byValue = ordered.slice().sort((a, b) => cpOf(b) - cpOf(a));
    const seen = new Set();
    const out = [];
    for (const index of RANK_INDEX) {
      const move = byValue[Math.min(index, byValue.length - 1)];
      if (!move || seen.has(move.uci)) continue;
      seen.add(move.uci);
      out.push(move);
    }
    return out;
  }

  const PIECE_VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };

  function squareIndex(sq) {
    if (typeof sq !== "string" || sq.length < 2) return -1;
    const file = FILES.indexOf(sq[0]);
    const rank = Number(sq[1]) - 1;
    if (file < 0 || rank < 0 || rank > 7 || !Number.isInteger(rank)) return -1;
    return rank * 8 + file;
  }

  function parseFenBoard(fen) {
    if (typeof fen !== "string") return null;
    const parts = fen.trim().split(/\s+/);
    const ranks = (parts[0] || "").split("/");
    if (ranks.length !== 8) return null;

    const board = new Array(64).fill(null);
    for (let r = 0; r < 8; r++) {
      const fenRank = 7 - r;
      let file = 0;
      for (const ch of ranks[r]) {
        if (ch >= "1" && ch <= "8") {
          file += Number(ch);
        } else {
          if (file >= 8) return null;
          board[fenRank * 8 + file] = ch;
          file++;
        }
      }
      if (file !== 8) return null;
    }

    const epStr = parts[3];
    const epIdx = typeof epStr === "string" && /^[a-h][36]$/.test(epStr) ? squareIndex(epStr) : -1;
    return { board, epSquare: epIdx >= 0 ? epIdx : null };
  }

  function countPieces(parsed) {
    if (!parsed || !parsed.board) return 30;
    let count = 0;
    for (let i = 0; i < 64; i++) {
      const ch = parsed.board[i];
      if (ch && ch.toLowerCase() !== "k") count++;
    }
    return count;
  }

  function isAttackedByEnemyPawn(board, sqIdx, isWhiteMover) {
    if (!board || sqIdx < 0 || sqIdx >= 64) return false;
    const toFile = sqIdx % 8;
    const toRank = Math.floor(sqIdx / 8);
    const atkRank = isWhiteMover ? toRank + 1 : toRank - 1;
    if (atkRank < 0 || atkRank > 7) return false;
    const enemyPawn = isWhiteMover ? "p" : "P";
    if (toFile > 0 && board[atkRank * 8 + (toFile - 1)] === enemyPawn) return true;
    if (toFile < 7 && board[atkRank * 8 + (toFile + 1)] === enemyPawn) return true;
    return false;
  }

  function isObviousCapture(move, byValue, fen) {
    if (!move || !/^[a-h][1-8][a-h][1-8]/.test(move.uci)) return false;
    const parsed = parseFenBoard(fen);
    if (!parsed) return false;

    const fromIdx = squareIndex(move.uci.slice(0, 2));
    const toIdx = squareIndex(move.uci.slice(2, 4));
    if (fromIdx < 0 || toIdx < 0) return false;

    const mover = parsed.board[fromIdx];
    if (!mover) return false;
    const target = parsed.board[toIdx];
    const isEp = mover.toLowerCase() === "p" && parsed.epSquare === toIdx && !target;
    const isEnemyTarget = Boolean(target) && (mover === mover.toUpperCase()) !== (target === target.toUpperCase());
    if (!isEnemyTarget && !isEp) return false;

    const secondGap = byValue.length > 1 ? cpOf(move) - cpOf(byValue[1]) : 999;
    const moverVal = PIECE_VALUE[mover.toLowerCase()] || 1;
    const targetVal = target ? PIECE_VALUE[target.toLowerCase()] || 1 : 1;

    if (secondGap >= 75) return true;
    if (targetVal >= moverVal && secondGap >= 30) return true;
    if (targetVal >= 5 && secondGap >= 15) return true;
    return false;
  }

  // Scores how natural a move looks to a human: castling & development get a
  // small boost, awkward back-rank retreats and underpromotions get penalized.
  function humanNaturalness(move, parsed, fullMove) {
    if (!parsed || !move || !/^[a-h][1-8][a-h][1-8]/.test(move.uci)) return 0;
    const fromIdx = squareIndex(move.uci.slice(0, 2));
    const toIdx = squareIndex(move.uci.slice(2, 4));
    if (fromIdx < 0 || toIdx < 0) return 0;

    const mover = parsed.board[fromIdx];
    if (!mover) return 0;
    const target = parsed.board[toIdx];
    const isWhite = mover === mover.toUpperCase();
    const role = mover.toLowerCase();

    const fromFile = fromIdx % 8;
    const fromRank = Math.floor(fromIdx / 8);
    const toFile = toIdx % 8;
    const toRank = Math.floor(toIdx / 8);
    const backRank = isWhite ? 0 : 7;

    let nat = 0;
    if (role === "k" && fromRank === backRank && Math.abs(toFile - fromFile) === 2) nat += 12;
    if ((role === "n" || role === "b") && fromRank === backRank && toRank !== backRank && toFile >= 1 && toFile <= 6) {
      nat += 9;
    }
    if ((role === "n" || role === "b") && fromRank !== backRank && toRank === backRank && !target && fullMove <= 18) {
      nat -= 10;
    }
    if (role === "r" && fromRank === backRank && Math.abs(toRank - fromRank) === 1 && toFile === fromFile && !target && fullMove <= 14) {
      nat -= 10;
    }
    if (target && isWhite !== (target === target.toUpperCase())) nat += 6;
    if ((toFile === 3 || toFile === 4) && (toRank === 3 || toRank === 4)) nat += 4;
    if (move.uci.length >= 5 && move.uci[4] !== "q") nat -= 12;

    const moverVal = PIECE_VALUE[role] || 1;
    const targetVal = target ? PIECE_VALUE[target.toLowerCase()] || 1 : 0;
    if (role !== "p" && role !== "k" && moverVal >= 3 && targetVal < moverVal && isAttackedByEnemyPawn(parsed.board, toIdx, isWhite)) {
      nat -= 14;
    }

    return Math.max(-18, Math.min(14, nat));
  }

  function computeThinkMs(list, fen) {
    if (!list || !list.length) return 1500;
    const byValue = sortByStrength(list);
    const best = byValue[0];
    const gap = byValue.length > 1 ? cpOf(best) - cpOf(byValue[1]) : 999;
    const fenParts = String(fen || "").trim().split(/\s+/);
    const fullMove = Number(fenParts[5] || 10);
    const r = hash01(`pace|${fenParts.slice(0, 4).join(" ")}|${sessionSalt}`);

    if ((best.kind === "mate" && best.mate === 1) || isObviousCapture(best, byValue, fen)) {
      return Math.round(700 + r * 800);
    }
    if (Number.isFinite(fullMove) && fullMove <= 4) {
      return Math.round(1200 + r * 1500);
    }
    if (gap >= 95 && byValue.length > 2) {
      return Math.round(4200 + r * 3800);
    }
    return Math.round(2100 + r * 2800);
  }

  // Win mode: smooth human-friendly winning (allows slight natural variation
  // among near-equal top lines while never dropping an advantage), plus
  // deep top-2 lines and contrasting bad/awful moves.
  function selectWinMoves(ordered, fen) {
    if (!ordered.length) return [];
    const byValue = sortByStrength(ordered);
    const out = [];
    const used = new Set();

    const add = (m, role, picked) => {
      if (!m || used.has(m.uci)) return false;
      used.add(m.uci);
      out.push(cloneMove(m, role, picked));
      return true;
    };

    const best = byValue[0];
    const good = byValue[1];
    let pickedMove = best;
    if (byValue.length > 1 && !(best.kind === "mate" && best.mate > 0) && !isObviousCapture(best, byValue, fen)) {
      const bestCp = cpOf(best);
      const band = bestCp >= 250 ? 55 : 22;
      const winCands = byValue
        .slice(0, 3)
        .filter((m) => bestCp - cpOf(m) <= band && !(m.kind === "mate" && m.mate < 0));
      if (winCands.length >= 2) {
        const fenKey = String(fen || "").trim().split(/\s+/).slice(0, 4).join(" ");
        const roll = hash01(`win|${fenKey}|${sessionSalt}`);
        if (roll >= 0.6) {
          const idx = Math.min(
            1 + Math.floor(((roll - 0.6) / 0.4) * (winCands.length - 1)),
            winCands.length - 1
          );
          pickedMove = winCands[idx];
        }
      }
    }

    add(best, "best", best.uci === pickedMove.uci);
    if (good) add(good, "good", good.uci === pickedMove.uci);

    if (byValue.length <= 4) {
      for (let i = 2; i < byValue.length; i++) {
        add(byValue[i], i === 2 ? "bad" : "awful", byValue[i].uci === pickedMove.uci);
      }
      return sortDescCp(out);
    }

    const refCp = cpOf(good || best);
    const tail = byValue.filter((m) => !used.has(m.uci) && cpOf(m) <= refCp);
    const pool = tail.length ? tail : byValue;

    const bad =
      closestUnused(pool, refCp - 115, used, refCp) ||
      pool[Math.min(Math.floor(pool.length * 0.55), pool.length - 1)];
    add(bad, "bad", bad ? bad.uci === pickedMove.uci : false);

    const awfulCap = bad ? cpOf(bad) : refCp;
    const awful =
      closestUnused(pool, refCp - 300, used, awfulCap) ||
      pool[pool.length - 1];
    add(awful, "awful", awful ? awful.uci === pickedMove.uci : false);

    for (const m of pool) {
      if (out.length >= 4) break;
      add(m, out.length === 2 ? "bad" : "awful", m.uci === pickedMove.uci);
    }
    return sortDescCp(out);
  }

  // Legit mode: human-like rank + centipawn-loss profile that avoids 100%
  // engine-top tells, while spotting obvious captures, recaptures and mates-in-1.
  function selectLegitMoves(ordered, fen, level) {
    if (!ordered.length) return [];
    const byValue = sortByStrength(ordered);
    if (byValue.length === 1) return [cloneMove(byValue[0], "legit", true)];

    const preset = LEGIT_PRESETS[level] || LEGIT_PRESETS.medium;
    const best = byValue[0];
    const bestCp = cpOf(best);
    const secondGap = bestCp - cpOf(byValue[1]);
    const safePool = byValue.filter((m) => !(m.kind === "mate" && m.mate < 0 && bestCp > -400));
    const pool = safePool.length ? safePool : byValue;

    const fenParts = String(fen || "").trim().split(/\s+/);
    const fenKey = fenParts.slice(0, 4).join(" ");
    const fullMove = Number(fenParts[5] || 99);
    const isOpening = Number.isFinite(fullMove) && fullMove <= 3;
    const parsed = parseFenBoard(fen);
    // One roll per position, shared by every level. The dial then only shifts
    // the target, so 75% is always looser than 83%, and 83% looser than 90%.
    const roll = hash01(`${fenKey}|${sessionSalt}`);
    const criticalSave = bestCp >= -80 && cpOf(byValue[1]) <= -160 && secondGap >= 130;

    let chosen = null;
    let altOffset = 55;

    // Humans spot mate-in-1, glaring captures, queen promotions, and critical defensive saves almost always.
    if (best.kind === "mate" && best.mate === 1) {
      chosen = best;
    } else if (isObviousCapture(best, byValue, fen)) {
      chosen = best;
    } else if (best.uci.length >= 5 && best.uci[4] === "q" && secondGap >= 120) {
      chosen = best;
    } else if (secondGap >= 200 || criticalSave || (best.kind === "mate" && best.mate > 0 && best.mate <= 3)) {
      chosen = roll < preset.strength || secondGap > 350 ? best : byValue[1];
    } else {
      const pieceCount = parsed ? countPieces(parsed) : 30;
      const endgameScale = pieceCount <= 8 ? 0.62 : pieceCount <= 12 ? 0.82 : 1;
      const scale = (bestCp <= -200 ? 0.7 : bestCp >= 400 ? 1.15 : 1) * endgameScale;
      const baseCap = isOpening ? preset.openingMaxLoss : preset.maxLoss;
      const lossCap = Math.round(baseCap * scale);
      const eligible = pool.filter((m) => bestCp - cpOf(m) <= lossCap);
      const cand = eligible.length ? eligible : [pool[0]];

      // Distinct centipawn drift band per preset so switching 75% / 83% / 90%
      // visibly updates the chosen arrow whenever candidates exist.
      const lo = (isOpening ? preset.openMin : preset.minDrift) * scale;
      const hi = (isOpening ? preset.openMax : preset.maxDrift) * scale;
      const shapedRoll = Math.pow(roll, 1.15);
      const drift = lo + (hi - lo) * shapedRoll;
      altOffset = Math.max(45, Math.round(drift + 35));

      let bestDiff = Infinity;
      for (const m of cand) {
        const nat = humanNaturalness(m, parsed, fullMove);
        const diff = Math.abs(bestCp - cpOf(m) - drift) - nat * 0.55;
        if (diff < bestDiff) {
          bestDiff = diff;
          chosen = m;
        }
      }
      chosen = chosen || cand[0];
    }

    const used = new Set();
    const out = [];
    const add = (m, role, picked) => {
      if (!m || used.has(m.uci)) return false;
      used.add(m.uci);
      out.push(cloneMove(m, role, picked));
      return true;
    };

    add(chosen, "legit", true);
    if (best.uci !== chosen.uci) add(best, "ref", false);
    else if (byValue[1]) add(byValue[1], "ref", false);

    add(closestUnused(byValue, bestCp - altOffset, used), "alt", false);
    add(
      closestUnused(byValue, bestCp - 200, used) || byValue[byValue.length - 1],
      "warn",
      false
    );

    for (const m of byValue) {
      if (out.length >= 4) break;
      add(m, out.length === 2 ? "alt" : "warn", false);
    }
    return sortDescCp(out);
  }

  // Lose mode: gradual, natural-looking losing without dumping pieces all at
  // once; still exposes heavier mistakes and the worst move for reference.
  function selectLoseMoves(ordered, fen) {
    if (!ordered.length) return [];
    const byValue = ordered.slice().sort((a, b) => cpOf(b) - cpOf(a));
    if (byValue.length <= 4) {
      const pickIdx = byValue.length > 1 ? 1 : 0;
      return byValue.map((m, i) =>
        cloneMove(m, i === pickIdx ? "throw" : i === byValue.length - 1 ? "worst" : "mild", i === pickIdx)
      );
    }

    const bestCp = cpOf(byValue[0]);
    const nonBest = byValue.slice(1);
    const used = new Set();
    const out = [];
    const add = (m, role, picked) => {
      if (!m || used.has(m.uci)) return false;
      used.add(m.uci);
      out.push(cloneMove(m, role, picked));
      return true;
    };

    const fenKey = String(fen || "").trim().split(/\s+/).slice(0, 4).join(" ");
    const roll = hash01(`lose|${fenKey}|${sessionSalt}`);

    const noQuickMate = nonBest.filter((m) => !(m.kind === "mate" && m.mate < 0 && m.mate >= -3));
    const gradualPool = noQuickMate.filter((m) => bestCp - cpOf(m) <= 220);
    const pickPool = gradualPool.length ? gradualPool : noQuickMate.length ? noQuickMate : nonBest;

    let targetDrop;
    if (bestCp >= 180) targetDrop = 70 + Math.round(roll * 75);
    else if (bestCp >= -150) targetDrop = 45 + Math.round(roll * 65);
    else targetDrop = 25 + Math.round(roll * 60);

    const natural = closestUnused(pickPool, bestCp - targetDrop, used) || pickPool[0];
    add(natural, "throw", true);

    const mild =
      closestUnused(nonBest, bestCp - 35, used) ||
      nonBest[Math.min(Math.floor(nonBest.length * 0.2), nonBest.length - 1)];
    add(mild, "mild", false);

    const heavySource = noQuickMate.length ? noQuickMate : nonBest;
    const heavy =
      closestUnused(heavySource, bestCp - 185, used) ||
      heavySource[Math.min(Math.floor(heavySource.length * 0.75), heavySource.length - 1)];
    add(heavy, "heavy", false);

    const worst = nonBest[nonBest.length - 1];
    add(worst, "worst", false);

    for (let i = 0; i < nonBest.length && out.length < 4; i++) {
      add(nonBest[i], "heavy", false);
    }
    return sortDescCp(out);
  }

  function selectMoves(ordered, mode, fen, legitLevel) {
    if (!ordered || !ordered.length) return [];
    if (mode === "lose") return selectLoseMoves(ordered, fen);
    if (mode === "legit") return selectLegitMoves(ordered, fen, legitLevel);
    return selectWinMoves(ordered, fen);
  }

  function searchPlanFor(mode) {
    if (EYE.engine === "sf19") {
      if (mode === "lose") {
        return [{ mpv: 45, depth: 8, movetime: 750, clear: true }];
      }
      if (mode === "legit") {
        return [
          { mpv: 14, depth: 9, movetime: 360, clear: true },
          { mpv: 6, depth: 12, movetime: 580, clear: false },
        ];
      }
      return [
        { mpv: 28, depth: 8, movetime: 320, clear: true },
        { mpv: 4, depth: 14, movetime: 680, clear: false },
      ];
    }
    if (mode === "lose") {
      return [{ mpv: 45, depth: 7, movetime: 750, clear: true }];
    }
    if (mode === "legit") {
      return [
        { mpv: 14, depth: 8, movetime: 420, clear: true },
        { mpv: 6, depth: 10, movetime: 550, clear: false },
      ];
    }
    return [
      { mpv: 28, depth: 6, movetime: 360, clear: true },
      { mpv: 4, depth: 11, movetime: 680, clear: false },
    ];
  }

  async function fetchFirst(urls, asBuffer) {
    let lastErr = null;
    for (const url of urls) {
      if (!url) continue;
      try {
        const res = await fetch(url, { cache: "force-cache" });
        if (!res.ok) {
          lastErr = new Error(`HTTP ${res.status}`);
          continue;
        }
        return asBuffer ? await res.arrayBuffer() : await res.text();
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("no url");
  }

  const Engine = {
    worker: null,
    depth: 0,
    multi: {},
    searching: false,
    stopSent: false,
    activeJob: null,
    pendingJob: null,
    lastAnalysis: { fen: null, mode: null, list: [] },
    queued: null,
    ready: false,
    fallbackDone: false,
    bootTimer: 0,
    blobUrls: [],

    async boot() {
      if (window.__eyeEngineSrc && !window.__eyeEngine19Url) {
        await this.bootSf10();
        return;
      }
      if (typeof WebAssembly === "object" && (window.__eyeEngine19Url || window.__eyeEngine19WasmUrl)) {
        try {
          await this.bootSf19();
          return;
        } catch (err) {
          log("sf19 boot failed", String(err));
        }
      }
      await this.bootSf10();
    },

    async bootSf19() {
      const [jsSource, wasmBuf] = await Promise.all([
        fetchFirst([
          window.__eyeEngine19Url,
          "https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single.js",
        ], false),
        fetchFirst([
          window.__eyeEngine19WasmUrl,
          "https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single.wasm",
        ], true),
      ]);

      const u8 = new Uint8Array(wasmBuf);
      if (u8.length < 100000 || u8[0] !== 0 || u8[1] !== 0x61 || u8[2] !== 0x73 || u8[3] !== 0x6d) {
        throw new Error("invalid wasm payload");
      }

      const wasmBlobUrl = URL.createObjectURL(new Blob([wasmBuf], { type: "application/wasm" }));
      this.blobUrls.push(wasmBlobUrl);

      // Do not assign `onmessage` here: stockfish-19-lite-single.js uses
      // `onmessage || (onmessage = ...)` to attach its UCI listener.
      // Stockfish 19 worker only ever fetches its .wasm binary, so route all
      // worker fetch() calls to our validated wasm Blob URL and also pass it
      // via the hash fragment so Stockfish never builds a malformed path.
      const shim = [
        `var __eyeWasmBlob=${JSON.stringify(wasmBlobUrl)};`,
        "var __eyeOrigFetch=self.fetch.bind(self);",
        "self.fetch=function(u,o){return __eyeOrigFetch(__eyeWasmBlob,o);};",
        "if(typeof WebAssembly==='object'){WebAssembly.instantiateStreaming=function(r,imp){return Promise.resolve(r).then(function(resp){return resp.arrayBuffer();}).then(function(buf){return WebAssembly.instantiate(buf,imp);});};}",
        "self.addEventListener('error',function(e){try{postMessage('__eye_wasm_err:'+(e&&e.message||e));}catch(_){}});",
        "self.addEventListener('unhandledrejection',function(e){try{postMessage('__eye_wasm_err:'+(e&&e.reason||e));}catch(_){}});",
        "",
      ].join("\n");

      const workerUrl = URL.createObjectURL(new Blob([shim + jsSource], { type: "text/javascript" }));
      this.blobUrls.push(workerUrl);

      EYE.engine = "sf19";
      this.ready = false;
      this.worker = new Worker(workerUrl + "#" + encodeURIComponent(wasmBlobUrl));
      this.worker.onmessage = (event) => this.onLine(String(event.data));
      this.worker.onerror = (err) => this.fallbackToSf10("worker error: " + ((err && err.message) || err));
      clearTimeout(this.bootTimer);
      this.bootTimer = setTimeout(() => {
        if (!this.ready && EYE.engine === "sf19") this.fallbackToSf10("sf19 timeout");
      }, 6000);
      this.worker.postMessage("uci");
      log("sf19 booting", jsSource.length, u8.length);
    },

    fallbackToSf10(reason) {
      if (this.fallbackDone) return;
      this.fallbackDone = true;
      clearTimeout(this.bootTimer);
      this.bootTimer = 0;
      log("sf19 fallback", reason);
      try {
        if (this.worker && typeof this.worker.terminate === "function") this.worker.terminate();
      } catch (_) {
        /* ignore */
      }
      for (const u of this.blobUrls.splice(0)) {
        try {
          URL.revokeObjectURL(u);
        } catch (_) {
          /* ignore */
        }
      }
      this.worker = null;
      this.ready = false;
      this.searching = false;
      this.stopSent = false;
      this.activeJob = null;
      this.pendingJob = null;
      this.queued = this.queued || EYE.fen;
      this.bootSf10();
    },

    async bootSf10() {
      let source = window.__eyeEngineSrc;
      if (!source && window.__eyeEngineUrl) {
        try {
          source = await fetchFirst([window.__eyeEngineUrl], false);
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
      this.blobUrls.push(url);
      EYE.engine = "sf10";
      this.ready = true;
      this.worker = new Worker(url);
      this.worker.onmessage = (event) => this.onLine(String(event.data));
      this.worker.postMessage("uci");
      this.worker.postMessage("setoption name MultiPV value 6");
      this.worker.postMessage("setoption name Hash value 16");
      log("engine started sf10", source.length);
      if (this.queued) {
        const fen = this.queued;
        this.queued = null;
        this.analyse(fen, true);
      }
    },

    onLine(line) {
      if (line.startsWith("__eye_wasm_err:")) {
        if (EYE.engine === "sf19" && !this.ready) this.fallbackToSf10(line);
        return;
      }
      if (line === "__eye_ready") {
        this.worker.postMessage("uci");
        this.worker.postMessage("setoption name MultiPV value 6");
        return;
      }
      if (line === "uciok") {
        clearTimeout(this.bootTimer);
        this.bootTimer = 0;
        if (!this.ready) {
          this.ready = true;
          this.worker.postMessage("setoption name MultiPV value 6");
          this.worker.postMessage("setoption name Hash value " + (EYE.engine === "sf19" ? "32" : "16"));
          log("engine ready", EYE.engine);
          if (this.queued) {
            const fen = this.queued;
            this.queued = null;
            this.analyse(fen, true);
          }
        }
        return;
      }
      if (line.startsWith("info") && line.includes(" pv ")) {
        this.onInfo(line);
        return;
      }
      if (line.startsWith("bestmove")) {
        this.onBestMove();
      }
    },

    onInfo(line) {
      if (!this.activeJob || this.stopSent) return;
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
          pass: this.activeJob.passIndex + 1,
        };
      }
    },

    startPass(job) {
      const step = job.passes[job.passIndex];
      this.activeJob = job;
      this.depth = 0;
      this.multi = {};
      this.searching = true;
      this.stopSent = false;
      if (step.clear) this.worker.postMessage("ucinewgame");
      this.worker.postMessage(`setoption name MultiPV value ${step.mpv}`);
      this.worker.postMessage(`position fen ${job.fen}`);
      this.worker.postMessage(`go depth ${step.depth} movetime ${step.movetime}`);
    },

    onBestMove() {
      this.searching = false;

      if (this.pendingJob) {
        const next = this.pendingJob;
        this.pendingJob = null;
        this.stopSent = false;
        this.startPass(next);
        return;
      }

      const job = this.activeJob;
      if (!job) return;

      const ordered = Object.keys(this.multi)
        .map(Number)
        .sort((a, b) => a - b)
        .map((k) => this.multi[k])
        .filter((m) => m && m.depth > 0);

      for (const m of ordered) {
        const prev = job.pool[m.uci];
        if (!prev || m.pass > prev.pass || m.depth >= prev.depth) {
          job.pool[m.uci] = m;
        }
      }

      const legalCount = Object.keys(job.pool).length;
      const topMate = ordered[0] && ordered[0].kind === "mate" && ordered[0].mate === 1;
      const nextStep = job.passes[job.passIndex + 1];

      if (nextStep && legalCount > nextStep.mpv && !topMate) {
        job.passIndex++;
        this.startPass(job);
        return;
      }

      const list = Object.values(job.pool);
      if (!list.length) return;
      this.lastAnalysis = { fen: job.fen, mode: job.mode, list };
      this.emit(list, job.fen);
    },

    emit(list, fen) {
      const sorted = sortByStrength(list);
      const selected = selectMoves(list, EYE.mode, fen || EYE.fen, EYE.legitLevel);
      if (!selected.length) return;

      const picked = selected.find((m) => m.picked) || selected[0];
      const curFen = fen || EYE.fen;
      if (EYE.mode === "legit" && picked && sorted[0] && curFen && curFen !== legitStats.lastFen) {
        const loss = Math.max(0, Math.min(350, cpOf(sorted[0]) - cpOf(picked)));
        legitStats.lastFen = curFen;
        legitStats.moves++;
        legitStats.totalLossCp += loss;
      }
      EYE.legitAcc = estimatedLegitAccuracy();
      EYE.moves = selected;
      EYE.best = sorted[0] ? sorted[0].uci : selected[0].uci;
      EYE.picked = picked ? picked.uci : null;
      EYE.thinkMs = computeThinkMs(list, curFen);
      EYE.status = "ready";
      renderPeekDot();
      drawArrows();
      renderHud();
      maybeSpeakPicked(picked, curFen, false);
      log("moves", `[${EYE.mode}]`, selected.map((m) => `${m.picked ? "*" : ""}${m.uci} ${m.score ?? "M" + m.mate}`).join(" | "));
      report("moves");
    },

    reselect() {
      if (!EYE.fen) return;
      const cached = this.lastAnalysis;
      if (cached.fen === EYE.fen && cached.list.length) {
        const needsFresh =
          (EYE.mode === "lose" && cached.mode !== "lose" && cached.list.length < 30) ||
          (EYE.mode === "win" && cached.mode !== "win");
        if (needsFresh) {
          EYE.status = "analysing";
          renderHud();
          this.analyse(EYE.fen, true);
          return;
        }
        this.emit(cached.list, EYE.fen);
        return;
      }
      this.analyse(EYE.fen, true);
    },

    analyse(fen, force) {
      if (!this.worker || !this.ready) {
        this.queued = fen;
        return;
      }
      const sameActive = this.activeJob && this.activeJob.fen === fen && this.activeJob.mode === EYE.mode;
      const samePending = this.pendingJob && this.pendingJob.fen === fen && this.pendingJob.mode === EYE.mode;
      if (!force && (samePending || (sameActive && (this.searching || EYE.moves.length)))) return;

      const job = {
        fen,
        mode: EYE.mode,
        passes: searchPlanFor(EYE.mode),
        passIndex: 0,
        pool: {},
      };

      if (this.searching) {
        this.pendingJob = job;
        if (!this.stopSent) {
          this.stopSent = true;
          this.worker.postMessage("stop");
        }
        return;
      }

      this.startPass(job);
    },
  };

  // ---------------------------------------------------------------- arrows

  let layer = null;
  let toastEl = null;
  let toastTimer = 0;

  function toast(text) {
    if (!isOverlayShown()) return;
    if (!document.body || typeof document.body.appendChild !== "function") return;
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.id = "__eye_toast";
      toastEl.style.cssText = [
        "position:fixed",
        "left:50%",
        "top:52px",
        "transform:translateX(-50%)",
        "padding:5px 13px",
        "border-radius:999px",
        "font:600 12px/1.35 " + FONT,
        "color:#e2e8f0",
        "background:rgba(12,15,24,.9)",
        "border:1px solid rgba(255,255,255,.14)",
        "box-shadow:0 8px 22px rgba(0,0,0,.45)",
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
      "z-index:2147483646",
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

  // Board-local square center in [0..rect.width, 0..rect.height]. Keeping all
  // SVG geometry in board-local coordinates prevents viewport/board mixups.
  function localSquareCenter(square, rect, flipped) {
    const file = FILES.indexOf(square[0]);
    const rank = Number(square[1]) - 1;
    const cell = rect.width / 8;
    const col = flipped ? 7 - file : file;
    const row = flipped ? rank : 7 - rank;
    return {
      x: col * cell + cell / 2,
      y: row * cell + cell / 2,
      cell,
      file,
      rank,
      col,
      row,
    };
  }

  function ensureStyle() {
    if (document.getElementById("__eye_style")) return;
    const style = document.createElement("style");
    style.id = "__eye_style";
    style.textContent = [
      "@keyframes __eyeDraw{to{stroke-dashoffset:0}}",
      "@keyframes __eyeFade{from{opacity:0;transform:scale(.9)}to{opacity:1;transform:scale(1)}}",
      "@keyframes __eyePulse{0%,100%{opacity:.55;transform:scale(1)}50%{opacity:.95;transform:scale(1.06)}}",
      "#__eye_layer svg *{transform-box:fill-box;transform-origin:center}",
    ].join("");
    (document.head || document.documentElement).appendChild(style);
  }

  function paletteFor(move, index) {
    const mode = move && move.role ? EYE.mode : "win";
    if (mode === "legit") {
      if (move.picked) return PALETTE_LEGIT.picked;
      return PALETTE_LEGIT[move.role] || PALETTE_LEGIT.alt;
    }
    if (mode === "lose") {
      if (move.picked) return PALETTE_LOSE.throw;
      return PALETTE_LOSE[move.role] || PALETTE_LOSE.heavy;
    }
    return PALETTE_WIN[index] || PALETTE_WIN[PALETTE_WIN.length - 1];
  }

  function quadPoint(a, b, c, t) {
    const u = 1 - t;
    return {
      x: u * u * a.x + 2 * u * t * b.x + t * t * c.x,
      y: u * u * a.y + 2 * u * t * b.y + t * t * c.y,
    };
  }

  function planArrow(move, index, rect, flipped, prevPlans) {
    if (!/^[a-h][1-8][a-h][1-8]/.test(move.uci)) return null;

    const from = localSquareCenter(move.uci.slice(0, 2), rect, flipped);
    const to = localSquareCenter(move.uci.slice(2, 4), rect, flipped);
    const cell = from.cell;

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    if (length < 1) return null;

    const ux = dx / length;
    const uy = dy / length;
    const px = -uy;
    const py = ux;

    const df = Math.abs(to.file - from.file);
    const dr = Math.abs(to.rank - from.rank);
    const isKnight = (df === 1 && dr === 2) || (df === 2 && dr === 1);

    let ctrl = null;
    if (isKnight) {
      // Smooth L-curve along the longer leg so knight jumps stay readable.
      const elbow = Math.abs(dx) >= Math.abs(dy) ? { x: to.x, y: from.y } : { x: from.x, y: to.y };
      const midX = (from.x + to.x) / 2;
      const midY = (from.y + to.y) / 2;
      ctrl = {
        x: elbow.x * 0.7 + midX * 0.3,
        y: elbow.y * 0.7 + midY * 0.3,
      };
    } else {
      // Bend slightly if a previous straight arrow overlaps the same corridor.
      let clashes = 0;
      for (const prev of prevPlans) {
        if (prev.isKnight) continue;
        const dot = Math.abs(ux * prev.ux + uy * prev.uy);
        if (dot < 0.96) continue;
        const perpDist = Math.abs((prev.from.x - from.x) * px + (prev.from.y - from.y) * py);
        if (perpDist > cell * 0.24) continue;
        const b0 = (prev.from.x - from.x) * ux + (prev.from.y - from.y) * uy;
        const b1 = (prev.to.x - from.x) * ux + (prev.to.y - from.y) * uy;
        const overlap = Math.min(length, Math.max(b0, b1)) - Math.max(0, Math.min(b0, b1));
        if (overlap > cell * 0.35) clashes++;
      }
      if (clashes > 0) {
        const side = clashes % 2 === 1 ? 1 : -1;
        const bow = cell * 0.36 * side;
        ctrl = { x: (from.x + to.x) / 2 + px * bow, y: (from.y + to.y) / 2 + py * bow };
      }
    }

    let startUx = ux;
    let startUy = uy;
    let endUx = ux;
    let endUy = uy;
    if (ctrl) {
      const sDx = ctrl.x - from.x;
      const sDy = ctrl.y - from.y;
      const sLen = Math.hypot(sDx, sDy) || 1;
      startUx = sDx / sLen;
      startUy = sDy / sLen;

      const eDx = to.x - ctrl.x;
      const eDy = to.y - ctrl.y;
      const eLen = Math.hypot(eDx, eDy) || 1;
      endUx = eDx / eLen;
      endUy = eDy / eLen;
    }

    const tail = { x: from.x + startUx * cell * 0.12, y: from.y + startUy * cell * 0.12 };
    const tip = { x: to.x - endUx * cell * 0.03, y: to.y - endUy * cell * 0.03 };
    const headLen = Math.min(cell * 0.215, length * 0.32);
    const half = Math.min(cell * 0.125, length * 0.20);
    const endPx = -endUy;
    const endPy = endUx;
    const baseX = tip.x - endUx * headLen;
    const baseY = tip.y - endUy * headLen;
    const notchX = baseX + endUx * headLen * 0.16;
    const notchY = baseY + endUy * headLen * 0.16;
    const shaftEnd = { x: notchX + endUx * 1.0, y: notchY + endUy * 1.0 };

    const samples = [];
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      samples.push(
        ctrl
          ? quadPoint(tail, ctrl, shaftEnd, t)
          : { x: tail.x + (shaftEnd.x - tail.x) * t, y: tail.y + (shaftEnd.y - tail.y) * t }
      );
    }

    let shaftLen = 0;
    for (let i = 1; i < samples.length; i++) {
      shaftLen += Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y);
    }
    samples.push(tip);

    const mid = samples[4];
    const tDx = shaftEnd.x - tail.x;
    const tDy = shaftEnd.y - tail.y;
    const tLen = Math.hypot(tDx, tDy) || 1;
    const midPx = -tDy / tLen;
    const midPy = tDx / tLen;

    const isPrimary = move.picked || (!move.role && index === 0);
    const width = Math.max(isPrimary ? 3.8 : 2.8, cell * (isPrimary ? 0.064 : 0.048));
    const shaftD = ctrl
      ? `M ${tail.x.toFixed(1)} ${tail.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)} ${shaftEnd.x.toFixed(1)} ${shaftEnd.y.toFixed(1)}`
      : `M ${tail.x.toFixed(1)} ${tail.y.toFixed(1)} L ${shaftEnd.x.toFixed(1)} ${shaftEnd.y.toFixed(1)}`;

    const wingL = [baseX + endPx * half, baseY + endPy * half];
    const wingR = [baseX - endPx * half, baseY - endPy * half];
    const ctrlL = [notchX + endPx * width * 0.45, notchY + endPy * width * 0.45];
    const ctrlR = [notchX - endPx * width * 0.45, notchY - endPy * width * 0.45];
    const headD = [
      `M ${tip.x.toFixed(1)} ${tip.y.toFixed(1)}`,
      `L ${wingL[0].toFixed(1)} ${wingL[1].toFixed(1)}`,
      `Q ${ctrlL[0].toFixed(1)} ${ctrlL[1].toFixed(1)} ${notchX.toFixed(1)} ${notchY.toFixed(1)}`,
      `Q ${ctrlR[0].toFixed(1)} ${ctrlR[1].toFixed(1)} ${wingR[0].toFixed(1)} ${wingR[1].toFixed(1)}`,
      "Z",
    ].join(" ");

    return {
      move,
      index,
      from,
      to,
      fromCol: from.col,
      fromRow: from.row,
      toCol: to.col,
      toRow: to.row,
      cell,
      ux,
      uy,
      isKnight,
      tail,
      tip,
      shaftD,
      headD,
      shaftLen,
      width,
      mid,
      midPx,
      midPy,
      straightMid: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
      samples,
    };
  }

  function isMoveCapture(move, fen) {
    if (!move || typeof move.uci !== "string" || move.uci.length < 4) return false;
    const parsed = parseFenBoard(fen);
    if (!parsed || !parsed.board) return false;
    const fromIdx = squareIndex(move.uci.slice(0, 2));
    const toIdx = squareIndex(move.uci.slice(2, 4));
    if (fromIdx < 0 || toIdx < 0) return false;
    const mover = parsed.board[fromIdx];
    if (!mover) return false;
    const target = parsed.board[toIdx];
    if (target) {
      const moverWhite = mover >= "A" && mover <= "Z";
      const targetWhite = target >= "A" && target <= "Z";
      return moverWhite !== targetWhite;
    }
    if ((mover === "p" || mover === "P") && parsed.epSquare === toIdx) return true;
    return false;
  }

  function squareBoxPath(col, row, cell, inset) {
    const pad = inset || 0;
    const x = col * cell + pad;
    const y = row * cell + pad;
    const s = Math.max(1, cell - pad * 2);
    return `M ${x.toFixed(1)} ${y.toFixed(1)} h ${s.toFixed(1)} v ${s.toFixed(1)} h ${(-s).toFixed(1)} Z`;
  }

  function circleArcPath(cx, cy, r) {
    const lx = (cx - r).toFixed(1);
    const rx = (cx + r).toFixed(1);
    const y = cy.toFixed(1);
    const rr = r.toFixed(1);
    return `M ${lx} ${y} A ${rr} ${rr} 0 1 0 ${rx} ${y} A ${rr} ${rr} 0 1 0 ${lx} ${y} Z`;
  }

  function classifyMoveBadge(move, index, plans, isCapture) {
    if (!move) return { kind: "good", bg: "#96bc4b" };
    if (move.kind === "mate" && move.mate > 0) {
      return { kind: "brilliant", bg: "#26c2a3" };
    }
    if (move.kind === "mate" && move.mate < 0) {
      return { kind: "blunder", bg: "#ca3431" };
    }

    let bestCp = -Infinity;
    let secondCp = -Infinity;
    if (Array.isArray(plans)) {
      for (const p of plans) {
        const v = cpOf(p && p.move);
        if (v > bestCp) {
          secondCp = bestCp;
          bestCp = v;
        } else if (v > secondCp) {
          secondCp = v;
        }
      }
    }
    const cp = cpOf(move);
    if (!Number.isFinite(bestCp)) bestCp = cp;
    const loss = Math.max(0, bestCp - cp);
    const lead = Number.isFinite(secondCp) ? bestCp - secondCp : 0;

    if (loss <= 4 && (lead >= 180 || (isCapture && lead >= 120))) {
      return { kind: "brilliant", bg: "#26c2a3" };
    }
    if (loss > 320 || (move.role === "worst" && loss > 180)) {
      return { kind: "blunder", bg: "#ca3431" };
    }
    if (loss > 175 || (EYE.mode === "lose" && (move.role === "heavy" || move.role === "throw") && loss > 120)) {
      return { kind: "mistake", bg: "#e68a2e" };
    }
    if (loss > 95) {
      return { kind: "inaccuracy", bg: "#e5a910" };
    }
    if (loss <= 4) {
      return { kind: "best", bg: "#81b64c" };
    }
    if (loss <= 25) {
      return { kind: "great", bg: "#5c8bb0" };
    }
    return { kind: "good", bg: "#96bc4b" };
  }

  function badgeGlyphPath(kind, cx, cy, r) {
    const f = (v) => v.toFixed(1);
    if (kind === "good") {
      return {
        d: `M ${f(cx - r * 0.4)} ${f(cy + r * 0.04)} L ${f(cx - r * 0.1)} ${f(cy + r * 0.34)} L ${f(cx + r * 0.42)} ${f(cy - r * 0.3)}`,
        fill: "none",
        stroke: "#ffffff",
        strokeWidth: f(Math.max(1.6, r * 0.23)),
        lineCap: "round",
        lineJoin: "round",
      };
    }
    if (kind === "great") {
      const topY = cy - r * 0.5;
      const botY = cy + r * 0.14;
      const wt = r * 0.14;
      const wb = r * 0.08;
      const dy = cy + r * 0.38;
      const dr = r * 0.12;
      return {
        d: [
          `M ${f(cx - wt)} ${f(topY)} L ${f(cx + wt)} ${f(topY)} L ${f(cx + wb)} ${f(botY)} L ${f(cx - wb)} ${f(botY)} Z`,
          `M ${f(cx - dr)} ${f(dy)} A ${f(dr)} ${f(dr)} 0 1 0 ${f(cx + dr)} ${f(dy)} A ${f(dr)} ${f(dr)} 0 1 0 ${f(cx - dr)} ${f(dy)} Z`,
        ].join(" "),
        fill: "#ffffff",
        stroke: "none",
      };
    }
    if (kind === "brilliant") {
      const topY = cy - r * 0.48;
      const botY = cy + r * 0.13;
      const wt = r * 0.105;
      const wb = r * 0.065;
      const dy = cy + r * 0.37;
      const dr = r * 0.095;
      const part = (ox) => [
        `M ${f(ox - wt)} ${f(topY)} L ${f(ox + wt)} ${f(topY)} L ${f(ox + wb)} ${f(botY)} L ${f(ox - wb)} ${f(botY)} Z`,
        `M ${f(ox - dr)} ${f(dy)} A ${f(dr)} ${f(dr)} 0 1 0 ${f(ox + dr)} ${f(dy)} A ${f(dr)} ${f(dr)} 0 1 0 ${f(ox - dr)} ${f(dy)} Z`,
      ].join(" ");
      return {
        d: part(cx - r * 0.2) + " " + part(cx + r * 0.2),
        fill: "#ffffff",
        stroke: "none",
      };
    }
    if (kind === "inaccuracy") {
      const qx = cx - r * 0.2;
      const ex = cx + r * 0.28;
      return {
        d: [
          `M ${f(qx - r * 0.16)} ${f(cy - r * 0.2)} C ${f(qx - r * 0.16)} ${f(cy - r * 0.46)} ${f(qx + r * 0.18)} ${f(cy - r * 0.46)} ${f(qx + r * 0.18)} ${f(cy - r * 0.18)} C ${f(qx + r * 0.18)} ${f(cy - r * 0.02)} ${f(qx)} ${f(cy - r * 0.02)} ${f(qx)} ${f(cy + r * 0.12)}`,
          `M ${f(qx)} ${f(cy + r * 0.36)} L ${f(qx)} ${f(cy + r * 0.37)}`,
          `M ${f(ex)} ${f(cy - r * 0.38)} L ${f(ex)} ${f(cy + r * 0.12)}`,
          `M ${f(ex)} ${f(cy + r * 0.36)} L ${f(ex)} ${f(cy + r * 0.37)}`,
        ].join(" "),
        fill: "none",
        stroke: "#ffffff",
        strokeWidth: f(Math.max(1.3, r * 0.17)),
        lineCap: "round",
        lineJoin: "round",
      };
    }
    if (kind === "mistake") {
      return {
        d: [
          `M ${f(cx - r * 0.23)} ${f(cy - r * 0.22)} C ${f(cx - r * 0.23)} ${f(cy - r * 0.52)} ${f(cx + r * 0.25)} ${f(cy - r * 0.52)} ${f(cx + r * 0.25)} ${f(cy - r * 0.2)} C ${f(cx + r * 0.25)} ${f(cy - r * 0.02)} ${f(cx)} ${f(cy - r * 0.02)} ${f(cx)} ${f(cy + r * 0.14)}`,
          `M ${f(cx)} ${f(cy + r * 0.39)} L ${f(cx)} ${f(cy + r * 0.4)}`,
        ].join(" "),
        fill: "none",
        stroke: "#ffffff",
        strokeWidth: f(Math.max(1.5, r * 0.21)),
        lineCap: "round",
        lineJoin: "round",
      };
    }
    if (kind === "blunder") {
      const q = (ox) => [
        `M ${f(ox - r * 0.15)} ${f(cy - r * 0.2)} C ${f(ox - r * 0.15)} ${f(cy - r * 0.45)} ${f(ox + r * 0.16)} ${f(cy - r * 0.45)} ${f(ox + r * 0.16)} ${f(cy - r * 0.18)} C ${f(ox + r * 0.16)} ${f(cy - r * 0.02)} ${f(ox)} ${f(cy - r * 0.02)} ${f(ox)} ${f(cy + r * 0.12)}`,
        `M ${f(ox)} ${f(cy + r * 0.37)} L ${f(ox)} ${f(cy + r * 0.38)}`,
      ].join(" ");
      return {
        d: q(cx - r * 0.22) + " " + q(cx + r * 0.22),
        fill: "none",
        stroke: "#ffffff",
        strokeWidth: f(Math.max(1.3, r * 0.17)),
        lineCap: "round",
        lineJoin: "round",
      };
    }
    // "best" -> crisp 5-pointed star.
    const pts = [];
    const outerR = r * 0.56;
    const innerR = r * 0.24;
    for (let i = 0; i < 10; i++) {
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      const rad = i % 2 === 0 ? outerR : innerR;
      pts.push(`${i === 0 ? "M" : "L"} ${f(cx + Math.cos(ang) * rad)} ${f(cy + Math.sin(ang) * rad)}`);
    }
    pts.push("Z");
    return { d: pts.join(" "), fill: "#ffffff", stroke: "none" };
  }

  function placeChip(plan, plans, placed, rect, chipW, chipH, avoidBoxes) {
    const cell = plan.cell;
    const minX = chipW / 2 + 2;
    const maxX = rect.width - chipW / 2 - 2;
    const minY = chipH / 2 + 2;
    const maxY = rect.height - chipH / 2 - 2;
    const clampX = (x) => Math.min(maxX, Math.max(minX, x));
    const clampY = (y) => Math.min(maxY, Math.max(minY, y));

    const targetX = clampX(plan.to.x);
    const targetY = clampY(plan.to.y + cell * 0.36);

    const candidates = [
      [targetX, targetY],
      [targetX, clampY(plan.to.y + cell * 0.56)],
      [targetX, clampY(targetY + chipH + 4)],
      [targetX, clampY(targetY - chipH - 4)],
      [clampX(plan.to.x - cell * 0.34), targetY],
      [clampX(plan.to.x + cell * 0.34), targetY],
      [targetX, clampY(plan.to.y + cell * 0.18)],
      [targetX, clampY(plan.to.y - cell * 0.36)],
    ];

    for (const si of [6, 5, 4]) {
      const anchor = plan.samples[si] || plan.mid;
      for (const mult of [0.54, -0.54, 0.78, -0.78]) {
        candidates.push([clampX(anchor.x + plan.midPx * cell * mult), clampY(anchor.y + plan.midPy * cell * mult)]);
      }
    }

    let bestPos = { x: targetX, y: targetY };
    let bestScore = Infinity;

    for (const [cx, cy] of candidates) {
      const chipClash = placed.some(
        (r) => Math.abs(r.x - cx) < (r.w + chipW) / 2 + 4 && Math.abs(r.y - cy) < (r.h + chipH) / 2 + 4
      );
      const badgeClash =
        Array.isArray(avoidBoxes) &&
        avoidBoxes.some(
          (b) => Math.abs(b.x - cx) < (b.w + chipW) / 2 + 3 && Math.abs(b.y - cy) < (b.h + chipH) / 2 + 3
        );
      let arrowPenalty = 0;
      const pad = cell * 0.14;
      for (const other of plans) {
        if (other.index === plan.index) continue;
        let hits = 0;
        for (const pt of other.samples) {
          if (Math.abs(pt.x - cx) < chipW / 2 + pad && Math.abs(pt.y - cy) < chipH / 2 + pad) {
            hits++;
          }
        }
        if (hits) arrowPenalty += hits * 140;
      }

      const distUnder = Math.hypot(cx - targetX, cy - targetY);
      const total = (chipClash ? 50000 : 0) + (badgeClash ? 12000 : 0) + arrowPenalty + distUnder * 4.5;

      if (total < bestScore) {
        bestScore = total;
        bestPos = { x: cx, y: cy };
      }
    }
    return bestPos;
  }

  function drawArrows() {
    const board = EYE.board;
    if (!isOverlayShown()) {
      const el = document.getElementById("__eye_layer");
      if (el) el.replaceChildren();
      EYE.rect = null;
      return;
    }
    if (!board || !EYE.moves.length) return;

    const rect = boardRect(board);
    if (rect.width < 40 || rect.height < 40) return;

    ensureStyle();
    const root = ensureLayer();
    root.replaceChildren();

    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", String(Math.round(rect.width)));
    svg.setAttribute("height", String(Math.round(rect.height)));
    svg.style.cssText = `position:absolute;left:${Math.round(rect.left)}px;top:${Math.round(rect.top)}px;overflow:visible`;

    const defs = document.createElementNS(ns, "defs");
    svg.appendChild(defs);

    const underlayGroup = document.createElementNS(ns, "g");
    svg.appendChild(underlayGroup);

    const plans = [];
    EYE.moves.forEach((move, index) => {
      const plan = planArrow(move, index, rect, EYE.flipped, plans);
      if (plan) plans.push(plan);
    });

    const avoidBoxes = [];
    const badgeByIndex = new Map();
    const placedBadges = [];
    for (const plan of plans) {
      const { move, index, cell } = plan;
      const isPrimary = move.picked || (!move.role && index === 0);
      const badgeR = Math.max(isPrimary ? 7.5 : 6.5, cell * (isPrimary ? 0.18 : 0.155));
      const clampBx = (x) => Math.min(rect.width - badgeR - 2, Math.max(badgeR + 2, x));
      const clampBy = (y) => Math.min(rect.height - badgeR - 2, Math.max(badgeR + 2, y));
      const rightX = clampBx((plan.toCol + 1) * cell - badgeR * 0.35);
      const topY = clampBy(plan.toRow * cell + badgeR * 0.35);
      const leftX = clampBx(plan.toCol * cell + badgeR * 0.35);
      const midY = clampBy(plan.toRow * cell + cell * 0.5);
      const spots = [
        [rightX, topY],
        [leftX, topY],
        [rightX, midY],
        [leftX, midY],
      ];
      let chosen = spots[0];
      for (const [cx, cy] of spots) {
        const hit = placedBadges.some(
          (b) => Math.hypot(b.x - cx, b.y - cy) < b.r + badgeR + 2
        );
        if (!hit) {
          chosen = [cx, cy];
          break;
        }
      }
      const [bx, by] = chosen;
      placedBadges.push({ x: bx, y: by, r: badgeR });
      badgeByIndex.set(index, { bx, by, badgeR });
      avoidBoxes.push({ x: bx, y: by, w: badgeR * 2 + 4, h: badgeR * 2 + 4 });
    }

    const placed = [];
    const chipsGroup = document.createElementNS(ns, "g");
    const badgeOverlayGroup = document.createElementNS(ns, "g");

    for (const plan of plans) {
      const { move, index, cell } = plan;
      const pal = paletteFor(move, index);
      const isMuted = (EYE.mode === "legit" || EYE.mode === "lose") && move.role && !move.picked;
      const isPrimary = move.picked || (!move.role && index === 0);
      const alpha = isPrimary ? 0.96 : isMuted && EYE.mode === "legit" ? 0.48 : 0.68;
      const snappy = EYE.peekOnly && EYE.peeking;
      const delay = index * (snappy ? 16 : 65);
      const drawMs = snappy ? 110 : 340;
      const fadeMs = snappy ? 90 : 240;
      const headOff = snappy ? 30 : 150;

      const gradId = `__eye_g_${index}`;
      const grad = document.createElementNS(ns, "linearGradient");
      grad.setAttribute("id", gradId);
      grad.setAttribute("gradientUnits", "userSpaceOnUse");
      grad.setAttribute("x1", plan.tail.x.toFixed(1));
      grad.setAttribute("y1", plan.tail.y.toFixed(1));
      grad.setAttribute("x2", plan.tip.x.toFixed(1));
      grad.setAttribute("y2", plan.tip.y.toFixed(1));

      const s1 = document.createElementNS(ns, "stop");
      s1.setAttribute("offset", "0%");
      s1.setAttribute("stop-color", pal.from);
      s1.setAttribute("stop-opacity", "0.95");
      const s2 = document.createElementNS(ns, "stop");
      s2.setAttribute("offset", "100%");
      s2.setAttribute("stop-color", pal.to);
      s2.setAttribute("stop-opacity", "1");
      grad.appendChild(s1);
      grad.appendChild(s2);
      defs.appendChild(grad);

      const g = document.createElementNS(ns, "g");
      const isCapture = isMoveCapture(move, EYE.fen);

      if (isPrimary) {
        const isHot = isCapture || (move.kind === "mate" && move.mate > 0);
        const sqFill = isHot
          ? "rgba(244,63,94,0.32)"
          : EYE.mode === "lose"
          ? "rgba(230,138,46,0.28)"
          : "rgba(96,165,250,0.30)";
        const sqStroke = isHot ? "#f43f5e" : EYE.mode === "lose" ? "#e68a2e" : "#60a5fa";
        const fromFill = isHot
          ? "rgba(244,63,94,0.16)"
          : EYE.mode === "lose"
          ? "rgba(230,138,46,0.16)"
          : "rgba(96,165,250,0.16)";

        const fromSq = document.createElementNS(ns, "path");
        fromSq.setAttribute("data-role", "eye-sq-from");
        fromSq.setAttribute("d", squareBoxPath(plan.fromCol, plan.fromRow, cell, 0.5));
        fromSq.setAttribute("fill", fromFill);
        fromSq.setAttribute("stroke", "none");
        fromSq.style.cssText = `animation:__eyeFade ${fadeMs}ms ease-out ${delay}ms both`;
        underlayGroup.appendChild(fromSq);

        const toSq = document.createElementNS(ns, "path");
        toSq.setAttribute("data-role", "eye-sq-to");
        toSq.setAttribute("d", squareBoxPath(plan.toCol, plan.toRow, cell, 1.0));
        toSq.setAttribute("fill", sqFill);
        toSq.setAttribute("stroke", sqStroke);
        toSq.setAttribute("stroke-width", "1.8");
        toSq.setAttribute("stroke-opacity", "0.82");
        toSq.style.cssText = `animation:__eyeFade ${fadeMs}ms ease-out ${delay}ms both`;
        underlayGroup.appendChild(toSq);

        if (isCapture) {
          const capRing = document.createElementNS(ns, "path");
          capRing.setAttribute("data-role", "eye-cap-ring");
          capRing.setAttribute("d", circleArcPath(plan.to.x, plan.to.y, cell * 0.38));
          capRing.setAttribute("fill", "none");
          capRing.setAttribute("stroke", "#f43f5e");
          capRing.setAttribute("stroke-width", "1.6");
          capRing.setAttribute("stroke-opacity", "0.72");
          capRing.style.cssText = `animation:__eyeFade ${fadeMs}ms ease-out ${delay + headOff}ms both`;
          underlayGroup.appendChild(capRing);
        }

        const originDot = document.createElementNS(ns, "circle");
        originDot.setAttribute("cx", plan.from.x.toFixed(1));
        originDot.setAttribute("cy", plan.from.y.toFixed(1));
        originDot.setAttribute("r", Math.max(3.2, cell * 0.072).toFixed(1));
        originDot.setAttribute("fill", pal.to);
        originDot.setAttribute("stroke", "#ffffff");
        originDot.setAttribute("stroke-width", "1.1");
        originDot.style.cssText = `animation:__eyeFade ${fadeMs}ms ease-out ${delay}ms both`;
        g.appendChild(originDot);
      }

      // Slim contrast casing so clean arrows stay legible on both light and dark squares.
      const casingGroup = document.createElementNS(ns, "g");
      casingGroup.setAttribute("opacity", isPrimary ? "0.26" : "0.18");

      const casing = document.createElementNS(ns, "path");
      casing.setAttribute("d", plan.shaftD);
      casing.setAttribute("fill", "none");
      casing.setAttribute("stroke", "#0b1220");
      casing.setAttribute("stroke-width", (plan.width + 2.4).toFixed(1));
      casing.setAttribute("stroke-linecap", "round");
      casing.style.cssText = [
        `stroke-dasharray:${plan.shaftLen.toFixed(1)}`,
        `stroke-dashoffset:${plan.shaftLen.toFixed(1)}`,
        `animation:__eyeDraw ${drawMs}ms cubic-bezier(.2,.8,.2,1) ${delay}ms forwards`,
      ].join(";");
      casingGroup.appendChild(casing);

      const headCasing = document.createElementNS(ns, "path");
      headCasing.setAttribute("d", plan.headD);
      headCasing.setAttribute("fill", "#0b1220");
      headCasing.setAttribute("stroke", "#0b1220");
      headCasing.setAttribute("stroke-width", "2.4");
      headCasing.setAttribute("stroke-linejoin", "round");
      headCasing.style.cssText = `animation:__eyeFade ${fadeMs}ms ease-out ${delay + headOff}ms both`;
      casingGroup.appendChild(headCasing);
      g.appendChild(casingGroup);

      // Unified razor-clean arrow body inside one opacity group.
      const bodyGroup = document.createElementNS(ns, "g");
      bodyGroup.setAttribute("opacity", String(alpha));

      const shaft = document.createElementNS(ns, "path");
      shaft.setAttribute("d", plan.shaftD);
      shaft.setAttribute("fill", "none");
      shaft.setAttribute("stroke", `url(#${gradId})`);
      shaft.setAttribute("stroke-width", plan.width.toFixed(1));
      shaft.setAttribute("stroke-linecap", "round");
      shaft.style.cssText = [
        `stroke-dasharray:${plan.shaftLen.toFixed(1)}`,
        `stroke-dashoffset:${plan.shaftLen.toFixed(1)}`,
        `animation:__eyeDraw ${drawMs}ms cubic-bezier(.2,.8,.2,1) ${delay}ms forwards`,
      ].join(";");
      bodyGroup.appendChild(shaft);

      const head = document.createElementNS(ns, "path");
      head.setAttribute("d", plan.headD);
      head.setAttribute("fill", pal.to);
      head.style.cssText = `animation:__eyeFade ${fadeMs}ms ease-out ${delay + headOff}ms both`;
      bodyGroup.appendChild(head);
      g.appendChild(bodyGroup);

      if (move.kind === "mate" && move.mate > 0) {
        const mateRing = document.createElementNS(ns, "circle");
        mateRing.setAttribute("cx", plan.to.x.toFixed(1));
        mateRing.setAttribute("cy", plan.to.y.toFixed(1));
        mateRing.setAttribute("r", (cell * 0.34).toFixed(1));
        mateRing.setAttribute("fill", "none");
        mateRing.setAttribute("stroke", "#26c2a3");
        mateRing.setAttribute("stroke-width", "1.5");
        mateRing.setAttribute("stroke-dasharray", "3 3");
        mateRing.setAttribute("stroke-opacity", "0.78");
        mateRing.style.cssText = `animation:__eyeFade ${fadeMs}ms ease-out ${delay + headOff}ms both`;
        g.appendChild(mateRing);
      }

      const bInfo = badgeByIndex.get(index);
      if (bInfo) {
        const badge = classifyMoveBadge(move, index, plans, isCapture);
        const badgeAnim = `animation:__eyeFade ${fadeMs}ms ease-out ${delay + headOff}ms both`;

        const badgeCircle = document.createElementNS(ns, "circle");
        badgeCircle.setAttribute("data-role", "eye-badge");
        badgeCircle.setAttribute("data-badge", badge.kind);
        badgeCircle.setAttribute("cx", bInfo.bx.toFixed(1));
        badgeCircle.setAttribute("cy", bInfo.by.toFixed(1));
        badgeCircle.setAttribute("r", bInfo.badgeR.toFixed(1));
        badgeCircle.setAttribute("fill", badge.bg);
        badgeCircle.setAttribute("stroke", "#ffffff");
        badgeCircle.setAttribute("stroke-width", isPrimary ? "1.5" : "1.3");
        if (!isPrimary) badgeCircle.setAttribute("opacity", "0.94");
        badgeCircle.style.cssText = `filter:drop-shadow(0 1px 2.5px rgba(0,0,0,.45));${badgeAnim}`;
        badgeOverlayGroup.appendChild(badgeCircle);

        const glyphSpec = badgeGlyphPath(badge.kind, bInfo.bx, bInfo.by, bInfo.badgeR);
        const glyph = document.createElementNS(ns, "path");
        glyph.setAttribute("d", glyphSpec.d);
        glyph.setAttribute("fill", glyphSpec.fill);
        glyph.setAttribute("stroke", glyphSpec.stroke);
        if (glyphSpec.strokeWidth) glyph.setAttribute("stroke-width", glyphSpec.strokeWidth);
        if (glyphSpec.lineCap) glyph.setAttribute("stroke-linecap", glyphSpec.lineCap);
        if (glyphSpec.lineJoin) glyph.setAttribute("stroke-linejoin", glyphSpec.lineJoin);
        if (!isPrimary) glyph.setAttribute("opacity", "0.94");
        glyph.style.cssText = badgeAnim;
        badgeOverlayGroup.appendChild(glyph);
      }

      // Eval chip: dark Chess.com-style frosted pill directly beneath the move, above all arrows.
      const raw = typeof move.score === "number" ? move.score : 0;
      const shown = Math.abs(raw) < 0.05 ? 0 : raw;
      const value = move.kind === "mate" ? `#${move.mate}` : `${shown > 0 ? "+" : ""}${shown.toFixed(1)}`;
      const fontSize = Math.round(cell * 0.195);
      const chipH = Math.round(fontSize * 1.56);
      const chipW = Math.round(value.length * fontSize * 0.6) + Math.round(fontSize * 0.84);
      const rx = chipH / 2;

      const pos = placeChip(plan, plans, placed, rect, chipW, chipH, avoidBoxes);
      placed.push({ x: pos.x, y: pos.y, w: chipW, h: chipH });

      const chipIn = `animation:__eyeFade ${fadeMs}ms ease-out ${delay + headOff}ms both`;

      const plate = document.createElementNS(ns, "rect");
      plate.setAttribute("x", String((pos.x - chipW / 2).toFixed(1)));
      plate.setAttribute("y", String((pos.y - chipH / 2).toFixed(1)));
      plate.setAttribute("width", String(chipW));
      plate.setAttribute("height", String(chipH));
      plate.setAttribute("rx", String(rx));
      plate.setAttribute("fill", isPrimary ? "rgba(20,22,28,.94)" : "rgba(20,22,28,.86)");
      plate.setAttribute("stroke", pal.to);
      plate.setAttribute("stroke-width", isPrimary ? "1.3" : "1.0");
      plate.setAttribute("stroke-opacity", String(isPrimary ? 0.95 : isMuted ? 0.68 : 0.8));
      plate.style.cssText = chipIn;
      chipsGroup.appendChild(plate);

      const label = document.createElementNS(ns, "text");
      label.setAttribute("x", String(pos.x.toFixed(1)));
      label.setAttribute("y", String(pos.y.toFixed(1)));
      label.setAttribute("fill", pal.text);
      label.setAttribute("fill-opacity", String(isPrimary ? 1 : 0.92));
      label.setAttribute("font-size", String(fontSize));
      label.setAttribute("font-weight", "700");
      label.setAttribute("font-family", FONT);
      label.setAttribute("text-anchor", "middle");
      label.setAttribute("dominant-baseline", "central");
      label.textContent = value;
      label.style.cssText = chipIn;
      chipsGroup.appendChild(label);

      svg.appendChild(g);
    }

    svg.appendChild(chipsGroup);
    svg.appendChild(badgeOverlayGroup);
    root.appendChild(svg);
    EYE.rect = { left: rect.left, top: rect.top, width: rect.width };
  }

  // Arrows live in viewport coordinates; a scroll or a resize leaves them behind.
  function keepArrowsPlaced() {
    if (!EYE.board || !EYE.moves.length || !EYE.rect) return;
    const rect = boardRect(EYE.board);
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

  // ---------------------------------------------------------------- mode hud

  let hudEl = null;
  let hudButtons = {};
  let hudDot = null;
  let hudPaceEl = null;
  let hudAccEl = null;
  let hudPinBtn = null;
  let hudVoiceBtn = null;
  let hudMirrorBtn = null;
  let hudHideBtn = null;
  let peekEl = null;
  let peekDot = null;

  function listen(target, event, handler, opts) {
    if (target && typeof target.addEventListener === "function") {
      target.addEventListener(event, handler, opts);
    }
  }

  function hideOverlayNow() {
    const el = document.getElementById("__eye_layer");
    if (el) el.replaceChildren();
    if (layer) layer.replaceChildren();
    EYE.rect = null;
    if (badgeEl) badgeEl.style.display = "none";
    if (hudEl) hudEl.style.display = "none";
    if (toastEl) toastEl.style.opacity = "0";
  }

  function setPeeking(next) {
    const target = Boolean(next);
    if (EYE.peeking === target) return;
    EYE.peeking = target;
    renderPeekDot();
    if (!isOverlayShown()) {
      hideOverlayNow();
      return;
    }
    badge();
    drawArrows();
  }

  function togglePeekOnly() {
    EYE.peekOnly = !EYE.peekOnly;
    saveCfg();
    log("peekOnly", EYE.peekOnly ? "hold" : "pinned");
    if (!isOverlayShown()) {
      hideOverlayNow();
    } else {
      badge();
      drawArrows();
      toast(EYE.peekOnly ? "Скрытно: зажмите угол" : "Закреплено: всегда видно");
    }
  }

  function renderPeekDot() {
    if (!peekEl) return;
    if (EYE.hidden) {
      peekEl.style.display = "none";
      return;
    }
    peekEl.style.display = "block";
    if (peekDot) {
      if (EYE.peeking) {
        const peekAccent = {
          win: "rgba(74,222,128,.62)",
          legit: "rgba(94,234,212,.62)",
          lose: "rgba(244,114,182,.62)",
        };
        peekDot.style.background = peekAccent[EYE.mode] || "rgba(94,234,212,.62)";
        peekDot.style.transform = "scale(1.25)";
      } else {
        peekDot.style.background =
          EYE.status === "ready" ? "rgba(148,163,184,.30)" : "rgba(148,163,184,.12)";
        peekDot.style.transform = "scale(1)";
      }
    }
  }

  function ensurePeekButton() {
    if (peekEl && peekEl.isConnected) return peekEl;
    const host =
      document.body && typeof document.body.appendChild === "function"
        ? document.body
        : document.documentElement;
    if (!host || typeof host.appendChild !== "function") return null;

    peekEl = document.createElement("div");
    peekEl.id = "__eye_peek";
    peekEl.style.cssText = [
      "position:fixed",
      "left:0",
      "left:env(safe-area-inset-left,0px)",
      "bottom:0",
      "bottom:env(safe-area-inset-bottom,0px)",
      "width:68px",
      "height:68px",
      "z-index:2147483647",
      "background:transparent",
      "border:none",
      "padding:0",
      "margin:0",
      "user-select:none",
      "-webkit-user-select:none",
      "-webkit-touch-callout:none",
      "-webkit-tap-highlight-color:transparent",
      "touch-action:none",
      "pointer-events:auto",
    ].join(";");

    peekDot = document.createElement("span");
    peekDot.style.cssText = [
      "position:absolute",
      "left:16px",
      "bottom:16px",
      "width:6px",
      "height:6px",
      "border-radius:50%",
      "pointer-events:none",
      "background:rgba(148,163,184,.12)",
      "box-shadow:0 0 6px rgba(148,163,184,.16)",
      "transition:background .12s,transform .12s",
    ].join(";");
    peekEl.appendChild(peekDot);

    host.appendChild(peekEl);
    return peekEl;
  }

  const PEEK_STATES = [
    ["win", null],
    ["legit", "soft"],
    ["legit", "medium"],
    ["legit", "strong"],
    ["lose", null],
  ];

  function currentPeekStateIdx() {
    if (EYE.mode === "win") return 0;
    if (EYE.mode === "lose") return 4;
    const lvlIdx = LEGIT_LEVELS.indexOf(EYE.legitLevel);
    return lvlIdx >= 0 ? 1 + lvlIdx : 2;
  }

  function applyPeekState(idx) {
    const entry = PEEK_STATES[idx];
    if (!entry) return;
    const [nextMode, nextLevel] = entry;
    EYE.mode = nextMode;
    if (nextLevel) EYE.legitLevel = nextLevel;
    saveCfg();
    renderPeekDot();
    renderHud();
    log("mode", EYE.mode, EYE.legitLevel);
    const label =
      nextMode === "win"
        ? "Режим: Победа"
        : nextMode === "legit"
        ? `Режим: Легит (${LEGIT_PRESETS[EYE.legitLevel].label})`
        : "Режим: Проигрыш";
    toast(label);
    Engine.reselect();
  }

  function installPeekButton() {
    if (peekArmed) return;
    peekArmed = true;
    const el = ensurePeekButton();
    if (!el) return;

    let activeTouchId = null;
    let activePointerId = null;
    let keyPeeking = false;
    let slideStartX = 0;
    let slideBaseIdx = 2;
    let slideStep = 0;

    const releaseAll = () => {
      activeTouchId = null;
      activePointerId = null;
      keyPeeking = false;
      slideStep = 0;
      setPeeking(false);
    };

    const startSlide = (clientX) => {
      slideStartX = Number.isFinite(clientX) ? clientX : 0;
      slideBaseIdx = currentPeekStateIdx();
      slideStep = 0;
    };

    const updateSlide = (clientX) => {
      if (!Number.isFinite(clientX)) return;
      const dx = clientX - slideStartX;
      const step = Math.abs(dx) < 28 ? 0 : Math.trunc((dx - Math.sign(dx) * 10) / 38);
      if (step === slideStep) return;
      slideStep = step;
      const len = PEEK_STATES.length;
      const nextIdx = ((slideBaseIdx + step) % len + len) % len;
      applyPeekState(nextIdx);
    };

    listen(
      el,
      "touchstart",
      (e) => {
        if (e.touches && e.touches.length >= 3) return;
        if (e.cancelable) e.preventDefault();
        if (e.stopPropagation) e.stopPropagation();
        const t = e.changedTouches && e.changedTouches[0];
        activeTouchId = t ? t.identifier : 0;
        startSlide(t ? t.clientX : 0);
        setPeeking(true);
      },
      { passive: false }
    );

    listen(
      window,
      "touchmove",
      (e) => {
        if (activeTouchId === null) return;
        const list = e.changedTouches || e.touches || [];
        for (let i = 0; i < list.length; i++) {
          if (list[i].identifier === activeTouchId) {
            updateSlide(list[i].clientX);
            break;
          }
        }
      },
      { passive: true, capture: true }
    );

    const onTouchEnd = (e) => {
      if (activeTouchId === null) return;
      const lifted =
        !e.touches ||
        e.touches.length === 0 ||
        Array.from(e.changedTouches || []).some((t) => t.identifier === activeTouchId);
      if (!lifted) return;
      activeTouchId = null;
      slideStep = 0;
      if (activePointerId === null && !keyPeeking) setPeeking(false);
    };
    listen(window, "touchend", onTouchEnd, { passive: true, capture: true });
    listen(window, "touchcancel", onTouchEnd, { passive: true, capture: true });

    listen(el, "pointerdown", (e) => {
      if (e.pointerType === "touch") return;
      if (e.button && e.button !== 0) return;
      if (e.cancelable) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      activePointerId = e.pointerId;
      if (el.setPointerCapture && e.pointerId !== undefined) {
        try {
          el.setPointerCapture(e.pointerId);
        } catch (_) {
          /* ignore unsupported capture */
        }
      }
      startSlide(e.clientX);
      setPeeking(true);
    });

    listen(
      window,
      "pointermove",
      (e) => {
        if (activePointerId === null) return;
        if (e.pointerId !== undefined && e.pointerId !== activePointerId) return;
        updateSlide(e.clientX);
      },
      { passive: true, capture: true }
    );

    const onPointerEnd = (e) => {
      if (activePointerId === null) return;
      if (e.pointerId !== undefined && e.pointerId !== activePointerId) return;
      activePointerId = null;
      slideStep = 0;
      if (activeTouchId === null && !keyPeeking) setPeeking(false);
    };
    listen(window, "pointerup", onPointerEnd, { passive: true, capture: true });
    listen(window, "pointercancel", onPointerEnd, { passive: true, capture: true });

    listen(
      window,
      "wheel",
      (e) => {
        if (activePointerId === null && !keyPeeking) return;
        if (!e || !e.deltaY) return;
        if (e.cancelable && e.preventDefault) e.preventDefault();
        const dir = e.deltaY > 0 ? 1 : -1;
        const len = PEEK_STATES.length;
        const nextIdx = ((currentPeekStateIdx() + dir) % len + len) % len;
        applyPeekState(nextIdx);
      },
      { passive: false, capture: true }
    );

    listen(el, "contextmenu", (e) => {
      if (e && e.preventDefault) e.preventDefault();
    });

    const isPeekKey = (e) =>
      e.code === "Backquote" || e.key === "`" || e.key === "~" || e.key === "ё" || e.key === "Ё";

    listen(
      window,
      "keydown",
      (e) => {
        const tgt = e.target;
        const tag = tgt && tgt.tagName ? String(tgt.tagName).toUpperCase() : "";
        if (tag === "INPUT" || tag === "TEXTAREA" || (tgt && tgt.isContentEditable)) return;

        if (isPeekKey(e) && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
          if (!e.repeat) {
            keyPeeking = true;
            setPeeking(true);
          }
          return;
        }

        if (!keyPeeking || e.ctrlKey || e.metaKey || e.altKey) return;
        const code = e.code || "";
        const k = String(e.key || "").toLowerCase();
        if (code === "Digit1" || k === "1") {
          if (e.preventDefault) e.preventDefault();
          setMode("win");
        } else if (code === "Digit2" || k === "2") {
          if (e.preventDefault) e.preventDefault();
          setMode("legit");
        } else if (code === "Digit3" || k === "3") {
          if (e.preventDefault) e.preventDefault();
          setMode("lose");
        } else if (code === "KeyM" || k === "m" || k === "ь" || code === "Tab") {
          if (e.preventDefault) e.preventDefault();
          cycleMode();
        } else if (code === "KeyP" || k === "p" || k === "з") {
          if (e.preventDefault) e.preventDefault();
          togglePeekOnly();
        } else if (code === "KeyV" || k === "v" || k === "м") {
          if (e.preventDefault) e.preventDefault();
          toggleVoice();
        } else if (code === "KeyR" || k === "r" || k === "к") {
          if (e.preventDefault) e.preventDefault();
          const p = EYE.moves.find((m) => m.picked) || EYE.moves[0];
          if (p) maybeSpeakPicked(p, EYE.fen, true);
        } else if (code === "KeyF" || k === "f" || k === "а") {
          if (e.preventDefault) e.preventDefault();
          toggleMirror();
        }
      },
      { capture: true }
    );

    listen(
      window,
      "keyup",
      (e) => {
        if (!isPeekKey(e) || !keyPeeking) return;
        keyPeeking = false;
        if (activeTouchId === null && activePointerId === null) setPeeking(false);
      },
      { capture: true }
    );

    listen(window, "blur", releaseAll);
    listen(document, "visibilitychange", () => {
      if (document.hidden) releaseAll();
    });

    renderPeekDot();
  }

  function setMode(nextMode) {
    if (!MODES.includes(nextMode)) return;
    if (EYE.mode === nextMode) {
      if (nextMode === "legit") cycleLegitLevel();
      return;
    }
    EYE.mode = nextMode;
    saveCfg();
    renderPeekDot();
    renderHud();
    const label =
      nextMode === "win"
        ? "Режим: Победа"
        : nextMode === "legit"
        ? `Режим: Легит (${LEGIT_PRESETS[EYE.legitLevel].label})`
        : "Режим: Проигрыш";
    log("mode", nextMode, EYE.legitLevel);
    toast(label);
    Engine.reselect();
  }

  function setLegitLevel(nextLevel) {
    if (!LEGIT_LEVELS.includes(nextLevel)) return;
    EYE.legitLevel = nextLevel;
    saveCfg();
    renderHud();
    log("legit", nextLevel);
    if (EYE.mode === "legit") {
      toast(`Легит: ${LEGIT_PRESETS[nextLevel].label}`);
      Engine.reselect();
    }
  }

  function cycleLegitLevel() {
    const idx = LEGIT_LEVELS.indexOf(EYE.legitLevel);
    const next = LEGIT_LEVELS[(idx + 1) % LEGIT_LEVELS.length];
    setLegitLevel(next);
  }

  function cycleMode() {
    const idx = MODES.indexOf(EYE.mode);
    setMode(MODES[(idx + 1) % MODES.length]);
  }

  function applyHudPosition() {
    if (!hudEl) return;
    if (EYE.hudPos) {
      const vw = window.innerWidth || 390;
      const vh = window.innerHeight || 844;
      const left = Math.max(6, Math.min(vw - 240, EYE.hudPos.left));
      const top = Math.max(6, Math.min(vh - 42, EYE.hudPos.top));
      hudEl.style.left = `${Math.round(left)}px`;
      hudEl.style.top = `${Math.round(top)}px`;
      hudEl.style.transform = "none";
    } else {
      hudEl.style.left = "50%";
      hudEl.style.top = "8px";
      hudEl.style.transform = "translateX(-50%)";
    }
  }

  function ensureHud() {
    if (hudEl && hudEl.isConnected) return hudEl;
    const host =
      document.body && typeof document.body.appendChild === "function"
        ? document.body
        : document.documentElement;
    if (!host || typeof host.appendChild !== "function") return null;

    hudEl = document.createElement("div");
    hudEl.id = "__eye_hud";
    hudEl.style.cssText = [
      "position:fixed",
      "z-index:2147483647",
      "display:flex",
      "align-items:center",
      "gap:3px",
      "padding:3px 5px",
      "border-radius:999px",
      "background:rgba(24,26,31,.92)",
      "backdrop-filter:blur(12px)",
      "-webkit-backdrop-filter:blur(12px)",
      "border:1px solid rgba(255,255,255,.12)",
      "box-shadow:0 8px 24px rgba(0,0,0,.46)",
      "font:600 11px/1 " + FONT,
      "color:#cbd5e1",
      "user-select:none",
      "-webkit-user-select:none",
      "touch-action:none",
      "pointer-events:auto",
    ].join(";");
    applyHudPosition();

    hudDot = document.createElement("span");
    hudDot.style.cssText = "width:7px;height:7px;border-radius:50%;margin:0 4px 0 3px;flex:none;background:#f59e0b";
    hudEl.appendChild(hudDot);

    hudPaceEl = document.createElement("span");
    hudPaceEl.style.cssText = "font:700 10px/1 " + FONT + ";margin:0 3px 0 0;min-width:22px;text-align:center;color:#fbbf24";
    hudPaceEl.textContent = "✓";
    hudEl.appendChild(hudPaceEl);

    hudAccEl = document.createElement("span");
    hudAccEl.style.cssText = "display:none;font:700 10px/1 " + FONT + ";margin:0 3px 0 0;color:#67e8f9;opacity:.88;white-space:nowrap";
    hudAccEl.title = "Оценка точности партии (Легит)";
    hudEl.appendChild(hudAccEl);

    const makeBtn = (text, onTap) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = text;
      btn.style.cssText = [
        "border:1px solid transparent",
        "background:transparent",
        "color:#94a3b8",
        "font:600 11px/1 " + FONT,
        "padding:6px 8px",
        "border-radius:999px",
        "cursor:pointer",
        "white-space:nowrap",
        "transition:background .15s,color .15s,border-color .15s",
      ].join(";");
      let lastTouchAt = -Infinity;
      // Direct touchend so iOS multi-touch (holding #__eye_peek with another
      // finger) activates buttons even when Safari suppresses synthetic click.
      listen(
        btn,
        "touchend",
        (e) => {
          if (e && e.touches && e.touches.length >= 3) return;
          if (hudEl.__dragMoved) return;
          if (e && e.cancelable) e.preventDefault();
          if (e && e.stopPropagation) e.stopPropagation();
          lastTouchAt = performance.now();
          onTap();
        },
        { passive: false }
      );
      listen(btn, "click", (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        if (performance.now() - lastTouchAt < 450) return;
        if (hudEl.__dragMoved) return;
        onTap();
      });
      return btn;
    };

    hudButtons = {
      win: makeBtn("Победа", () => setMode("win")),
      legit: makeBtn("Легит", () => setMode("legit")),
      lose: makeBtn("Проигр.", () => setMode("lose")),
    };
    hudButtons.win.title = "Победа (Ё+1 / Ctrl+Shift+1)";
    hudButtons.legit.title = "Легит — повторно меняет % (Ё+2 / Ctrl+Shift+2)";
    hudButtons.lose.title = "Проигрыш (Ё+3 / Ctrl+Shift+3)";
    hudEl.appendChild(hudButtons.win);
    hudEl.appendChild(hudButtons.legit);
    hudEl.appendChild(hudButtons.lose);

    hudMirrorBtn = makeBtn("↻", () => toggleMirror());
    hudMirrorBtn.title = "Перевернуть доску (Ctrl+Shift+F)";
    hudMirrorBtn.style.padding = "6px 7px";
    hudEl.appendChild(hudMirrorBtn);

    hudVoiceBtn = makeBtn("🔊", () => toggleVoice());
    hudVoiceBtn.title = "Озвучка хода в наушники (Ctrl+Shift+V)";
    hudVoiceBtn.style.padding = "6px 7px";
    hudEl.appendChild(hudVoiceBtn);

    hudPinBtn = makeBtn("🔒", () => togglePeekOnly());
    hudPinBtn.title = "Режим показа: удержание / закрепить (Ctrl+Shift+P)";
    hudPinBtn.style.padding = "6px 7px";
    hudEl.appendChild(hudPinBtn);

    hudHideBtn = makeBtn("✕", () => toggleHud());
    hudHideBtn.title = "Скрыть HUD (3 пальца ×3 / Ctrl+Shift+H)";
    hudHideBtn.style.padding = "6px 7px";
    hudEl.appendChild(hudHideBtn);

    // Dragging support for phone and desktop; allow >=3-finger touch gestures through.
    let drag = null;
    listen(
      hudEl,
      "touchstart",
      (e) => {
        if (e && e.touches && e.touches.length >= 3) return;
        if (e && e.stopPropagation) e.stopPropagation();
      },
      { passive: true }
    );

    listen(hudEl, "pointerdown", (e) => {
      if (e.button && e.button !== 0) return;
      const tgt = e.target;
      if (
        tgt &&
        (String(tgt.tagName || "").toUpperCase() === "BUTTON" ||
          (typeof tgt.closest === "function" && tgt.closest("button")))
      ) {
        return;
      }
      if (e.stopPropagation) e.stopPropagation();
      hudEl.__dragMoved = false;
      const rect = hudEl.getBoundingClientRect ? hudEl.getBoundingClientRect() : { left: 10, top: 8 };
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, bx: rect.left, by: rect.top };
    });

    listen(
      window,
      "pointermove",
      (e) => {
        if (!drag) return;
        if (e.pointerId !== undefined && drag.id !== undefined && e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.sx;
        const dy = e.clientY - drag.sy;
        if (!hudEl.__dragMoved && Math.hypot(dx, dy) < 12) return;
        hudEl.__dragMoved = true;
        EYE.hudPos = { left: drag.bx + dx, top: drag.by + dy };
        applyHudPosition();
      },
      { passive: true }
    );

    const endDrag = (e) => {
      if (!drag) return;
      if (e && e.pointerId !== undefined && drag.id !== undefined && e.pointerId !== drag.id) return;
      if (hudEl.__dragMoved) saveCfg();
      drag = null;
      setTimeout(() => {
        if (hudEl) hudEl.__dragMoved = false;
      }, 40);
    };
    listen(window, "pointerup", endDrag, { capture: true });
    listen(window, "pointercancel", endDrag, { capture: true });

    host.appendChild(hudEl);
    return hudEl;
  }

  function renderHud() {
    if (!isOverlayShown()) {
      if (hudEl) hudEl.style.display = "none";
      return;
    }
    const el = ensureHud();
    if (!el) return;
    el.style.display = "flex";

    const accent = {
      win: { bg: "rgba(129,182,76,.22)", fg: "#81b64c", bd: "rgba(129,182,76,.55)", glow: "rgba(129,182,76,.18)" },
      legit: { bg: "rgba(59,130,246,.22)", fg: "#60a5fa", bd: "rgba(59,130,246,.55)", glow: "rgba(59,130,246,.18)" },
      lose: { bg: "rgba(230,138,46,.22)", fg: "#f59e0b", bd: "rgba(230,138,46,.55)", glow: "rgba(230,138,46,.18)" },
    };

    const modeAccent = accent[EYE.mode] || accent.legit;
    el.style.borderColor = modeAccent.bd;
    el.style.boxShadow = `0 8px 24px rgba(0,0,0,.44), 0 0 14px ${modeAccent.glow}`;

    if (hudButtons.legit) {
      hudButtons.legit.textContent =
        EYE.mode === "legit" ? `Легит ${LEGIT_PRESETS[EYE.legitLevel].label}` : "Легит";
    }

    if (hudPinBtn) {
      hudPinBtn.textContent = EYE.peekOnly ? "🔒" : "📌";
    }

    if (hudVoiceBtn) {
      hudVoiceBtn.textContent = EYE.voice ? "🔊" : "🔇";
      hudVoiceBtn.style.opacity = EYE.voice ? "1" : "0.55";
    }

    if (hudPaceEl) {
      const elapsed = EYE.fenSince ? performance.now() - EYE.fenSince : Infinity;
      if (EYE.fenSince && EYE.thinkMs && elapsed < EYE.thinkMs) {
        const leftSec = Math.max(1, Math.ceil((EYE.thinkMs - elapsed) / 1000));
        hudPaceEl.textContent = `⏳${leftSec}с`;
        hudPaceEl.style.color = "#fbbf24";
      } else {
        hudPaceEl.textContent = "✓";
        hudPaceEl.style.color = "#34d399";
      }
    }

    if (hudAccEl) {
      if (EYE.mode === "legit" && typeof EYE.legitAcc === "number") {
        hudAccEl.style.display = "inline";
        hudAccEl.textContent = `~${EYE.legitAcc}%`;
      } else {
        hudAccEl.style.display = "none";
      }
    }

    for (const key of MODES) {
      const btn = hudButtons[key];
      if (!btn) continue;
      const active = EYE.mode === key;
      const c = accent[key];
      btn.style.background = active ? c.bg : "transparent";
      btn.style.color = active ? c.fg : "#94a3b8";
      btn.style.borderColor = active ? c.bd : "transparent";
    }

    if (hudDot) {
      hudDot.style.background =
        EYE.status === "ready"
          ? accent[EYE.mode].fg
          : EYE.status === "analysing"
          ? "#fbbf24"
          : "#ef4444";
    }
  }

  // ---------------------------------------------------------------- loop

  let lastFen = "";
  let lastGrid = null;
  let lastHintScan = 0;
  let pendingFen = "";
  let pendingSince = 0;
  let badgeAt = 0;
  let sawNonStart = false;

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
    toast(`Зеркало: ${EYE.flipped ? "чёрные снизу" : "белые снизу"}`);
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

    // 2. Site-specific controller (e.g. chess.com <wc-chess-board>.game)
    const siteState = readSiteState(board);
    if (siteState && siteState.fen) {
      if (siteState.flipped !== null) applyFlipped(siteState.flipped);
      setSource(siteState.source || "site");
      lastGrid = null;
      return { fen: siteState.fen, turn: siteState.fen.split(" ")[1] || "w" };
    }

    // 3. React state on a DOM board: exact FEN, no guessing
    const state = readReactState(board);
    if (state.fen) {
      if (state.flipped !== null) applyFlipped(state.flipped);
      setSource("react");
      lastGrid = null;
      return { fen: state.fen, turn: state.fen.split(" ")[1] || "w" };
    }

    // 4. plain DOM board (lichess cg-board, generic): read squares, infer the side to move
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
    const baseFen = gridToFen(grid, "w");

    if (lastGrid && countGridDiffs(lastGrid, grid) < 6) {
      const mover = moverColor(lastGrid, grid);
      if (mover === "w") EYE.turn = "b";
      else if (mover === "b") EYE.turn = "w";
    } else {
      const hint = scanTurnHint(EYE.flipped);
      if (hint) EYE.turn = hint;
      else if (baseFen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR ")) EYE.turn = "w";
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

      // Rotate legit salt when a fresh game starts.
      if (state.fen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w ")) {
        if (sawNonStart) {
          sessionSalt = (Math.imul(sessionSalt, 1664525) + 1013904223) >>> 0;
          sawNonStart = false;
          legitStats = { moves: 0, totalLossCp: 0, lastFen: "" };
          EYE.legitAcc = null;
        }
      } else {
        sawNonStart = true;
      }

      lastFen = state.fen;
      EYE.fenSince = performance.now();
      EYE.status = "analysing";
      renderPeekDot();
      renderHud();
      Engine.analyse(state.fen);
    }
  }

  // Three-finger triple tap hides the whole overlay; the same gesture brings
  // it back. Fingers land on the board, so this listens in the capture phase
  // and never blocks the site's own touches.
  let tapTimes = [];
  let tapArmed = false;

  function toggleHud() {
    EYE.hidden = !EYE.hidden;
    log("hud", EYE.hidden ? "hidden" : "shown");
    renderPeekDot();
    if (EYE.hidden) {
      hideOverlayNow();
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
    // Desktop shortcuts: match event.code first so Shift (!/@/#) and RU layout work reliably.
    window.addEventListener(
      "keydown",
      (event) => {
        if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return;
        const code = event.code || "";
        const key = String(event.key || "").toLowerCase();
        const block = () => {
          if (event.preventDefault) event.preventDefault();
        };
        if (code === "KeyH" || key === "h" || key === "р") {
          block();
          toggleHud();
        } else if (code === "KeyF" || key === "f" || key === "а") {
          block();
          toggleMirror();
        } else if (code === "KeyM" || key === "m" || key === "ь") {
          block();
          cycleMode();
        } else if (code === "KeyP" || key === "p" || key === "з") {
          block();
          togglePeekOnly();
        } else if (code === "KeyV" || key === "v" || key === "м") {
          block();
          toggleVoice();
        } else if (code === "KeyR" || key === "r" || key === "к") {
          block();
          const p = EYE.moves.find((m) => m.picked) || EYE.moves[0];
          if (p) maybeSpeakPicked(p, EYE.fen, true);
        } else if (code === "Digit1" || key === "1" || key === "!") {
          block();
          setMode("win");
        } else if (code === "Digit2" || key === "2" || key === "@" || key === '"') {
          block();
          setMode("legit");
        } else if (code === "Digit3" || key === "3" || key === "#" || key === "№") {
          block();
          setMode("lose");
        }
      },
      { capture: true }
    );
  }

  function boot() {
    log("boot", EYE.version);
    installHudToggle();
    installPeekButton();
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
    rankMoves,
    selectMoves,
    isObviousCapture,
    humanNaturalness,
    countPieces,
    isAttackedByEnemyPawn,
    estimatedLegitAccuracy,
    computeThinkMs,
    cpOf,
    drawArrows,
    setMode,
    setLegitLevel,
    cycleMode,
    toggleHud,
    toggleMirror,
    setPeeking,
    togglePeekOnly,
    toggleVoice,
    formatMoveSpeech,
    maybeSpeakPicked,
    installHudToggle,
    installPeekButton,
    ensureHud,
    armPeek: () => {
      peekArmed = true;
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
// ==/UserScript==
