// ==UserScript==
// @name         Chess Eye
// @namespace    com.killywilliy.chesseye
// @version      2.7.5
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
    engineName: "",
    analysisMeta: null,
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
          { mpv: 6, depth: 13, movetime: 620, clear: false },
        ];
      }
      return [
        { mpv: 28, depth: 8, movetime: 320, clear: true },
        { mpv: 4, depth: 15, movetime: 750, clear: false },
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
          "https://raw.githubusercontent.com/delmatio/chess-eye-userscript/main/engine19.js",
          "https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single.js",
        ], false),
        fetchFirst([
          window.__eyeEngine19WasmUrl,
          "https://raw.githubusercontent.com/delmatio/chess-eye-userscript/main/engine19.wasm",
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
      }, 15000);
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
      if (line.startsWith("id name ")) {
        EYE.engineName = line.slice(8).trim();
        renderHud();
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
      const bestCp = sorted[0] ? cpOf(sorted[0]) : 0;
      const secondCp = sorted[1] ? cpOf(sorted[1]) : bestCp;
      EYE.analysisMeta = {
        fen: fen || EYE.fen || "",
        engine: EYE.engine || "sf10",
        count: sorted.length,
        bestUci: sorted[0] ? sorted[0].uci : "",
        bestCp,
        secondCp,
        bestEp: expectedPoints(sorted[0]),
        secondEp: sorted[1] ? expectedPoints(sorted[1]) : expectedPoints(sorted[0]),
      };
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

  function expectedPoints(move) {
    if (!move) return 0.5;
    if (move.kind === "mate") return move.mate > 0 ? 1 : 0;
    const cp = Math.max(-2500, Math.min(2500, cpOf(move)));
    return 1 / (1 + Math.exp(-0.00368208 * cp));
  }

  function attackersOf(board, sqIdx, byWhite) {
    if (!board || sqIdx < 0 || sqIdx > 63) return [];
    const r0 = Math.floor(sqIdx / 8);
    const f0 = sqIdx % 8;
    const vals = [];
    const isMatch = (ch) => ch && (ch >= "A" && ch <= "Z") === byWhite;

    const pawnR = byWhite ? r0 - 1 : r0 + 1;
    const pawnCh = byWhite ? "P" : "p";
    if (pawnR >= 0 && pawnR < 8) {
      if (f0 - 1 >= 0 && board[pawnR * 8 + f0 - 1] === pawnCh) vals.push(1);
      if (f0 + 1 < 8 && board[pawnR * 8 + f0 + 1] === pawnCh) vals.push(1);
    }

    const knightCh = byWhite ? "N" : "n";
    const kOffsets = [
      [-2, -1], [-2, 1], [-1, -2], [-1, 2],
      [1, -2], [1, 2], [2, -1], [2, 1],
    ];
    for (const [df, dr] of kOffsets) {
      const f = f0 + df;
      const r = r0 + dr;
      if (f >= 0 && f < 8 && r >= 0 && r < 8 && board[r * 8 + f] === knightCh) vals.push(3);
    }

    const kingCh = byWhite ? "K" : "k";
    for (let df = -1; df <= 1; df++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (!df && !dr) continue;
        const f = f0 + df;
        const r = r0 + dr;
        if (f >= 0 && f < 8 && r >= 0 && r < 8 && board[r * 8 + f] === kingCh) vals.push(100);
      }
    }

    const diagDirs = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
    for (const [df, dr] of diagDirs) {
      let f = f0 + df;
      let r = r0 + dr;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const ch = board[r * 8 + f];
        if (ch) {
          const low = ch.toLowerCase();
          if (isMatch(ch) && (low === "b" || low === "q")) {
            vals.push(PIECE_VALUE[low]);
          }
          break;
        }
        f += df;
        r += dr;
      }
    }

    const orthoDirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [df, dr] of orthoDirs) {
      let f = f0 + df;
      let r = r0 + dr;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const ch = board[r * 8 + f];
        if (ch) {
          const low = ch.toLowerCase();
          if (isMatch(ch) && (low === "r" || low === "q")) {
            vals.push(PIECE_VALUE[low]);
          }
          break;
        }
        f += df;
        r += dr;
      }
    }

    return vals.sort((a, b) => a - b);
  }

  function isPieceSacrifice(move, fen) {
    if (!move || typeof move.uci !== "string" || move.uci.length < 4) return false;
    const parsed = parseFenBoard(fen);
    if (!parsed || !parsed.board) return false;
    const fromIdx = squareIndex(move.uci.slice(0, 2));
    const toIdx = squareIndex(move.uci.slice(2, 4));
    if (fromIdx < 0 || toIdx < 0) return false;
    const mover = parsed.board[fromIdx];
    if (!mover) return false;

    const moverWhite = mover >= "A" && mover <= "Z";
    const moverType = mover.toLowerCase();
    const moverVal = PIECE_VALUE[moverType] || 0;
    const captured = parsed.board[toIdx];
    const isEp = moverType === "p" && parsed.epSquare === toIdx && !captured;
    const capturedVal = captured ? PIECE_VALUE[captured.toLowerCase()] || 0 : isEp ? 1 : 0;

    const next = parsed.board.slice();
    const promo = move.uci[4];
    const placedChar = promo ? (moverWhite ? promo.toUpperCase() : promo.toLowerCase()) : mover;
    next[toIdx] = placedChar;
    next[fromIdx] = null;
    if (isEp) {
      const fromRank = Math.floor(fromIdx / 8);
      const toFile = toIdx % 8;
      next[fromRank * 8 + toFile] = null;
    }
    if (moverType === "k" && Math.abs((toIdx % 8) - (fromIdx % 8)) === 2) {
      const r0 = Math.floor(fromIdx / 8);
      if (toIdx % 8 === 6) {
        next[r0 * 8 + 5] = next[r0 * 8 + 7];
        next[r0 * 8 + 7] = null;
      } else if (toIdx % 8 === 2) {
        next[r0 * 8 + 3] = next[r0 * 8];
        next[r0 * 8] = null;
      }
    }

    // Active sacrifice: moving a non-pawn, non-king piece into an attacked square
    // for less immediate material than its own value.
    if (moverVal >= 3 && moverType !== "k" && capturedVal < moverVal) {
      const enemyAtt = attackersOf(next, toIdx, !moverWhite);
      if (enemyAtt.length > 0) {
        const defenders = attackersOf(next, toIdx, moverWhite);
        if (defenders.length === 0 || enemyAtt[0] < moverVal) return true;
      }
    }

    // Passive sacrifice: leaving another non-pawn piece undefended or under lesser attack.
    for (let idx = 0; idx < 64; idx++) {
      if (idx === toIdx) continue;
      const ch = next[idx];
      if (!ch) continue;
      const white = ch >= "A" && ch <= "Z";
      if (white !== moverWhite) continue;
      const type = ch.toLowerCase();
      const val = PIECE_VALUE[type] || 0;
      if (val < 3 || type === "k" || val <= capturedVal) continue;
      const enemyAtt = attackersOf(next, idx, !moverWhite);
      if (enemyAtt.length > 0) {
        const defenders = attackersOf(next, idx, moverWhite);
        if (defenders.length === 0 || enemyAtt[0] < val) return true;
      }
    }

    return false;
  }

  function classifyMoveBadge(move, index, plans, isCapture, fen) {
    if (!move) return { kind: "good", bg: "#96bc4b" };

    const activeFen = fen || EYE.fen;
    let bestCp = -Infinity;
    let secondCp = -Infinity;
    let bestEp = -Infinity;
    let secondEp = -Infinity;
    let hasAlt = false;

    if (EYE.analysisMeta && EYE.analysisMeta.fen === activeFen && EYE.analysisMeta.count > 0) {
      bestCp = EYE.analysisMeta.bestCp;
      secondCp = EYE.analysisMeta.secondCp;
      bestEp = EYE.analysisMeta.bestEp;
      secondEp = EYE.analysisMeta.secondEp;
      hasAlt = EYE.analysisMeta.count >= 2;
    } else if (Array.isArray(plans)) {
      hasAlt = plans.length >= 2;
      for (const p of plans) {
        const v = cpOf(p && p.move);
        const ep = expectedPoints(p && p.move);
        if (v > bestCp) {
          secondCp = bestCp;
          bestCp = v;
        } else if (v > secondCp) {
          secondCp = v;
        }
        if (ep > bestEp) {
          secondEp = bestEp;
          bestEp = ep;
        } else if (ep > secondEp) {
          secondEp = ep;
        }
      }
    }

    const cp = cpOf(move);
    const moveEp = expectedPoints(move);
    if (!Number.isFinite(bestCp)) bestCp = cp;
    if (!Number.isFinite(bestEp)) bestEp = moveEp;
    if (!Number.isFinite(secondEp)) secondEp = bestEp;
    const epLoss = Math.max(0, bestEp - moveEp);
    const epLead = Math.max(0, bestEp - secondEp);
    const sac = isPieceSacrifice(move, activeFen);

    if (sac && ((move.kind === "mate" && move.mate > 0) || (epLoss <= 0.025 && cp >= -150 && cp <= 850))) {
      return { kind: "brilliant", bg: "#26c2a3" };
    }
    if ((move.kind === "mate" && move.mate < 0) || epLoss > 0.21 || (move.role === "worst" && epLoss > 0.14)) {
      return { kind: "blunder", bg: "#ca3431" };
    }
    if (epLoss > 0.12 || (EYE.mode === "lose" && (move.role === "heavy" || move.role === "throw") && epLoss > 0.08)) {
      return { kind: "mistake", bg: "#e68a2e" };
    }
    if (epLoss > 0.055) {
      return { kind: "inaccuracy", bg: "#e5a910" };
    }
    if (epLoss <= 0.003 && hasAlt && epLead >= 0.2 && secondEp < 0.85) {
      return { kind: "great", bg: "#5c8bb0" };
    }
    if (epLoss <= 0.005) {
      return { kind: "best", bg: "#81b64c" };
    }
    return { kind: "good", bg: "#96bc4b" };
  }

  // Authentic 96x96 Chess.com move classification PNG icons embedded inline.
  const CHESSCOM_BADGES = {
    brilliant: "data:image/png;base64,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",
    best: "data:image/png;base64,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",
    great: "data:image/png;base64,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",
    good: "data:image/png;base64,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",
    inaccuracy: "data:image/png;base64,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",
    mistake: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAZuUlEQVR42uV9eXRc1Znn77v3vVf1qlSlXd6EbGNsjIyhE5JACGDcdDpnknTonER2Oj0zZ7KwnCbd2ZuZHNJG3Z05nDAe6AU6MU1CmAQSi8CEjpNhoLGNCWCDwYAtb8jGsvZdtb/l3m/+eE+27HiRbFWpzLxznuVTUlXd9/v25X6XMEsXA4SNLQIAaE2bOuF3P7zKPJLKLyXCJYZAM4iXEahRM88hoAZECWa2ATJBYAJcAA4zjxNojIB+Ju4C6CAz7RaKO+Yl7YN0205v8vdsXrfKuHFFA2NNmyaAZwMHKjnw6yC2YJVY3brVP/7aKqO7avByYlwvJH1YK34/iBsjpohLIggCNANKMxQDWjMYAIeQEQUPIgRBEiDFpPcww/F0lkFHDYFdSvPLDHphbAztl7e2uycQA1s1tUK/JwnA6yDa2kFr2qAAgDdCDvZefh1Df1pr+igIzUlbgBlwfIanNJSG5kBcGASiAHQiOuXamRkgCuky6T1CQFhSwDICwqQLGgDvlYRnwPR03bw9L9CaYF0bWyBbmsGlIgSVAngAmHig3nuvWCwt9XkGr5WCVkZNAcdnFDwNgH0OYKNJjD0T6o4DkjATgQEyoiYhYgoUPIbW+i2A2ljwz+d8pf2dU637giPAunUQK1aA1oSc1XvfZVcz4S8JuDlhGxWOx8i7mgHWICJC8MAltEGawJqZpG0JipqEdF7lNOhXrPHAgm/s+d0EIe4G0FokQhSFALyxRU4Y1s71zR+KmvhrDfp03BIiU1BQzD5AotSgn4kYAGtJZFREJTIFzVLwkwUP32/6ZvuOCZU5oabKlgC8DgKtYAL48H2XLqoQ8i6f6YvxqKBUXgHMCkSCZsH4T1lVMWsQyWRUIOswS9I/yWrduvjr+99lgLAONJNqiWaO649xCHXft+KrUuC7FVFRM55TzMyaiCQuoIuZFUCiMiYp7+gRDf7ev4y039/aCj2T0kDnv1AQ1rQIamtTnfcuvzwaEf8Ys+TqjKPhKa3EBQb8yZdmVqYUsiIiUPDU5pzSf9X0tX27uaVFYmObDoz6LBGA10FMiGPffc23CUn3RgxKpB3lg0kSlaeqOQcmYxCrREQanuK06/G35n+jfcPJGJSUABOGtnN9o20ZlQ/ELfpCxtHwNV/wXH8mtSQFyYqoQLagf7R3NHvH6tYjBW5pkdTWpkpGgM3rYKxuhX/0npWNkZj6RTwirx3NKgVAvFe4/ozSAOjquJQ5R7+Y99zPNX3zYPcEJtP9PDF98FcZq1vhH1q/4sqIrV+ImuLakazvE0G+18EP0x5EBDmS9f2ISddFDXNbx/pLV65uhc8bW2RRCRCAv9U/fM/yaxIWnjUMWpzKK18QGfj/7BJERiqvfNMQi5OW8dyBe5ZfQ2va1OZ1q4yiqKAJnX/w+8s/XBUVm0hQdd7V71l9Px0vybaEZMZIwdcfv+jre7dPDkRnhAAbWyDXtEF1rL90ZYVhbJECNQWPFRFkKWUfoPDn6RV0kIrjUtsFZVsklcJQwVWrm769b/cEZudNgAk3q3P90gWWYb1kSWrKuUqVJLAiEQDOGqw8QLlg5YerpknxKwMkQdIESRMQZvBrrUtGDGZWsYiUns9HCsK/duFf7u+ZiotKZw2y7gb1zL8qSrnc5oqo/FCqoHxCMXU+BcBDg70CWDkgIwqZmAujahFk5QLIWB3IjAW5Z98BF8ahsgPwRzuhUl3Q+REwM4QZAwwLYI1jxYOipjLYT0alkXH0K75K/uFFqVcc3A0+U7B2RiC33L1Krm7d6h9dn3uwtsL4UODtFBF8IQHtgwtpQFow65cjevGNiCy6HlZDMyiSODMA2oNO98HtewuFjs0ovLsNKt0DMmyQGS26RBACw1wTN64Zzo4/SK34wmasMoCt/rQlYMKQHF3ffFt1XP5gPK/8sxHsvFQNM7SbhogkEV3yh4ivXAOr8YMgaZ1k9dTpbQSd6NSpTD/y7f8bmTcfhz/SARFJACQDiSju5Sej0hjLebde9M19D53JKNOZ9H7Pvc3NRgSvakbU1zNXIDmZ69nLAwBiy/8Eiatvg1F36YmAEx03wlMqvejgT0MzpfOjyLz+CDKvPQz28iArfnpCzlBW1RBgAgq+J65a8K3d+05nD8Qpi+VYB94IqST/MGKKmK/ARQGfBHRhHLLyItR+5mFUf+J/BuCzDrmUA7VEYooOW0goIUNOZ0ArCLsayY98HXVrH4NZtwy6kAr+pohWzFfgqCViLPUG3ggJrAuxPVsgtrFFUGur7u5afnt1zLguk1d+UdxNIcBOGvYlf4yGz7chuuiG48CTmAboZ3FdxXFCWHOvQN3axxFdeG3xiUCQ6YLyq2Py+u6u5tuptVVPdIFMvuTJZcQb72jnOyqXz4OQbUpzROki5HdIgL0crAUfRO1nHg50s1Yh51JxYggSACuQGYO99GNwjr4ENXY0MM7F8pCYKGzguOavVtf8tPLWF9IAxNatxz2BEyiyYkULEYEdFt9N2qLG8TUXJb9DBPZdWA3LQdIKfHxRgpiOJKAVKFKBmk/eD2FXA8otWmmcCOT4mpO2rBWmvIsIvGJFC53SCE+UE7vvW7nMFGqXZliaQcVZHYGg4WmJ5M0bULXkw2CtQKJEgbX2AWEgu+tnGHvmv4GilcX0jFgQWAh4StH75n19z77JZc1jEtC2ooUIYGL/znhURjWzLlrRHgwhJcbSWbyy4RZkeveDhARrPT1f43ziDdaIrWyB2bAC7OeLo/pCblPMOh6REcX62wQwJkmBmOD+NWvaVO8/XrFYClqbzitmFC/VQABYa1RUxKHzo3j1oS+iMN4LEgJ8Ok5kBmsF1ioEn8Lga+K1aa6AGSQt2Jd9Cuw7vxdDzLTuS+UVG5I+1/8PK5bQmjY10XckAGALVgWE8L1bEraMKWZFRe5cUAzETY0ljdXI9L2D1//1FviFdNCTdYJRDIAHEUjIUE0RtPJCex6+diwRN53kHiN68Q0QVkVR4wICSDOrZFTaSusvT8acOEx39f9zc4Xn8t6IKRodn3UpenYYgCGAwQzQ0dmPBe//E1z15YdO4EYK/6+cHAb3bsbgvs3I9nfAd3MQ0kRFwxLMu+pPUX/Z6kmfSlP8dgJ7eQw8+in4Y0dAhlU0j4gBHZEkHJ+7IknVXP/l/WlmkIF1qyRat/rKp48loqIx7ShNxZXHE1SR0kB9BeAtmIMjO59GNFmPyz/3/eOS4hXQue0RdL70U6R6D0IrDZIGiASYGYMHtqPz5V9gwVWfwoq198CK14TZUZqaGjJtyMRc+MMHASNStFwRAcLxtU7YsjGbwscAPIG7V0mjrb2BAUBr/WckDA6bWkt6KQ3MSwLu3Aa8s+VHMO0EFq76EnJDndj/b/8d/ftehBGJI56oQkVUIGIQDAFoZhR8IJXXePflX8BzMvjArT8BCWOKjxBIgYgmpyE55xsZEGvwnwF4ArhREwCM/9Py2rRHB01DVHs+82zWdjsGPIymMoglquHmM1Ceh2RlEvUVhKQtYMjAiZ0MousD/WmNvuEMbvjr/4Nk44qwwe0sghxG3SObvoHc7l9CRCsBVkUt6JuSyFd6lAu8tPE7+4YNAMh4dF3CltXpgtZEs9evSQQsqjOhUYF0LgvTMLGgNob6hIAUBK0ZSv++C2pIoKnGAPsGnOzY9EwBAFZuEb3QEwMzT7NORGV1Buo6AL8ygl/QakMQ07FEDGapvhqAuaTeRMaRiBoE2yIoDfhniAqZAV9rzK1NINGw8LiTMwXNzAC87OiEc1wCu8falERMuAnArwQDxOBrXZ+JZxH8Y/EBA5KA6phAxCT4egqlO2FC58cRX3IjotWNmBIfhYbay2eRH+uFMKySEIBBwvGZCLiaGSR6772siRnLXJ9RevN7etPoh1XEsy5IGGA3BbPmYiRX3TllEMNNTsgOHoIz2hUQoARlSzAoxHpZ7/+4rEnAossihqj09Owa33Nq1xAG2ElDJuaj9jM/gpFcEFJtCoLMgZEY3vc8yM8CJequIQJ5itk0RJVPYrkgzSsNScAs7RI893yOAS6Mw6hehLrPPgKj9pLAg5mSFmUQCfhODv07fwnbjkFrXUruYlMSIHCl0IRmQcdk8gK4giKLzg3Dmv9+1K19bBL4U+Ni1hogwpGXHoMe3o9INHb6HFSRspHBLhW+1GCNhZpREjdsZpqzAJ0fQ/yKtaj6o78N67t6yvUEZg0SEvmRo+h45n401QapaC7hllEKt9AK4kUGgDl+sBmUyp7zmcFeHpWr7kTimjuOB1NCTGM3CcDKwxuPfg2mN4KqeB2UVqV+ePI1g5kaBIBapQEudwIQwG4OVR/9uwB8VlM3uBNhaOie7t74HQzt34qmebVFjXzPNCVAB40bNQJAUgecUb4EEBK6kEJy1Z2I/8GfBxWtibbFKYPPICGx/+nvoWPLj9G0oAEVlobiWeEl0szQ4EoBogiXs/klCc6PI9b8p0hcffvx4v1U022sw1qCwP6nv4e9v70PcxrqMDchoPTscV1ocyyjXPbqnrZ4rwqQVU2ouunuUHhpWuATCbDysHvjf0XH1p+gtrYWTbVy1p2+IAwhw9CAFuVKBBJgr4DENX8BEauZxP1TcTWDIr+bHsKuR+9Az1vPoaauHovrJASVJug9qyekWRus2RWSoprLkPu9PMzaS2BfdnPYJSemBX62/x3sfPgWjBzdjfqGBiyqERAicAFn2+CF3fOu4SnORwwRVWWWipjg/uiSmyCs2JS5f8LPT/e0Y8cP/hOyw91YMLcejZXHPNlZf0hmsBBEijknPMUpUY4KiBkkTUSaPjz1BFuo89O9+7D9gc8jN9qHhfNqcVEVgUEoJ2dDCMD1OC08xUNGGBeXFwGCNkKj5uKzb02a3O7lO3jzZ99AfrQXSxZUY24Ss+Jqni0XZAiCp/SQcDzuIiqzVFxgoSAiCYhIxZTyoxOtKwN7nsfo4ddwSVM9amNBWpvKcCoIEeB4ukuMZVQHM8p0lXIaO2kDDhrtfAvzKwXqEvJYFa1MsyoYzet3jM4xd+9KZZflQjUImhmk1VlbTYK2RgVbeognDPiKyze0Z5CrGO8OuvvFjsOZ/em8yhuSBJdTSpoIrDwIMxJ0v0njWBfcqW5hWCAhkYiGfn4ZjzowDaJ0QeVePezsIwBzd/3tsm2Laq1L0gXNQpQH4xARHMdB9qJPonLJR8LJZuL0YaUQcHIpuK8/hCqMQJFRdn5F0H8FTtiCjgy6B69cd+AGA8DQwLj39rK5kUvgsC5ZbW4KcioME50v/Rz+tsfO6gQRAE9pLJybRHVtDGH/Shnqf9aWJNk37r0NYNAA4O/pLWz/0JL4p4nKpyzDDBiCUFVdiVReQ0xhZRECKmwDrHXZ6n8iIsdn7O0pbAegDAB4Ymdq+yevrMxV2jLm+uUTEROAphoJX4mpDtCAIQHN5av/LYPEYMbPPfFaenuQaReE3+3P7u0edd+yLYFSbKKdZsoWlkFTug0BlHVqHaxtS6B7xH3zxXcy+6Q43oY49EpH/jmlGVxuM39Igqdxl3NdiQmkFGP7ofy/AxgCAEMH8qoefH5gy83vq7y9PmnU5V3NoiwIwdCFsakLJVGw2YJk2XXZaAbblhQ94/7Qg88PbAGgtGYYDJAUxJ3Dqn13V2Hrx69MfCbn8uz3SXCwSTt++WdBkbO1j4ebLdwMCoc2Q3tZkDDKSh8xmG2TaE9XfnPnsGqXgqA0B4M3dLDQkQ1bhn99zRL7E6YUkVlNTwsJnR9D4urbUXnjd6b11tyeJzH6m28Bllk2UsAMtoSgkayf37BlcBOAkRBziHDqODGz+2x7+tX2HmdbIipIzzb7sIZZtyxQP74T1APOdCsPYAWjehEgjLJSQRrMCVtQe7fz4rPtudeY2Z3okDnm30lBnAR6H3h+6MnxnHJMQcSznpH2gu4HYQTFmLPdJIOBTign1QOYgmgspwr/9NzQL5NArxT0ezvlWTMwvrFl/Ok3Ujve6Mw9m7QlaT27Lum5pNNYGGG6sWxmyumkLen1d3PP/vrN1KvjG1vGwziFTx5VQHJtm4rF0PPdJwc2DqX90agpJmYdXDgXGWXTZ6kZHDUEDaS90b95qm9jLIYeubZNTfYmxAlal0Gbvr1q6I3O3J5Nb6Uet61y6B+YbtggS7bbZUqejyVo06704290Ftqzj7QMhiUKPu24mtWtW/3FcXT/xaPdmw70ObsqbSk0s75gCCCMslE9VbYUB/qcN776ePemxXF0n2pqljiVQ30ogwET6Fn3VN8P0gWVtSRdMKqIhIHZzinqcDdkpqAy657q+6FQ6D6UwcCpRFOcrhbywUvR8es3U/vadqZ+aFuCBC4MKSAx++kIAuuYJejJnakNv34ztfeDl+LQ6SYnitOFlS/tR7qhMnL0az/tfmZHR/Y31XFDal36VmKeGDk51RsUNnDxLBVcWNVUGHLHodymr/y0+//WJyPdL+1H+nSGSZwptu8fcw7bNsY++0DnhncGnLer4oZUJXNN+fisCGkcH9x3ujuctmVEw1zQLGx50JpVVdyQB/sKb332n488lLQxMjDuHDqTVyDOvK0eXFuLt8fyKnXrj7vvGUh5XUlbiqITgRnStNHz6hPIjhyFlx+DmxmGmx059Z0ZgZsZRmG8H+++8GNoNxuqIi7huAXWFbaUAymv65ZHjt4zllep5lrsDlUPn+tmRALAc+agob8ff9ByVeVF6/98/j0VEVmXcZSWVJx9xQzAkAKHe9MY9W1ErAjOTnOCVgrkjKG5KVlSQ6yYdUVEinRBDX/rFz13tu0YPzp3Lt7o68Pg2XziqdR/KZtFdk4l9I7DjjWWVbuuXxa/Nh6RMcfXWhTpSQUxPDYwkspDuXn4rnPGW7kF+J6HREUUtXFZcvCzBTW27qm+u3728tiROZU42D+M7qkEJFMFjwBwTYXVPJJxm754ffWiv7l57t9XxWRtKq+UFMUr5I/lgl0sU5waioRNMGVp+kCVZpW0pRzLqeG//1XfXf+6bfTdmgqrcyTjtk81GpwOcJR31WBVzIy/3JHVRwa9l6+/NP6+uoRZnXe1oiKpo3iEpnzHIgRBpQFfa1bVcUMOpfzOb2/svetnr4wdrYqZvaNZb/d0QvHpci4VPN1XFTPju47mxI5D+a3XLY0tbay15uddrcPTM2mmB3hM5y5FkAUw11QY8tCg88Z/3tC17rn29EhVzOwZy3lvTjcPci5gEQCOm1iZ9bAoZkn19FcX3vqBxbGbHZ/h+Lpoxnm2L8WsI4YQUZOw83Du3z55/5F/ybnKiJs4nPWw+1ySUOequ8nT6I9EoAsuz3n0pdEXF9WafUsarCurbBkpeMWRhtlMLTCYq2wpco7OPPn6+P0tD3Q+phVHrQj25l3sO9cMoDyveZgKIzaQtixc9NTr6QNdI97vLl8QbZxfbS5gBvmaVXhS6gVJCAaYNeuIKUQiIqhjwHntrif7Wr//m8FdMQu2VNhZUDhyPunX8wVm4osT8Qg+kHUQB+A+/KWmj3+0Of4fa+NG7XhBwdesRXCI54UCPDSzNgSJSltiOOMPP9ee/V9ffLjztwCseATZrIOdAFLnm/ueCUwmFiDjJlYUNC5WCunrlsbrWz8953PN8yP/oSJqWOkJQgQiQeXauabBbAgSiahEpqCcPT2FZ/7u6f6fb92XHZASiahAR9ZDOwA1E4WHmQJi8kIa4hF5RdZRMQDpL11fvezLN9S2LKq3bkjY0swWNFyldUiFsjlPmJlhSSHiUYFUXnmHh9ytP9o6/MTD20YPBBIuc1lHvQVg4BTPXDYHOk8syrAsLDUgl+RcxQDy/+Uj1Uu/cH3NJxbXR1bVxGXSU4ycq6GZFc3wEeZTPeKcmVkQyZglYEjCaFalOgYLW3+8bXTTo78bPQjAti0pFNQ7rouDAPyZLrcV44EnL7AiZmKZT2h0XfgA8jc2x+ffdkPt9Ssb7dU1FXJZMirhKUbe01CaNQXTlCj8l2buNNTgTPmwEU3YpoApCemCwkjW37+7q7DlB88Pv7B5f7YPQNS2YBLjaM7DAQCZmeT6kpwpf9Jiq2ImljDJ+XlXAUAWQOQrN9Ut/eMVFdcsmRO5qtIWi5O2YQoCXMVwfQ1fhydc4/g0Fwoi3VOumyiEeHJfBJEwBJFlECxJ0Ayk8r43ntOHDw06r/12d2b7g/8+dBCAA6DCtiQTq56chw4AY8UCvhQEOOm0tSCzYFlYaJBszAU2wgFQABD9/NXVjTc1x5dfMieysiFpXByzxPyoJex4RBzrVNTM0Dr4yXz8Qyf0lyCCEOGRruE3Zx2NgqvzOVf3DKT8Qwf6nbc3t2f3PbZ9tGviuwFEYhGZ97Tq8jwcOYnjizrOrWRDok56EAPAHNvAAhKyLucqC4AXAqIlELtuWbz6I0tjCxY3RObNqzTnVsZkQzwiqi0DcUNQVBAMQWQEtGClGb6vueB5yOVcPTKSV4O9Y17vu0NO7wv7c90vH8iOKiAX1kCiEjAjlnRZq6G8j67QuPqlAr7UBMAZHiwCoD5mop6ErNWMWN5VInTz3JAwk99vVtnSitvSsC1IpcCugs7mlT+WV174nsmfbwKwAEjbkloQcqzVcM7DAIIWcecs63tPEeBsxAgyykDSN1EdlUgQy7jPsBiQSimhFEjhlFUmIQFICUgpFQHKILhMKlNQyBgeRvNB4JQ+xXfO2tTIcgmIzgSCCLk4GkqLGQUMjmDyLm4NB9oJpMWbZFs84JSHac4q6OVIgNOticv4M9+zBJiptV4QjWT/D4n8Mqo2ZD8UAAAAAElFTkSuQmCC",
    blunder: "data:image/png;base64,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",
  };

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
      const badgeR = Math.max(isPrimary ? 10 : 8.5, cell * (isPrimary ? 0.21 : 0.18));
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
        const badge = classifyMoveBadge(move, index, plans, isCapture, EYE.fen);
        const src = CHESSCOM_BADGES[badge.kind] || CHESSCOM_BADGES.good;
        const size = bInfo.badgeR * 2;
        const badgeAnim = `animation:__eyeFade ${fadeMs}ms ease-out ${delay + headOff}ms both`;

        const img = document.createElementNS(ns, "image");
        img.setAttribute("data-role", "eye-badge");
        img.setAttribute("data-badge", badge.kind);
        img.setAttribute("href", src);
        if (typeof img.setAttributeNS === "function") {
          img.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", src);
        }
        img.setAttribute("x", (bInfo.bx - size / 2).toFixed(1));
        img.setAttribute("y", (bInfo.by - size / 2).toFixed(1));
        img.setAttribute("width", size.toFixed(1));
        img.setAttribute("height", size.toFixed(1));
        img.setAttribute("preserveAspectRatio", "xMidYMid meet");
        if (!isPrimary) img.setAttribute("opacity", "0.95");
        img.style.cssText = `filter:drop-shadow(0 1px 2.5px rgba(0,0,0,.45));${badgeAnim}`;
        badgeOverlayGroup.appendChild(img);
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
  let hudEngEl = null;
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

    hudEngEl = document.createElement("span");
    hudEngEl.style.cssText = "font:700 9px/1 " + FONT + ";margin:0 3px 0 0;opacity:.88;letter-spacing:.2px;color:#38bdf8";
    hudEngEl.textContent = "SF";
    hudEl.appendChild(hudEngEl);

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
    if (hudEngEl) {
      hudEngEl.textContent = EYE.engine === "sf19" ? "SF19" : EYE.engine === "sf10" ? "SF10" : "SF";
      hudEngEl.style.color = EYE.engine === "sf19" ? "#38bdf8" : "#f59e0b";
      hudEngEl.title = EYE.engineName || (EYE.engine || "stockfish");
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
    isPieceSacrifice,
    classifyMoveBadge,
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
