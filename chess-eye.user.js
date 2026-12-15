// ==UserScript==
// @name         Chess Eye
// @namespace    com.killywilliy.chesseye
// @version      2.7.14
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
    { from: "#3b82f6", to: "#1d4ed8", glow: "#60a5fa", text: "#60a5fa" },
    { from: "#fb923c", to: "#f97316", glow: "#fb923c", text: "#fdba74" },
    { from: "#f59e0b", to: "#e68a2e", glow: "#f59e0b", text: "#fbbf24" },
    { from: "#ef4444", to: "#ca3431", glow: "#f43f5e", text: "#fca5a5" },
  ];
  const PALETTE_LEGIT = {
    picked: { from: "#38bdf8", to: "#2563eb", glow: "#60a5fa", text: "#60a5fa" },
    ref: { from: "#fb923c", to: "#f97316", glow: "#fb923c", text: "#fdba74" },
    alt: { from: "#eab308", to: "#ca8a04", glow: "#facc15", text: "#fde047" },
    warn: { from: "#ef4444", to: "#ca3431", glow: "#f43f5e", text: "#fca5a5" },
  };
  const PALETTE_LOSE = {
    mild: { from: "#eab308", to: "#ca8a04", glow: "#facc15", text: "#fde047" },
    throw: { from: "#fbbf24", to: "#ea580c", glow: "#f59e0b", text: "#fbbf24" },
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
  const AUTOPLAY_DELAYS = [0, 100, 250, 500, 1000];
  const AUTOPLAY_LABELS = { 0: "0", 100: "0.1", 250: "0.25", 500: "0.5", 1000: "1" };
  const AUTOPLAY_JITTER_MS = 50;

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
          autoPlay: EYE.autoPlay,
          autoPlayMs: EYE.autoPlayMs,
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
    autoPlay: typeof savedCfg.autoPlay === "boolean" ? savedCfg.autoPlay : false,
    autoPlayMs: AUTOPLAY_DELAYS.includes(savedCfg.autoPlayMs) ? savedCfg.autoPlayMs : 250,
    peeking: false,
    thinkMs: 0,
    fenSince: 0,
    legitAcc: null,
    lastSpoken: "",
    lastAutoMove: "",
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
  let autoPlayTimer = 0;
  let autoPlayStepTimers = [];
  let lastAutoPlayedFen = "";
  let pendingAutoPlay = null;
  let clearNextSearch = true;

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

  const SYNTHETIC_PTR_ID = 9001;
  let syntheticCaptureId = null;
  let capturePatched = false;

  function fenKey(fen) {
    if (!fen || typeof fen !== "string") return "";
    const parts = fen.trim().split(/\s+/);
    return parts.length >= 2 ? parts[0] + " " + parts[1] : parts[0] || "";
  }

  function ensurePointerCaptureGuard() {
    if (capturePatched) return;
    capturePatched = true;
    try {
      const El = typeof Element !== "undefined" ? Element : typeof window !== "undefined" ? window.Element : undefined;
      if (!El || !El.prototype) return;
      const proto = El.prototype;
      const origSet = proto.setPointerCapture;
      const origRel = proto.releasePointerCapture;
      const origHas = proto.hasPointerCapture;
      if (typeof origSet === "function") {
        proto.setPointerCapture = function (id) {
          if (syntheticCaptureId !== null && id === syntheticCaptureId) {
            this.__eyeCapturedId = id;
            return;
          }
          return origSet.apply(this, arguments);
        };
      }
      if (typeof origRel === "function") {
        proto.releasePointerCapture = function (id) {
          if (syntheticCaptureId !== null && id === syntheticCaptureId) {
            if (this.__eyeCapturedId === id) this.__eyeCapturedId = null;
            return;
          }
          return origRel.apply(this, arguments);
        };
      }
      if (typeof origHas === "function") {
        proto.hasPointerCapture = function (id) {
          if (syntheticCaptureId !== null && id === syntheticCaptureId) {
            return this.__eyeCapturedId === id;
          }
          return origHas.apply(this, arguments);
        };
      }
    } catch (_) {
      /* ignore */
    }
  }

  function clearAutoPlayTimer() {
    syntheticCaptureId = null;
    pendingAutoPlay = null;
    if (autoPlayTimer) {
      clearTimeout(autoPlayTimer);
      autoPlayTimer = 0;
    }
    if (autoPlayStepTimers.length) {
      for (const id of autoPlayStepTimers) clearTimeout(id);
      autoPlayStepTimers = [];
    }
  }

  function isEyeEl(node) {
    let cur = node;
    let depth = 0;
    while (cur && depth++ < 6) {
      if (cur.id && String(cur.id).startsWith("__eye_")) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function pickBoardTarget(x, y, board) {
    try {
      if (typeof document.elementFromPoint === "function") {
        const hit = document.elementFromPoint(x, y);
        if (hit && !isEyeEl(hit)) return hit;
      }
    } catch (_) {
      /* ignore */
    }
    return board;
  }

  function buildEventBase(x, y, button, buttons, detail) {
    const view =
      typeof document !== "undefined" && document.defaultView
        ? document.defaultView
        : typeof window !== "undefined"
        ? window
        : undefined;
    return {
      bubbles: true,
      cancelable: true,
      composed: true,
      view,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button,
      buttons,
      detail: detail || 0,
    };
  }

  function firePointer(el, type, x, y, button, buttons, pressure) {
    if (!el || typeof el.dispatchEvent !== "function") return;
    const base = buildEventBase(x, y, button, buttons, button === 0 ? 1 : 0);
    if (type === "pointerenter") base.bubbles = false;
    try {
      if (typeof PointerEvent === "function") {
        el.dispatchEvent(
          new PointerEvent(
            type,
            Object.assign(
              {
                pointerId: SYNTHETIC_PTR_ID,
                pointerType: "mouse",
                isPrimary: true,
                width: 1,
                height: 1,
                pressure: pressure || 0,
              },
              base
            )
          )
        );
      } else {
        el.dispatchEvent(Object.assign({ type, pointerId: SYNTHETIC_PTR_ID }, base));
      }
    } catch (_) {
      /* ignore */
    }
  }

  function fireMouse(el, type, x, y, button, buttons, detail) {
    if (!el || typeof el.dispatchEvent !== "function") return;
    const base = buildEventBase(x, y, button, buttons, detail);
    try {
      if (typeof MouseEvent === "function") {
        el.dispatchEvent(new MouseEvent(type, base));
      } else {
        el.dispatchEvent(Object.assign({ type }, base));
      }
    } catch (_) {
      /* ignore */
    }
  }

  function clickPromotionChoice(promo, color) {
    if (!promo || typeof document.querySelectorAll !== "function") return false;
    const c = color === "b" ? "b" : "w";
    const token = c + promo;
    const roleMap = { q: "queen", r: "rook", b: "bishop", n: "knight" };
    const role = roleMap[promo] || "queen";
    const selectors = [
      `.promotion-window [data-piece="${token}"]`,
      `.promotion-window .${token}`,
      `#promotion-choice square piece.${role}`,
      `[class*="promot"] [data-piece="${promo}"]`,
      `[class*="promot"] [data-role="${role}"]`,
    ];
    for (const sel of selectors) {
      try {
        const list = document.querySelectorAll(sel);
        if (list && list.length) {
          const btn = list[0];
          if (typeof btn.click === "function") btn.click();
          else fireMouse(btn, "click", 0, 0, 0, 0, 1);
          return true;
        }
      } catch (_) {
        /* ignore */
      }
    }
    return false;
  }

  function executeAutoMove(uci, expectedFen) {
    if (!uci || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) return false;
    const board = EYE.board || findBoard();
    if (!board) return false;

    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    const promo = uci[4] || "";

    // Stage 0: Chess.com direct controller API.
    try {
      const ctrl =
        board.game
          ? board
          : typeof board.querySelector === "function"
          ? board.querySelector("wc-chess-board, chess-board")
          : null;
      const g = ctrl && ctrl.game;
      if (g && typeof g.move === "function") {
        const beforeFen = typeof g.getFEN === "function" ? g.getFEN() : "";
        g.move({
          from,
          to,
          promotion: promo || "q",
          animate: true,
          userGenerated: true,
          userGeneratedDrop: true,
        });
        const afterFen = typeof g.getFEN === "function" ? g.getFEN() : "";
        if (!beforeFen || (afterFen && afterFen !== beforeFen)) {
          EYE.lastAutoMove = uci;
          log("autoplay", uci, "api");
          return true;
        }
      }
    } catch (_) {
      /* fall through to pointer/mouse input */
    }

    const rect = boardRect(board);
    if (!rect || rect.width < 20 || rect.height < 20) return false;

    const pFrom = squareCenter(from, rect, EYE.flipped);
    const pTo = squareCenter(to, rect, EYE.flipped);
    const moverCh = expectedFen && typeof expectedFen === "string" ? expectedFen.split(" ")[1] || EYE.turn : EYE.turn;
    const expectedKey = fenKey(expectedFen);
    const pushTimer = (fn, ms) => {
      const id = setTimeout(fn, ms);
      autoPlayStepTimers.push(id);
    };
    const isStillUnchanged = () => {
      if (!EYE.autoPlay) return false;
      const cur = scanOnce();
      return Boolean(cur && (!expectedKey || fenKey(cur.fen) === expectedKey));
    };

    ensurePointerCaptureGuard();
    syntheticCaptureId = SYNTHETIC_PTR_ID;

    // Stage 1: Pure W3C PointerEvent click-to-move (from -> to), works on canvas/React boards.
    const tFrom = pickBoardTarget(pFrom.x, pFrom.y, board);
    firePointer(tFrom, "pointerover", pFrom.x, pFrom.y, -1, 0, 0);
    firePointer(tFrom, "pointermove", pFrom.x, pFrom.y, -1, 0, 0);
    firePointer(tFrom, "pointerdown", pFrom.x, pFrom.y, 0, 1, 0.5);
    firePointer(tFrom, "pointerup", pFrom.x, pFrom.y, 0, 0, 0);
    fireMouse(tFrom, "click", pFrom.x, pFrom.y, 0, 0, 1);

    pushTimer(() => {
      if (!EYE.autoPlay) {
        syntheticCaptureId = null;
        return;
      }
      const tTo = pickBoardTarget(pTo.x, pTo.y, board);
      firePointer(tTo, "pointermove", pTo.x, pTo.y, -1, 0, 0);
      firePointer(tTo, "pointerdown", pTo.x, pTo.y, 0, 1, 0.5);
      firePointer(tTo, "pointerup", pTo.x, pTo.y, 0, 0, 0);
      fireMouse(tTo, "click", pTo.x, pTo.y, 0, 0, 1);
      if (promo) {
        pushTimer(() => clickPromotionChoice(promo, moverCh), 70);
      }
    }, 55);

    // Stage 2 (170ms): Pure PointerEvent drag if FEN is still unchanged.
    pushTimer(() => {
      if (!isStillUnchanged()) {
        syntheticCaptureId = null;
        return;
      }
      const dFrom = pickBoardTarget(pFrom.x, pFrom.y, board);
      firePointer(dFrom, "pointermove", pFrom.x, pFrom.y, -1, 0, 0);
      firePointer(dFrom, "pointerdown", pFrom.x, pFrom.y, 0, 1, 0.5);

      pushTimer(() => {
        if (!EYE.autoPlay) {
          syntheticCaptureId = null;
          return;
        }
        for (const frac of [0.25, 0.6, 1]) {
          const mx = pFrom.x + (pTo.x - pFrom.x) * frac;
          const my = pFrom.y + (pTo.y - pFrom.y) * frac;
          firePointer(pickBoardTarget(mx, my, board), "pointermove", mx, my, -1, 1, 0.5);
        }
      }, 30);

      pushTimer(() => {
        if (!EYE.autoPlay) {
          syntheticCaptureId = null;
          return;
        }
        firePointer(pickBoardTarget(pTo.x, pTo.y, board), "pointerup", pTo.x, pTo.y, 0, 0, 0);
        if (promo) {
          pushTimer(() => clickPromotionChoice(promo, moverCh), 70);
        }
      }, 65);

      // Stage 3 (+140ms -> 310ms): Pure MouseEvent drag for mouse-only boards (e.g. Lichess cg-board).
      pushTimer(() => {
        if (!isStillUnchanged()) {
          syntheticCaptureId = null;
          return;
        }
        const mFrom = pickBoardTarget(pFrom.x, pFrom.y, board);
        fireMouse(mFrom, "mousemove", pFrom.x, pFrom.y, 0, 0, 0);
        fireMouse(mFrom, "mousedown", pFrom.x, pFrom.y, 0, 1, 1);

        pushTimer(() => {
          if (!EYE.autoPlay) {
            syntheticCaptureId = null;
            return;
          }
          const midX = (pFrom.x + pTo.x) / 2;
          const midY = (pFrom.y + pTo.y) / 2;
          fireMouse(board, "mousemove", midX, midY, 0, 1, 0);
          fireMouse(pickBoardTarget(pTo.x, pTo.y, board), "mousemove", pTo.x, pTo.y, 0, 1, 0);
        }, 30);

        pushTimer(() => {
          if (!EYE.autoPlay) {
            syntheticCaptureId = null;
            return;
          }
          fireMouse(pickBoardTarget(pTo.x, pTo.y, board), "mouseup", pTo.x, pTo.y, 0, 0, 1);
          if (promo) {
            pushTimer(() => clickPromotionChoice(promo, moverCh), 70);
          }
        }, 65);

        // Stage 4 (+140ms -> 450ms): Pure MouseEvent click-to-move final fallback.
        pushTimer(() => {
          if (!isStillUnchanged()) {
            syntheticCaptureId = null;
            return;
          }
          const cFrom = pickBoardTarget(pFrom.x, pFrom.y, board);
          fireMouse(cFrom, "mousedown", pFrom.x, pFrom.y, 0, 1, 1);
          fireMouse(cFrom, "mouseup", pFrom.x, pFrom.y, 0, 0, 1);
          fireMouse(cFrom, "click", pFrom.x, pFrom.y, 0, 0, 1);

          pushTimer(() => {
            if (!EYE.autoPlay) {
              syntheticCaptureId = null;
              return;
            }
            const cTo = pickBoardTarget(pTo.x, pTo.y, board);
            fireMouse(cTo, "mousedown", pTo.x, pTo.y, 0, 1, 1);
            fireMouse(cTo, "mouseup", pTo.x, pTo.y, 0, 0, 1);
            fireMouse(cTo, "click", pTo.x, pTo.y, 0, 0, 1);
            if (promo) {
              pushTimer(() => clickPromotionChoice(promo, moverCh), 70);
            }
            pushTimer(() => {
              syntheticCaptureId = null;
            }, 90);
          }, 50);
        }, 140);
      }, 140);
    }, 170);

    EYE.lastAutoMove = uci;
    log("autoplay", uci, "ptr");
    return true;
  }

  function formatAutoDelay(ms, compact) {
    const label = ms in AUTOPLAY_LABELS ? AUTOPLAY_LABELS[ms] : String(ms / 1000);
    return compact ? label : `${label}с`;
  }

  function computeAutoPlayDelayMs(baseMs, randFn) {
    const base = AUTOPLAY_DELAYS.includes(baseMs) ? baseMs : 250;
    if (base <= 0) return 0;
    const r = typeof randFn === "function" ? randFn() : Math.random();
    const jitter = Math.round((r * 2 - 1) * AUTOPLAY_JITTER_MS);
    return Math.max(0, base + jitter);
  }

  function scheduleAutoPlay(picked, fen) {
    if (!EYE.autoPlay || !picked || !picked.uci || !fen) {
      clearAutoPlayTimer();
      return;
    }
    const key = fenKey(fen);
    const parts = String(fen).trim().split(/\s+/);
    const turn = parts[1] === "b" ? "b" : parts[1] === "w" ? "w" : EYE.turn;
    const playerTurn = EYE.flipped ? "b" : "w";
    if (turn !== playerTurn) {
      clearAutoPlayTimer();
      return;
    }
    if (key && key === lastAutoPlayedFen) return;

    // Pass-2 refinement on the same position upgrades the queued move without resetting the countdown.
    if (autoPlayTimer && pendingAutoPlay && pendingAutoPlay.key === key) {
      pendingAutoPlay.uci = picked.uci;
      pendingAutoPlay.fen = fen;
      return;
    }

    clearAutoPlayTimer();
    pendingAutoPlay = { key, uci: picked.uci, fen };
    const delay = computeAutoPlayDelayMs(EYE.autoPlayMs);
    autoPlayTimer = setTimeout(() => {
      const task = pendingAutoPlay;
      autoPlayTimer = 0;
      pendingAutoPlay = null;
      if (!EYE.autoPlay || !task || fenKey(EYE.fen) !== task.key) return;
      const nowTurn = String(EYE.fen || "").trim().split(/\s+/)[1] || EYE.turn;
      if (nowTurn !== (EYE.flipped ? "b" : "w")) return;
      lastAutoPlayedFen = task.key;
      executeAutoMove(task.uci, task.fen);
    }, delay);
  }

  function setAutoPlayDelay(nextMs) {
    if (!AUTOPLAY_DELAYS.includes(nextMs)) return;
    EYE.autoPlayMs = nextMs;
    saveCfg();
    renderHud();
    toast(`Автоплей: ${formatAutoDelay(nextMs, false)}`);
    log("autoplay_ms", nextMs);
    if (EYE.autoPlay && EYE.moves.length) {
      const picked = EYE.moves.find((m) => m.picked) || EYE.moves[0];
      const curKey = fenKey(EYE.fen);
      if (picked && (autoPlayTimer || (curKey && curKey !== lastAutoPlayedFen))) {
        clearAutoPlayTimer();
        scheduleAutoPlay(picked, EYE.fen);
      }
    }
  }

  function cycleAutoPlayDelay() {
    const idx = AUTOPLAY_DELAYS.indexOf(EYE.autoPlayMs);
    const next = AUTOPLAY_DELAYS[(idx + 1) % AUTOPLAY_DELAYS.length];
    setAutoPlayDelay(next);
  }

  function toggleAutoPlay() {
    EYE.autoPlay = !EYE.autoPlay;
    saveCfg();
    renderHud();
    toast(EYE.autoPlay ? `Автоплей: ${formatAutoDelay(EYE.autoPlayMs, false)}` : "Автоплей: выкл");
    log("autoplay", EYE.autoPlay ? "on" : "off");
    if (!EYE.autoPlay) {
      clearAutoPlayTimer();
      return;
    }
    lastAutoPlayedFen = "";
    if (EYE.moves.length) {
      const picked = EYE.moves.find((m) => m.picked) || EYE.moves[0];
      if (picked) scheduleAutoPlay(picked, EYE.fen);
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

  function isPlayerTurnFen(fen) {
    const f = fen || EYE.fen;
    if (!f) return true;
    const parts = String(f).trim().split(/\s+/);
    const turn = parts[1] === "b" ? "b" : parts[1] === "w" ? "w" : EYE.turn;
    return turn === (EYE.flipped ? "b" : "w");
  }

  function searchPlanFor(mode, fen) {
    const sf19 = EYE.engine === "sf19";
    if (!isPlayerTurnFen(fen)) {
      return [{ mpv: 4, depth: sf19 ? 9 : 7, movetime: 140, emit: true }];
    }
    if (sf19) {
      if (mode === "lose") {
        return [{ mpv: 36, depth: 7, movetime: 480, emit: true }];
      }
      if (mode === "legit") {
        return [
          { mpv: 10, depth: 8, movetime: 200, emit: true },
          { mpv: 4, depth: 13, movetime: 380, emit: true },
        ];
      }
      if (EYE.autoPlay && EYE.autoPlayMs <= 100) {
        return [{ mpv: 4, depth: 10, movetime: 180, emit: true }];
      }
      return [
        { mpv: 5, depth: 9, movetime: 180, emit: true },
        { mpv: 4, depth: 15, movetime: 480, emit: true },
      ];
    }
    if (mode === "lose") {
      return [{ mpv: 36, depth: 7, movetime: 520, emit: true }];
    }
    if (mode === "legit") {
      return [
        { mpv: 8, depth: 7, movetime: 280, emit: true },
        { mpv: 5, depth: 10, movetime: 360, emit: true },
      ];
    }
    if (EYE.autoPlay && EYE.autoPlayMs <= 100) {
      return [{ mpv: 4, depth: 8, movetime: 250, emit: true }];
    }
    return [
      { mpv: 5, depth: 8, movetime: 260, emit: true },
      { mpv: 4, depth: 11, movetime: 420, emit: true },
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
          this.worker.postMessage("setoption name Hash value " + (EYE.engine === "sf19" ? "64" : "16"));
          clearNextSearch = true;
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
      if (job.passIndex === 0 && clearNextSearch) {
        this.worker.postMessage("ucinewgame");
        clearNextSearch = false;
      }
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
      const step = job.passes[job.passIndex];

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
      const hasNext = Boolean(nextStep && legalCount > nextStep.mpv && !topMate);

      const list = Object.values(job.pool);
      if (list.length && (step.emit || !hasNext)) {
        this.lastAnalysis = { fen: job.fen, mode: job.mode, list };
        this.emit(list, job.fen);
      }

      if (hasNext) {
        job.passIndex++;
        this.startPass(job);
      }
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
      scheduleAutoPlay(picked, curFen);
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
        passes: searchPlanFor(EYE.mode, fen),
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

    const isPrimary = move.picked || (!move.role && index === 0);
    const tail = { x: from.x + startUx * cell * 0.12, y: from.y + startUy * cell * 0.12 };
    const tip = { x: to.x - endUx * cell * 0.03, y: to.y - endUy * cell * 0.03 };
    const headLen = Math.min(cell * (isPrimary ? 0.25 : 0.19), length * (isPrimary ? 0.34 : 0.29));
    const half = Math.min(cell * (isPrimary ? 0.145 : 0.105), length * (isPrimary ? 0.22 : 0.18));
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

    const width = Math.max(isPrimary ? 4.8 : 2.4, cell * (isPrimary ? 0.088 : 0.042));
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

  function findKing(board, isWhite) {
    const k = isWhite ? "K" : "k";
    for (let i = 0; i < 64; i++) {
      if (board[i] === k) return i;
    }
    return -1;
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
    const friendlyKingIdx = findKing(parsed.board, moverWhite);
    const wasInCheck = friendlyKingIdx >= 0 && attackersOf(parsed.board, friendlyKingIdx, !moverWhite).length > 0;
    if (wasInCheck) return false;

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

    const enemyKingIdx = findKing(next, !moverWhite);
    const enemyInCheck = enemyKingIdx >= 0 && attackersOf(next, enemyKingIdx, moverWhite).length > 0;

    const isCleanSac = (sq, val) => {
      const rawAtt = attackersOf(next, sq, !moverWhite);
      if (!rawAtt.length) return false;
      const rawDef = attackersOf(next, sq, moverWhite);
      const effDef = rawDef.length === 1 && rawDef[0] === 100 && rawAtt.length >= 2 ? [] : rawDef;
      const enemyAtt = effDef.length > 0 ? rawAtt.filter((v) => v < 100) : rawAtt;
      if (!enemyAtt.length) return false;
      if (effDef.length === 0) return val - capturedVal >= 2;
      return val - capturedVal - enemyAtt[0] >= 2;
    };

    // Active sacrifice: moving a non-pawn, non-king piece into an attacked square
    // for less immediate material than its own value.
    if (moverVal >= 3 && moverType !== "k" && capturedVal < moverVal) {
      if (isCleanSac(toIdx, moverVal)) return true;
    }

    // Passive sacrifice: leaving another non-pawn piece undefended or under lesser attack
    // when opponent is not in check and can actually capture it.
    if (enemyInCheck) return false;
    const prevAtt = attackersOf(parsed.board, fromIdx, !moverWhite);
    const prevDef = attackersOf(parsed.board, fromIdx, moverWhite);
    const moverWasThreatened = prevAtt.length > 0 && (prevDef.length === 0 || prevAtt[0] < moverVal);

    for (let idx = 0; idx < 64; idx++) {
      if (idx === toIdx) continue;
      const ch = next[idx];
      if (!ch) continue;
      const white = ch >= "A" && ch <= "Z";
      if (white !== moverWhite) continue;
      const type = ch.toLowerCase();
      const val = PIECE_VALUE[type] || 0;
      if (val < 3 || type === "k" || val - capturedVal < 2) continue;
      if (moverWasThreatened && moverVal > val) continue;
      if (isCleanSac(idx, val)) return true;
    }

    return false;
  }

  let openingBookMap = null;

  function bookHash(posKey) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < posKey.length; i++) {
      h ^= posKey.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(36);
  }

  function getOpeningBook() {
    if (openingBookMap) return openingBookMap;
    openingBookMap = new Map();
    if (!OPENING_BOOK_RAW) return openingBookMap;
    const parts = OPENING_BOOK_RAW.split("|");
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      const sep = entry.indexOf(":");
      if (sep > 0) openingBookMap.set(entry.slice(0, sep), entry.slice(sep + 1));
    }
    return openingBookMap;
  }

  function isBookMove(move, fen) {
    if (!move || typeof move.uci !== "string" || move.uci.length < 4 || typeof fen !== "string") return false;
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 2) return false;
    const fullMove = Number(parts[5] || 1);
    if (fullMove > 16) return false;
    const line = getOpeningBook().get(bookHash(parts[0] + " " + parts[1]));
    if (!line) return false;
    const u4 = move.uci.slice(0, 4);
    for (let i = 0; i + 4 <= line.length; i += 4) {
      if (line.slice(i, i + 4) === u4) return true;
    }
    return false;
  }

  function classifyMoveBadge(move, index, plans, isCapture, fen) {
    if (!move) return { kind: "good", bg: "#96bc4b" };

    const activeFen = fen || EYE.fen;
    if (EYE.analysisMeta && EYE.analysisMeta.fen === activeFen && EYE.analysisMeta.count === 1) {
      return { kind: "forced", bg: "#96bc4b" };
    }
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

    if (move.kind !== "mate" && epLoss <= 0.055 && isBookMove(move, activeFen)) {
      return { kind: "book", bg: "#a88865" };
    }

    const sac = isPieceSacrifice(move, activeFen);

    const isMateIn1 = move.kind === "mate" && move.mate === 1;
    const notAlreadyWon = secondEp < 0.78 && (move.kind === "mate" || cp <= 700);
    const isMeaningfulSac = epLoss <= 0.015 && hasAlt && (epLead >= 0.05 || (move.kind === "mate" && move.mate > 1));
    if (sac && !isMateIn1 && notAlreadyWon && isMeaningfulSac && cp >= -150) {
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
    mistake: "data:image/png;base64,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",
    blunder: "data:image/png;base64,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",
    book: "data:image/png;base64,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",
    forced: "data:image/png;base64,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",
  };
  // Offline ECO opening book (A00-E99, up to 16 plies) hashed via FNV-1a base36.
  const OPENING_BOOK_RAW = "16v30nl:g1h3e2e3a2a3f2f3h2h3g2g4g2g3h2h4d2d3b2b4b1a3b1c3a2a4b2b3f2f4g1f3e2e4c2c4d2d4|1au6rdo:d7d5|1e9zbdl:g2g3|1ghate8:e7e5|pcaj4l:f2f4|1b925eq:c8h3|1km8mhq:f1h3|gacv04:e5f4|xywmn6:e1g1|ez7xdb:f4g3|1lu3yy3:h2g3|szfe8o:e7e5|suu1fz:c2c4f1c4b1c3|b2i0tq:d7d6g8f6|f03gaz:b1c3|mny4xa:b8c6|1kl15n1:b2b3|14wpt20:g8f6|1uvvkfw:a7a5e7e5|16nqbwd:b2b4|s47dqi:e7e5d7d5f7f5|1rm3t49:g2g4e1f2e2e4|1ss4m6u:d8h4|1p15mu3:e2e4|91e284:g7g6|zqb26r:d2d4|1251qlm:d5e4|1sn23qm:c2c3|j7fgeb:e2e4|1beazkc:f5e4|19lys98:b1c3|cdbrg0:h7h5d7d5e7e5|1srh03p:g2g4|epahnh:a2a3|1p6utgg:e7e5|1p8uqp7:b2b3g2g3b1c3|atl0zc:d7d5|kib5pj:c2c3|v19spk:g8f6|15eh5wv:d2d3|1ex8akg:b8c6|ct5a9r:e2e3|1fw3zlo:f8d6|1qwrbzp:f2f3|1nmfc6m:e8g8|1piha3x:g2g3|wf5cp6:d7d5|1kywych:f1g2g1f3|1lgbaum:g8f6|9mrchx:d2d3|zi5i3k:b8c6|hoxk9r:b1d2|927qcm:f8d6|xl3ulf:e2e3|oiex6a:e8g8|15l6agp:h2h3|bndohj:a2a3|6mv49g:f7f5g7g5d7d5e7e5|1wr8ze3:f2f4|9thrnx:f1g2h2h3e2e4|939i8y:c7c6h7h5c8g4e7e5|16mb1xf:g4h5|695gzu:c2c4|1gnkhyn:d5d4|osr1l4:g2b7|lczor0:b8d7|1j2sk03:b7a8|v8vd8n:d8a8|m29z2n:d2d4c2c4|f4ld1w:e5d4|1tok3bw:c2c3|54qj5p:c2c4g4g5|72h57s:d5c4|11k6yhu:b2b3|bfzbtw:e7e5|158zqzl:f1g2|1w8lis8:c7c6|c2zlab:d2d4|uayn7e:e5e4|f1tkz1:c2c4|g9srr0:f8d6|1n83atb:b1c3|5pdaoo:g8e7|b6nvg3:h2h3f1g2|944q6i:b8c6|1iiecps:d7d5|ovx34c:d5e4|8ge48e:b1c3|1b5l5az:h7h5e7e5|6zqd5c:d2d3|ut3yvk:b8c6e7e5d7d5f7f5g8f6g7g5c7c5g7g6h7h5|kn4ef7:b1c3|1qaora2:d7d5|k91o2b:d2d4|2a1q7w:e7e5|1kp4pqj:d4e5|19rmtz9:d5d4|1fohisg:c3e4|y876xl:f7f5|1bpgv0n:a2a3g1h3g1f3|1p6aidg:e5e4|1349svl:f3h4|17vm4w4:f8e7|8oqf2r:d2d3|1i6e81:f1g2g1f3|fer3v2:e7e5e7e6c7c5c7c6|1loiy1v:b2b4c2c4|1el9frd:e2e4|6h7lp0:f5e4|1459zrq:d1h5|xks1uz:g7g6|1j95e5i:d7d5|160qnby:e5e4|lltd21:f3g1f3h4|1rm6p90:g8f6|1qidpr9:b2b4|1frxsyh:g1f3|dkhtcw:h5h4|xqjrze:d5c4|1fmm94m:b2b3|qcxefy:d7d5a7a5c7c5e7e5g7g5f7f5|kist6b:h1h3d2d4|deiasd:b2b4|78m422:c7c5|b3n6uz:g1f3e2e4|13g62us:c5d4|1y0f4pq:c2c3|197susl:d2d4|1asf5gg:e5d4|1flrjdc:c2c3|nex8dn:e2e4|7n1ey6:f5e4|14tp2r6:d2d3|n2luxu:g7g6e7e5c7c5|16bg7pp:g2g4|1igsrft:b1c3|16d578a:b8c6|13trx99:g2g3|1j5ycfi:d7d5c7c5e7e5f7f5b8c6g8h6g8f6c7c6e7e6b7b5|1n0r4d3:c1b2g1f3|11ghky8:g8f6c8f5d8d6c7c6|1ea56vp:g1f3|1x4wu4l:c1b2a2a3|mb0kqu:f7f6d7d6c7c5|1fpk6qr:b4b5e2e4|hvpaxn:c1b2|d4hw8c:g7g6|77flin:e2e4c2c4|1ey132a:f8g7|1o3g45v:e2e3|12w8rsu:d7d6|1demz6n:g1f3|1nxzube:e8g8|h6uhm7:d2d4|1w6jw0z:a2a4|1salg41:c1b2|vlkte2:a7a5|1iy1m6n:b4b5|p3qs5l:c1b2|j7s476:g8f6|i6re1n:b4b5|912mxc:b7b6a7a6d7d5|15is2ej:a2a4|k9ph42:a6b5|pwrwi4:a4b5|1upueek:a8a1|5jwgyk:b2a1|kuaddx:e2e3|54fppc:c6b5|1jhuuwe:e2e4|1ude6ds:e7e5g7g6|hlhu8n:d2d3a3c4|12xuvbe:f8a3|1hg6fts:b2a3|rom3us:d7d5|e0ecnb:e2e3|uc3ga4:c7c5|1p9yo5b:a1b1|1jjdi1n:g2g4|1j2rqcg:b8c6|14m8rmr:e2e4|1lc5nfe:f7f5|142k0xt:b1d2|1wypiwc:e7e5d7d5c7c5d7d6f7f5b7b5g7g6g8f6|19fzcdn:g1f3b2b3e2e3f2f4d2d4|1vuolqq:f8c5b8c6|gnbvyl:f2f4e2e4e2e3d2d3|172z4gu:e7e5d5d4g7g5|1y9emro:d5e4|1n59gwy:f2f3d2d3f1c4c3e4|ski4yb:b2b4d2d4g1f3a1b1|4wd4e2:d7d5|p2d3sh:e2e4|ax5knu:d5e4|gesnhg:d2d3|1dnuge9:f2f4|l8lerm:e7e5|1f6sgmd:f4e5|210bqr:b8c6|17iu246:d7d5g8f6b8c6|bcwoxx:d1h5d2d4f2f4|15d9xwo:c8e6g8f6|1euxn01:c3e4|1xfkyu8:f7f5c7c5e7e5|bclwel:e4f2|1btvifs:g8f6|8ycgqd:g1f3|rt9eai:c7c5|zq26jd:b2b4|1djx8np:e2e4|1u5j1bw:f5e4|ggj4d6:d2d3|q6d6f:h2h4|n2zqx1:d2d4|7a28vc:c5d4|18a23em:d1d4|1m5te6g:b8c6|2fvd2j:d4h4|uc5eoo:e5f4|4e5mta:e2e4|sefjwb:g1f3|1btu8cw:e5d4|fd8ps6:d1d4|ahowcw:b8c6|103z7mr:d4a4|rzpc3e:b8c6|1rq5zul:d2d4|170p0em:c5d4|1citbzc:f3d4|2kic7g:e7e5|147h2pm:f8b4|qjqeld:g2g4|xdcv14:g8f6|1bcslyx:g2g3|787fxm:b7b5|1o0ayyr:c4b3|b9urab:f2f4|1xjiwmo:e5f4|1a1z9zk:g1f3|159r30x:f2f4|r6i1ma:e5f4|5ljjxi:g1f3|b0ebpa:e5f4|16xocos:g1f3|15t1zri:b7b6e7e5a7a5b7b5|1cc96pz:d2d4|1a2q4ua:d7d5|1i9sy3:b1c3|tuxl9a:b8d7|186ipth:h2h4a1a3a4a5|1j3eoee:d7d5|1qh86pj:e2e3|qy91xe:f7f5|338lp3:a5a6|p2dluz:a4b5|1tlh1jz:c8b7|sv86vu:d7d5f7f5c7c5g8f6e7e5b7b5b7b6|17byr0r:c1a3|1c132ih:c1b2|1edycuq:b8c6|ns9j9p:e2e3c2c4f2f4|7985bs:g8f6|194668j:c1b2|10ii010:e7e6|14ib8l3:e2e4|8zp7gf:c1b2|pm1w0o:g7g6|wg9geb:g2g4|1i78un2:g8f6f7f5e7e5g7g5h7h6g8h6b7b5d7d5|vvxsaz:g1f3c2c4|e61zkc:g7g6|ear9k7:b2b4|1q435qn:d2d4e2e4|ze1l9c:d7d5|1uwwlw5:b1c3f4e5d2d4|1o0mswv:d7d6f7f6g8e7b8c6|et6zni:e5d6|os4cuk:g8f6f8d6|cckggo:g1f3|383263:g7g5g8h6|u39blw:d2d4|381xqx:g1f3|1pb3tau:g7g5|1qkdmuy:e5d4|4goi6w:g1f3|1boguz7:c7c5|g2pd6c:c2c3|1tbwsn0:f5e4|s3e2xi:b1c3|enib2x:g8f6|1jzfhro:g2g4|1ew8d47:g2g4g1f3c2c4b2b3e2e4|2d7yh4:g8f6|stfzi1:e2e3|13ipbuo:c7c5|b26vis:g8f6|1wh80vp:c1b2|1w569km:d5d4|13s9c49:g1f3|1f7xbsm:c7c5|q1hler:e2e3|7e2qyc:d5e4|4frm3y:b1c3|d7fikh:g8f6|10yvdgs:d1e2g1e2|1dzyanq:c7c5g7g6g8h6b8a6f7f6h7h6b8c6f7f5g7g5d7d6b7b5e7e6b7b6e7e5c7c6a7a6a7a5g8f6d7d5|bauhn9:e2e3c2c4d2d4|17inrly:g7g6|1ldjthd:d2d4|16zuhnc:f8g7|y7o107:d4c5f1d3|1gq4mox:d8a5|1t802bs:g7g6g8f6b8c6|1fktkj:d2d4|yju7zc:f8g7|db05jb:e2e4|1ubyqe8:d8b6d8a5d7d6|cpkmyx:d2d4|136owk6:f8g7|1whw1at:e2e4e2e3g2g3b1c3c1f4|1nkyzeo:d7d6b7b6c7c5|cmuri5:c2c4c2c3|4uovq:c7c5c8g4|o7z3ez:d4c5f1e2|xhrt3:d8a5|futefl:d2d4|1dt7h1q:g7g6|1lh2k1p:e2e4|1p1pkk8:c7c5g8h6|oh5klf:e2e4|1hgijl6:g8h6|1em0sb5:d2d4|1g4k5q:h6f7|16ij5zz:e2e4d2d3|tr1a78:g8f6|koq2lp:e2e4|gaos4x:c2c4|1nwepr8:a7a6d7d5g8f6c7c5|llicn1:b1c3|1f1b9l2:c7c5|1kzft73:g2g3|c9x1ls:b7b5|anr8vm:c5d4|tp66o8:e2e3b2b4|1m9not:f3e5|arl47r:b8c6|1f845fo:e5c6|1bljgb8:d7c6|7iexp7:d2d4e2e4|pobrwk:e7e5g7g6c8g4|1ebpd2q:c8g4|3dfp4r:g2g3b2b4b1c3e2e4a2a4b2b3e2e3c2c4|jy8rek:d7d5g7g6b7b5|1fjtmxj:b2b4f1g2b2b3|1r95pfw:f8g7|j8uxtx:e1g1|12eimk6:e8g8|1mtl413:d2d3|k4f6s6:d7d5|1fypl5o:g7g6|qndabb:c1b2|16wxqw0:b8c6|19a5nr2:f8g7|x0c1f7:c1b2|tt510:e8g8|1j7qnqp:f1g2|1k8ljaq:d7d6|2ao7cn:e1g1|dbp3l8:g7g6|khn60v:b2b4|15s4y3b:b2b3h1g1d2d3e2e3b1c3a2a4g2g3c2c4d2d4|zybmxg:c7c5g8f6|1xsqa75:e2e4c2c4|1fmgod:c1b2|py5sz2:c7c5g7g6|a5qcrh:e2e4|19vwrc4:c7c5g8f6|1oeur4x:c2c4|s6cq7e:d5c4|zynd54:b2b3|naudno:d5c4|1yty63a:b1c3|1hn5tb0:d7d5e7e6d7d6f7f6g7g5h7h6f7f5h7h5g8h6b8a6b8c6b7b6a7a6a7a5g8f6g7g6c7c6c7c5e7e5|1r8vvcl:g1f3b2b3e4d5b2b4b1c3|1tixw0u:d5e4|1up3eks:f3g5|glpz8r:g8f6|bgtahe:b1c3|om9tkb:c8f5|2rtpag:d1e2|1fiolh3:d8d4|pnov2w:g7g5g7g6c8g4c7c6e7e5c7c5g8f6|nyecvh:f1g2|niqtyq:c7c6e7e6|81fzgt:e1g1|4qzasu:c8f5c8g4|1n7cuth:d2d3|p7b5a0:h7h6e7e6|1sa1c2r:c2c4|7ccix2:d5c4e7e6|105tov5:b1d2f3h4|425nld:e1g1|1nturzm:f8e7|19lfiht:f1g2|7mmpk6:b8d7|7zpyvn:f1g2|yww3vs:c8g4g8f6|1ch6ucr:e1g1|19rm82c:b8d7|w4ene1:d2d4|jx4zkc:g8f6|ml6yzr:c2c4|oektt8:e7e6|tj9zop:c4d5|1wgz7g5:e6d5|bbpgwx:b1c3|nntkiu:f8d6|16rzgdr:f1g2|1g1r9xw:f8g7|foaw6b:e1g1|5lt75o:e7e5|dlos8r:d2d3|19u900q:g8e7|ygjeis:e7e6g8f6g7g6f7f5b8c6d7d5b7b5g7g5c7c6e7e5c7c5|1h1llmf:g1f3b1c3d2d4|19fxi7x:g2g3b2b3|1l9wk78:g8f6b7b6c7c5c7c6|1uikgb1:f1g2|1p45lle:b7b6f8d6d5c4c7c6c7c5f8e7|x2y111:e1g1|1t1jsz5:f1g2|mjirbq:b8c6g8f6|mhpy6n:d2d3d2d4b2b4f1b5d1e2b2b3g1f3f2f4c2c4b1c3g2g3e4e5|1007e8i:d7d5f7f5|xmjahn:b1d2|1b9ov0w:g8f6|rg47jl:g1f3|9mxlk2:c7c5b8c6|fey1sf:g2g3|1r2lfus:b8c6|572p3b:f1g2|1l0fq7w:f8e7|c2ck4l:e1g1|1vzma52:e8g8|1joua51:f1e1|1dvmrzd:e1g1|vflrqy:e7e6|z5pkbr:d2d3|1i9myg7:d2d4|17va5b6:g8f6e7e6|1qzmmaj:e1g1|112yd5f:e1g1|171dkva:d5d4d5c4b7b5c7c6e7e6|h7r2lj:b2b4h1g1e2e3|1f2nwio:c7c5g7g5|bwxs8u:c7c5|1k8342t:b2b4|1lqfy84:e2e3|w0a4kv:c8e6|1ervscx:e2e4g2g3g1f3b1c3b2b4d2d4|2c5vdb:e2e4b1c3|sxx2d2:e7e5|1wc4dl1:e2e4g1f3b1c3g2g4|n4ar4u:d7d6|t0zq8r:e2e4|oi2ck:g8f6|1oucdjx:e2e4|1ghjygt:c4d5|13q59gv:e7e6d8d5g8f6|uyxvsd:b1c3|vdvvks:d5a5|1mh5js2:f8g7|j0e79l:g2g3|hvwhig:g8f6|dcwfo7:f1g2|1jo19q4:e8g8|1ho8red:e2e4|1br5b3g:d7d6|1u19qxl:g1e2|1iim09w:e7e5|1n4rhsd:e1g1|vgpib2:c7c6|166oouz:d2d3|1g2mwdu:a7a6|utfm2j:d2d4|bfyd0u:f8g7e7e5|uuhvro:f5e4|14xh5xe:g2g4|18sigjj:g1f3|x11db0:d7d5|mmnrg1:e2e3g2g3b2b3|w7a2f8:g8f6|19dwt49:d1c2b1c3|100ygkq:b8d7e7e6|1mfeidh:d1c2b2b3|1vucc34:e7e5|1qre6vv:b2b3|5erqae:f8d6|1e2f9tk:g8f6|1hrcvsp:b2b3f1g2|yg2mvq:g7g6c8f5c8g4d5c4|12hpm0e:d5c4c8f5e7e6|14749tx:e1g1|t8lfhy:e7e6|zvsh9z:d2d3|1cb8v3s:c7c6g7g6|tqtww5:g1f3|1vh0x6u:d7d5|1yv72jn:c2c4|1tu8bs2:c7c6|1ypr2o6:c8g4c8f5|1klg7ox:c1b2|nl2bve:c7c6e7e6g7g6d7d6b7b6d7d5c7c5|1b2s0en:b2b3|plgkqw:d7d5|1jgx0cj:c1b2|dg2uis:c8g4c8f5|3tpt3:e2e3d2d3|wz1qb1:f1g2c1b2|1e2xmr6:e7e6|16y6b5b:c1b2|1wzsdpf:e2e3d2d3|g5zmzl:f1g2c1b2|oih4iu:e7e6|15w7f4b:c1b2|4lu2re:g8f6|9mvgof:c1b2|1g73mts:f8e7c7c5|1okvivf:e2e3|1eldc3c:e8g8|on47yl:d2d4|17vclaz:f1g2|mx5dcw:c8b7|1uja5b3:e1g1|1b3gud5:g2g3b2b3b1c3|ulb380:d7d5a7a6b7b6|15xu963:b2b3|3sjmtw:b8c6|20prnb:e1g1|1w05og0:f8e7|cg6oqm:d7d5|1ypjwfp:e2e3|pwnkbv:f1g2|1vm872o:b7b5|143nk31:e1g1b2b3d2d4|2pkcni:c7c5e8g8|1hi0af5:c4d5|1ysmc9t:f6d5|90mkjj:b1c3|lxvrt6:b8c6|1vivhtn:b2b3|tprgtp:c2c4|f4hg90:c7c5c7c6|qk8v8b:e2e3|1mruazo:d5d4b8c6|1d4jeju:b7b6c7c5|o3rtzr:b2b3|13dbaig:f8e7|t465dt:c1b2|rv9bm7:c1b2|r1gfhs:g7g6d7d5e7e6c7c5|p4ntyr:g1f3|1u27ib2:f8g7|1ds6tpv:e2e4|idqied:g2g3b2b4|1fpvfj0:d7d5b7b6c7c6f8g7|1w01alt:f1g2|c28v9y:c8b7|1f8it4x:f1g2|1hg4r9i:c8b7|te8tjz:c4d5|6wguj9:f6d5|14254wl:c4d5|tguvtn:f6d5|1kdi205:g1f3g2g3|1eb9zso:g7g6c7c5|je8lrr:g2g3|w2c0o:f8g7|1fjxxj1:f1g2|1nxm6g2:e7e5|urbkn8:g7g6|16tvgyz:f1g2|14nooe0:d5b6d5c3|14dqwtd:e2e3g2g3|2laq08:e7e6|1frpk4n:g1f3e2e4|12ra4sy:f8b4b7b6c7c5|16ucn22:g8f6|1y052ub:e2e4|ioio86:c8b7|h89mzp:f1d3|ws10cn:g2g4|1im8g22:b8c6d7d5c7c5|dkwg2j:e4e5|1mw3hgb:e4e5|jghnhc:f6g8|nh7a3n:g2g3e2e3g1f3b1c3|11rgxhi:h7h5g8f6|3ejuwj:f2f4|gbvuj4:e5f4|1cog8so:g1f3|oyvhs:e5e4|2h7wna:d7d6f8b4b8c6g8f6|vdvnf:g1f3g2g3|1arabwm:c7c6|1t8a5x2:c8g4|1imzvmp:g2g3g1f3|g3w2qo:d7d6g7g6|1rcg9ad:f1g2|1i8slay:c8e6|7q792b:g2g3g1f3f2f4|huk5fi:e5e4b8c6|wubay1:f3g5|1nutgdo:c7c6b7b5f6g4|g2hvy:d7d5f8b4c7c6f8c5g7g6b8c6|1f8pbon:f1g2|chq758:c7c6|mks4gb:a1b1f1g2|1hu5iaq:g8h6|nizas5:f1g2|1hbtq5y:f8g7|1ak0oyg:f8g7|m80g7b:e2e3d2d3a1b1|uuui72:d7d6|1t4088n:g1e2|7lruiq:g8h6c8e6|1563unf:f1g2|1x6merc:b8c6d7d5|1k6fgdd:b1c3|wrde3c:f8b4d7d6|xivi4x:c3d5e2e4|y9ccjc:d7d6|pplk5v:g1e2|1hl5acu:c8g4|14nfpq9:e2e4f1g2|rs5ubk:e8g8|158vjkx:g1e2|mb0p0c:b8c6|znu6nx:f1g2|dyvs5a:d7d6|r38zn3:e2e4|31rhlj:e2e4d2d4d2d3a2a3e2e3g2g3|lzqsme:e5d4e5e4|1ughhvk:f3d4|8gjsae:f8b4|15fytq5:c1g5|1oy1nuy:h7h6|cglom9:g5h4|8ee0gs:b4c3|wudrt4:b2c3|1em7s5c:c6e5|10hribq:f8b4|sk5ter:d1c2|1rf4nvw:b4c3e8g8|2t0zar:c3d5|qyqw20:f8e8|1gfqzcd:c2f5|13iumbc:f8b4f8c5d7d5|1yoae51:f1g2|1srr3nu:b4c3|1kn6nmk:d2c3|1nsxpa:d7d6|1965we1:e1g1|inq9nu:e8g8|ayoayx:c4d5|ifxjor:f6d5|1aus3p7:g1f3|14ty1pw:b8c6|rdl47l:d2d3|q2wea6:f8e7|12m42vd:e1g1|1qeabkq:e8g8|1l1mx66:e8g8|1wtmgij:g1f3|85yx1k:f8e8|m78yl9:e1g1|7pyu5a:e5e4|9bv12r:f3d4|14s1fny:b8c6|dqa9mf:d2d3|1j0l77w:d7d6|n4m2rj:f1g2|1jbbw6c:e8g8a7a6h7h6|1xeenaj:e1g1|bg73d7:f1g2|19ns5nj:d2d3|1tmw37a:f8e7|164nkpt:g1f3|15oicis:e8g8|fvni9b:c4d5|f864mz:f6d5|hkwuh3:f1g2|qbzxks:f8c5d5b6|mi48tn:g1f3b2b4b1c3e2e4g2g3|uj4jz:g2g3d2d4|mupau8:b7b6|i0qpej:f1g2|a8m24g:c8b7|1eoszgh:e1g1|9og5k2:f8e7|3fblzx:b2b4b1c3|1ptw8cr:b1c3|14bi6es:g8f6|1b6kbn5:d2d4|10xebi4:c5d4|cbm4m4:d1d4|1pac9he:d7d6|1sdfh1s:c7c5g7g5b7b5b8c6b7b6c7c6e7e5d7d6e7e6g7g6|9on2xv:g1f3d4d5d4c5e2e3|1hiptfa:g8f6b8a6e7e6g7g5g7g6b7b6e7e5b8c6b7b5c7c6d7d6c7c5f7f5d7d5|19l4tqb:c2c4g1f3b1c3b2b3f2f4c1f4f2f3g2g4b1d2e2e4d4d5g2g3c1g5|os7b3y:c5d4|1nsadt4:f3d4|p1dcrg:e7e5|45kztz:d4b5|1f1r1q2:d7d5|17cyo9u:c7c5b7b6e6e5f8b4g8f6|7nxy95:g1f3d4d5|az5740:c5d4|12pn5b2:f3d4|w6i84e:g8f6|fghtq:b8c6c5d4d7d5|zpf9z9:g2g3|m2bul2:c5d4|1e7lgci:f3d4|njhoc6:d8b6|ucyol4:f3d4|1ch4i3y:b8c6|11qlduu:b8c6d7d5e7e5|ibo7zz:g2g3e2e3|1fsv12o:d7d5e7e6g7g6|tet06z:d2d4|r2esk2:c5d4e7e6|1w6a7pn:g2g3g1f3|1hgz43a:d7d5|1pzrvor:c4d5|1wi70kt:f6d5|dcvh9d:f1g2|pzvs0e:d5c7|12k50hj:c4d5|nkfo9d:f6d5|lzm9oi:b8c6|102vr4n:f1g2|ufcdgs:d5c7|bodcpq:g8f6b8c6|1twnafm:b8c6d7d6|gtqaid:b1c3|1vz8y8w:g7g6|p78eej:g2g3|dhqcam:f8g7|3s9rrx:f1g2|uovxu1:g2g3|4doo6g:g7g6|aaorar:f1g2|16r41y8:f8g7|1d6tovz:e2e3g1f3|dmud7a:e7e5|lw85lq:g7g6|oq9ekp:f1g2|jovuc6:f8g7|1uopth:b1c3|1xzlgvg:b8c6|zm4x3o:e7e5g8f6|1sorfhv:e1g1|1jb3yi4:d7d6g8e7|s3e5zt:a2a3d2d3|gzmewm:d7d6|x3z8cz:g2g3b1c3|15d44l6:g7g6|m2ip0d:f1g2|1awstc2:f8g7|17hi355:e1g1|174jptm:d7d6e7e6|ij9dqv:b1c3|1s9ji3d:b1c3|7ryz9d:e1g1|c5haxu:e8g8|12pmhs9:b2b3d2d3d2d4|1ne5hqp:f1g2|kodwqe:e8g8|okcg2z:e1g1|1qh2txw:c7c5|i4dlf5:b1c3|1eb6z90:b8c6|iw6lix:f1g2|17dk04u:f8g7|x8t1pt:c2c4e2e4|19mgpfq:e6d5|1062vl0:c4d5|6qi52g:d7d6|js647h:b1c3|swx8k2:g7g6|1nfa8ox:e2e4|n4of28:f8g7|1q565nb:g1f3|u28lea:g8e7|162c6fd:g1f3c2c4h2h4e2e4b1c3|19698jc:c7c5|79b9na:d8a5c5d4|pcbrcc:f3d4|ud0lhi:d8a5|99cim3:c2c4|1xk2vl4:c8b7|sdxz5z:b1c3|8o3ukw:e7e5|m6bu67:b1c3e2e4|n9pn2w:c8b7d7d5|1q1hdav:e2e4|o6lyc:f7f5|2ugvb:e4f5d4d5|1ufbrb:g8f6|1vxd8da:c8b7|1l3kfml:f1d3f2f3|7cwgm0:b8c6|czyvoo:f7f5|oqqf0j:e4f5|15nmej1:g8h6|1c0taul:d4d5g1f3e2e3d4e5|txkw9y:f8c5|jb73ub:e2e4|1ol9yk4:d8h4|i43by2:e5e4|1biky77:f3g1f3e5|v9hr1z:b8c6d7d6d8h4f7f6|oqoch0:g1f3|kxr7qf:f8c5d8e7f7f6g8e7|yxqul4:d1d5|1w4w29z:b1c3|14qc2ix:c2c4d4d5|1wvr6t6:e7e5|1f4d7m1:d4d5d4e5|1budx0m:c6d4c6e7|1te5zx1:c6e5|eoz1xx:b1c3|2zql9m:e5c4|1vws456:f8g7|24d4gx:b1c3e2e4|1btgp86:c7c5d7d6|11wbx4l:d4d5e2e3|8x6pc2:g7c3d7d6d8a5|sd045y:b2c3|1nbxx0c:f7f5d8a5|1jhbavo:g8f6|jqioxd:h4h5|1njfuji:c6b8|18ggu7r:e2e4|16r482s:c8b7|1r4f4nf:f1b5|gr9qbh:e2e4|1ienx2k:g7c3d8a5|1kw5cha:b2c3|17irxhe:d8a5|ja625g:c7c5e7e5d7d6d7d5|2fjnfv:d4d5g1f3b1c3|15ukq2a:d8a5d7d6|1tiq3cg:c7c5|wrdqy7:f1g2|1v07cpg:d8a5|dw0515:c2c4g1f3|pkmzwq:d7d6|pzefza:g8f6|1paprr5:c2c4|1xomka4:b7b5|bx2prd:e2e4|7mwu0m:g8f6|kmscv3:e4e5|1fi91ne:f6g8|tgupib:c2c4g1f3|1bxvzjk:e7e5|twe7df:d4e5|ze83q3:b8c6c8e6|1a9jmqz:c2c4|trcmve:f8g7|g3h9yx:e2e4|1bowzb1:c2c4|18e6qli:b8d7|4ztb1x:d1b3|q4ztpy:a8b8|a6bs5r:e2e4|1y6l6v9:c1e3b1c3|hd9lpq:g8f6|ii65y9:f2f3|1gqzqv0:b8c6f7f5c7c5|1ubaj0p:b1c3|1mxfyya:d7d6|1ddwekh:g1e2c1e3d4c5|ew1wei:d8a5|1lrn0yd:d4c5d4d5b2b4g1f3c2c4|19ecbzj:b8a6b7b6|1lvmvly:g8f6f7f5d7d6b8a6e7e5|15jnykf:g1f3b1c3|18l39z1:e2e4|fsowsu:c7c5d7d5b7b5f7f5g8f6a7a6d7d6|i4mk19:d4d5|1jeq7ac:c7c5f6e4c7c6a7a6e7e6b7b5d7d6b7b6g7g6d7d5|1e71p07:d4d5|fn4hls:c5c4b7b5|1xhu2ij:b1c3|1opkude:g7g6|1782d06:d8a5|lp5zuf:e7e5|134o72:c5d4|20ii9c:e2e3|rpxn8b:e2e4|1nzebng:d7d6|1doh2be:d7d5e7e5c7c5|5i04fz:d1d3e2e4c1f4c1g5|z8j9io:d7d5|mge54d:g2g4e2e4b1c3|1k77402:f6g4e7e5|1gj4sb8:f2f3e2e4|1h03ef:g4f6|16p5prs:e2e4|1fnoz2l:d7d6|1m66vdk:f1e2|dds6w9:g4f6|7iznlo:b1c3|1mh7cw2:e7e5|1sdzva8:f6e4|4e4wm2:f1d3|hh6n3h:e4f6|gwdya4:c1g5|wcftc8:f6e4e7e6c7c5|188d783:g5f4g5h4h2h4|16pr2lu:g7g5|17d6q73:e2e4|olr6ya:c7c6d7d5|1mdqrvx:b1d2|xhu9cg:d8a5|krubd9:c2c3|1srs55s:e4d2|1cdpbls:d1d2|evthuy:d7d5|uugx11:e2e4|qks6fz:f2f3|10srcls:e4f6|1th8rmv:b1c3|17mv1yg:c8f5|iv9y25:e2e4|wt6haz:d4d5|s977rk:d8b6|1ajoe2f:b1c3|1ltw81i:e4g5|1ywbyvm:h4g5|1wgicug:e7e5|ox1h6r:c1f4c1g5b1c3e2e3c2c4|1u21j7o:d7d5h7h6c7c5|m96arp:e2e3b1d2|1v0qpcw:c7c5b8d7|up4v21:c2c3b1d2|1w9ee50:d8b6b8d7b8c6|jvl504:d7d5|eapofd:c1g5|b65ayt:e2e3e2e4|v1wpls:b7b6|16atq2r:d4d5|3cp89t:c2c3g2g3e2e3|r5k8ea:e7e5|1zjh24:c8b7|17h0wmb:f1g2|1a01ok8:c7c5|angudj:c2c4|18rw8vy:c5d4|1yz6yso:d1d4|1hug94c:c8b7|12fvq8j:f1d3|12ssvaa:e7e6|1ogvutx:b1d2e1g1|1oce4c2:c7c5|18d0q6n:b2b3|kymix0:f8e7|d55oxr:e2e3c1f4b1c3c1g5g2g3c2c4|jvzopq:f8g7|39n4hz:f1d3|wkbp9i:d7d6|qu4bac:f8g7|60xh3x:e2e3|hkyhbs:d7d6|m4jikh:f1d3f1e2h2h3|qb2rdc:e8g8|6zo1q6:c7c5|ysrdz3:f1e2|6k79j4:d7d5|s94i27:c1f4|w7hbu:f8g7|dlkfmv:e2e3d1d2|qvowds:e8g8|1sep7m5:f1e2|1183834:f8g7|ukynv5:b1d2|abx1re:d7d5c7c5|15sq39p:e2e3|zq7pgm:e8g8|1704py9:d4d5|1dn6fkq:c6e5|1g58y0r:f2f4|1wsixbf:d4e5|160zy2r:f6e4f6g4|17yyjn4:a2a3d1c2|1uxfc0w:g1f3e2e4c1f4|appe9p:g4e5d7d6|1d1tfr1:g2g4b1c3g1f3|1a8ca76:c7c6c8f5e7e5b8d7|13t0fr8:c7c6c8g4|5nno5v:g2g3e2e4f2f3|1a4mi33:e2e3g1f3|10ss6jq:b8d7|1akz0cd:f1d3|1bkht0j:e2e4|19ob200:e7e5|d0cyi3:g1f3|28r1ao:e7e5d7d6f6e4b7b5e7e6|59vnl:b1c3|39yspi:d7d6|1m7rnbf:e2e4|ob7ttm:g7g6|i7u93f:e7e6|e2bmxo:g7g6|1e6ijw1:b1c3|hdahvg:f8g7|1tzqolt:g1f3|1wvuw5e:e8g8|1txf3kz:f1e2|1xrs12c:c5d4|1sfqque:e3d4|7ty9sk:d7d5|6lcf33:e1g1|3mxk54:b8c6|1y2ib31:c4b5c1g5e2e4g1f3f2f3b1d2a2a4g2g4|1keavzp:a7a6|1c20l40:f2f3e2e3b5b6b1c3b5a6|tfsf4n:a6b5|120lgdf:e2e4|oi3qy:b5b4|1t6m7cr:c3b5|e0y8jm:d7d6|zp8wal:f1c4|dkil5w:g7g6c8a6|9zzg59:b1c3|xczr4y:c8a6|8ocaie:f2f4g2g3e2e4g1f3|1now7hp:d7d6|1tmthy:f1g2|x19ysh:f8g7|73sm1e:b1c3|e972yd:d7d6|1se5mgu:g1f3e2e4|3f13id:g7g6|nng3l2:g2g3f3d2e2e4|1uqhvkl:a6f1|3blj2d:e1f1|178mknf:d7d6|h1cy2l:d7d6|109am5f:a6f1|5u7mx:b1c3|1f27fke:e6d5|ph3xzy:c4d5|1fjx4vq:f8d6d7d6|17kohef:g1f3g2g3b1c3d1b3g2g4c1g5|sp255u:c7c5d7d5b7b6a7a6f6e4f8b4|1rmftyj:d4d5|a2rb28:e6d5b7b5|jia4v4:c4d5|1eca8g8:d7d6|t5luh5:b1c3|1h4310k:g7g6|11h2od3:g2g3f3d2c1g5e2e4|1hwm7c0:c7c5d7d5e6e5f8e7f8b4|u514ld:d4d5|2gyx5i:e6d5|h3tg8e:c4d5|1cyvh9a:d7d6|1iav4hr:b1c3|4ijrek:g7g6|jzgxq7:f1g2|ttsnd0:f8g7|nmq6xt:g1f3|e42rku:e8g8|h5uzvj:e2e4|1iz4zfi:g7g6|1b4wxtt:f2f3f2f4g1f3|1n0zmpo:f8g7|li1smz:f2f3b1c3g1f3g2g3d4d5h2h4d1c2|9r2j1a:c7c5d7d5e7e5|1sn5hdr:d4d5|1us1rf0:d7d6|leh68n:e2e4|6o54k8:f8g7|mfh2r3:b1c3|1pxg36u:e7e6|xxnmqf:c1e3|1dwyr7i:e8g8|10bhw97:d1d2|dhfus8:e6d5|1lnqc4l:c1e3c1g5g1e2|5cq69w:f8g7d7d5|1w2bcyt:e2e4g1f3|1ucp52e:d7d6|986l1j:f2f3c1g5g1e2h2h3g2g3f1e2f2f4g1f3|e8awd6:e8g8|mg9e3n:c1g5g1e2c1e3|1lftbhm:c7c5|wapxgb:d4d5|norkbe:e7e6h7h6|1vkrrib:d1d2|pzr18g:e6d5h7h6|85s4u2:c7c5|nobaxv:d4d5|1e42er2:e7e6|1orndwn:e2g3|1sxq48a:e6d5|43ygsi:f8g7|b8nfgv:e4e5f1b5g1f3|cm8y6s:e8g8|ajwlpw:f8g7|dbsddp:h2h3f1e2c1g5|1mlqbgq:e8g8|aq4813:d1d3g1f3g2g4c1g5h2h3b1c3c1f4g2g3e2e4c2c4|17ivx7c:g8f6e7e5|1i4tteh:c2c3|59vmgm:e7e5f5g4|1fkzofw:g8f6|1ibho49:g2g4|1o0ybim:d7d5g8f6|1o53gjj:e2e4|q2yy2k:e2e4|1l21c1:d7d5|13bgi6g:b1c3|1le2o4k:e7e6g7g6d7d6d7d5|t6rnlb:g2g4|dt5oez:g2g4|1579wq9:g2g4|pjgjnp:g2g4|161lwg8:e7e6|gngcsb:g2g4|13bzetj:g2g4|1sz532y:g8f6g7g6c7c6|xj5fw3:f1g2|qrij6o:e7e6g7g6|vjamsn:g1h3|12mmppt:f1g2|yp9fvi:f8g7|41cubh:g1h3|6i79xp:f1g2|2l1h0i:g7g6|ghxdtb:g1f3|cztfeo:f8g7|17aqopd:e1g1|1tnceqa:g8h6|1ucnfg4:f5e4|1q3ax9e:b1c3b1d2|xd85gp:g8f6|hm96nc:f2f3g2g4c1g5|yl26uh:d2d4f2f4h2h4g2g4|d9enr4:f7f5g8f6b8d7e7e5|f8sfu9:g7g6c7c6b7b6|1o0ts1y:h2h4f2f3|l5hi58:e7e6g7g6g8f6|1ook2bz:e2e4b1c3g1f3|749ddf:b1c3|1gw9ab0:g8h6|pip9z1:b1c3g2g3|10u9qoy:d7d6|12q3v4v:g1f3|lzsw84:b8c6|1b1gjga:d7d6g7g6e7e6|r9mcan:f1g2|7yibvo:c7c6|1itc7ll:b1c3|1977moa:d8c7|a9zp31:f1g2|ywlasy:f8g7|1qjamvp:g1f3|3onhgb:g1f3|1jpnbx0:f8g7|2f4f9z:e1g1|15f9wrk:e8g8|hp1z1l:c2c4|1m9j044:d7d6|66a4z5:b1c3|tgrrdi:c7c6b8c6|1m44npl:f1g2|1h2r3h2:d7d5f8b4f8e7|ngjgmn:g1f3|16vxl55:c1d2|1e63muu:b4e7|xu3he2:g8f6|157wf4j:g2g3|gi386q:c7c6|lzsgo3:f1g2|obm2jc:d7d5|mu3vvh:e1g1|1eit9ni:f8d6|sys3m5:g1h3g1f3|1l8omcm:e8g8|13fplsf:e1g1|ge3pjc:f6e4d7d5d7d6|1us897f:b1c3b2b3|lf2puc:c7c6|1rpnksv:c1a3|1dmqrvc:c7c6|1uock0j:d1c2|1xiitp8:d8e8|kf3qdl:b1c3|1l3huge:a7a5f6e4d8e8|gmkhb1:f1e1d1c2b2b3|1thjo8j:d2d4|1hcr8jm:f8g7h7h6e7e5|1f2mnnv:h2h4|wp73p4:g5g4|llpoof:d2d4|gkzq3y:e7e5|6n0pqp:d2d4|bqs1oo:e8f7b7b6|349tot:d2d4|1hgb7ac:g8f6|1cdaoxb:d2d4|17ckqcu:g7g6|g24gut:c2c4b1c3|isivbo:f7f6|1q5z189:f2f3g1f3b1c3|ffo0iv:d2d4b1c3g1f3f1b5b2b4|1xlnfsq:g8f6e7e6g7g6|15xs4h:d2d4|4ircpq:e7e5|gboe4k:f7f5g8f6e7e6d7d6|frpj4t:e4f5|1pneojv:e4e5|1m74i2w:f6g4|gepatp:d2d4|179kmj6:d7d6|uzqidp:h2h3|vy11uo:g4h6|iwj9jd:e5e6e5d6f1b5|2we5i:d7d5e7e5d7d6f7f6a7a6|nnkzbv:c1e3e4d5e4e5b1c3|f1n9fx:d4e5d4d5|190j5pt:f8c5f7f6d8h4c6e5d7d6|1hmw0kd:b1c3f2f4g1f3|1w8iyci:e5g6e5c6|1hij7pj:c6b4d8d5|1dhkx4w:d5e4a7a6g7g6e7e5g8f6|180nhua:d4d5|1rmo10j:c6e5c6b8|td5llg:f2f3|137udof:b1c3|1kyveip:d2d4|17da82g:c8a6c7c5c8b7|1f0qc9n:d4c5|887jm7:b8c6|ofekuv:f1d3c1g5g1f3f2f3|1z0fcp4:f7f5|khz0c9:e4f5|1h5pjdp:b7g2|a9gubr:d1h5|xio9gu:g7g6|mtyj61:c2c4|1o51ey8:c8b7|7ji8pa:e7e5|1sweq4g:d6d5|24aarv:e4d5|16s6h2j:g8f6|14s5d7j:d2d4|jn1gqm:b7b5e7e5|rhd2yd:g1f3|1d9vd1s:c8b7|1o6avtz:f1d3|32t9vc:e7e6d7d6|1t8xbbl:e1g1|wggqky:g7g6|upe99f:c2c3|an83nu:f8g7|omc3dl:d2d4|1gm2kcw:b8c6|1le8xs7:d8d5c7c6e7e5g8f6|1xrg6k5:b1c3|7beemc:d5a5d5d6d5d8|p9vmc5:d2d4b2b4|s5pwzu:e7e5g8f6|1kl7gpz:g1f3d4e5|16qyjl4:c8g4|1931pqn:b8c6|fhx7oy:g1f3|107mt4l:f8b4|kepnli:c1d2|19y46k4:d5c6|4uvkm6:b8c6e7e5|1h4izka:d5e6|1ypz2xm:c8e6|10rrw73:d2d4|1yytymg:g8f6c7c6|1oanh8d:g1f3f1c4|zaqa6u:a7a6|1xv898v:g1f3|85hofk:c8f5c8g4|1scz5mj:f3e5|1xn2h6:c7c6|1wpvozr:g2g4|53gdey:c2c4d2d4|d4k5dv:e7e6c7c6|1xrgp2d:f6d5c7c6g7g6c8g4|k7ush5:c2c4g1f3|h5xoy4:d5b4|ta1tgy:d5c6|2gshh6:e7e5|1ie1qbp:h2h3|1bvxaqc:c8g4g7g6|1ni2hwg:c2c4|l2j2id:b7b5|f4m0yc:f2f3g1f3f1b5f1e2|1449slr:g4f5|58s9w4:c2c4g2g4f1b5|tq9rr3:c7c6b8d7|1iltp7p:b8d7|1c6yccu:c2c4b1c3|19x4wdk:b5e2|vs0j4c:c7c6|1piehsv:g1e2|1w91wlk:c8f5|5xzq0r:c1f4|xk6n5g:d6b4|zzo1dz:d2d4|wxvz2o:g8f6|1thdnsl:g1f3|1ku23ym:c7c6c8g4|1eal8qk:e7e5|ytg13d:e4e5f1c4d2d3b1c3|12n284e:f6g8f6d5f6e4|16jl8dz:d2d4|pkt5gm:f7f5|bckckx:b1a3c2c4f1c4b1c3b2b3d2d4|i089xo:d5b6d5f4|166469z:c4c5b2b3a2a4|nnq7os:b6d5|12qkx45:f1c4b1c3|1xrgalg:e7e6|1oy5yin:b1c3|lik48g:d5c3|ktrcdy:d2c3|1i3z7e6:d7d6|1g2z3dr:c1g5|ujjt0q:d7d6|1tgukgz:c3d5|1hagupf:e6d5|16xw9fp:c4d5|9w6g5o:d5b6|1wo5p1z:c4b3|19ucqqg:c7c5|1os8583:d2d3|1e5ghig:f6e4|bsq6rm:c4f7|1ts6xcl:d2d4|1jc5q4c:f7f6e7e6|877ah4:d7d5|lpgd7x:e4d5d2d3e4e5|62q6c3:c7c6|1jdx73y:d5e4|1vl68uc:c1g5|wt3h7q:f6d7|1tbpvrn:e5e6|8yswa4:d7d6b7b5|zvmt8l:c2c4f1c4g1f3|1l1xy8w:d5b6|1lzqosn:e5d6f2f4c4c5g1f3|1t31zpf:c7d6|u9wbk1:b1c3|17tq6qg:g7g6|1k3fsjz:h2h3c1e3|gj44mo:f8g7|b6mf:g1f3|1vl0ssi:e8g8|1majh60:f8g7|1pcd7i7:a1c1|1etwpsg:e8g8|1y4hyqq:g7g5g7g6d6e5c8f5|1tj2z0s:f4e5|o4zmt4:b8c6c8f5|1npnb6h:g1f3c1e3|rv992w:c8g4|yq3wm7:e5e6|1oxva30:f7e6|1stunn:b1c3|1lq1kik:e7e6|q5pov:g1f3|1kjpums:f8e7|1rcqpbk:c8f5|4h9jmv:b1c3|2p7o4o:e7e6|1zhre4:c8g4|7vf4kr:f1e2d4d5|1xe2j5s:g7g6d6e5b8c6d5b6c8g4|1putdmf:f1c4|1d3wd72:d5b6|fo26yx:c4b3|podsh8:f8g7|ufxs95:a2a4|17bxez3:c2c4f1e2h2h3|dllgqs:c7c6|1gfpk42:d5b6|730ns7:d2d4f1c4b1c3g1f3|7n4mzq:f8g7f7f5g8h6g8f6d7d6|1sr9rk5:b1c3f1c4c2c4g1f3f2f4c1d2f1d3g2g3|j1qmqm:c7c6d7d5c7c5b7b6d7d6|m2g1m1:f1c4f2f4g1f3|1or19lg:d7d6|6sfho9:d1e2|1ring1s:b7b5|129kk8y:f8g7|gy6xwp:d1f3|b299k2:e7e6|zyyb75:d2d4|hx84xg:g7d4|rnhl4x:e4d5|4peet1:c7c6|yrhpyc:d5c6|uplan4:g7d4|rute04:d7d5|1t8b53f:e4e5|1kf9fpy:h7h5|i9k95a:f7f5|ppp0o5:c1h6|ve0wbf:f8h6|1v53tdd:e4f5|1nxn6v5:e8g8|1aqf237:e4e5|1ad5jno:f6h5|1h6upbz:f1e2|1x7tvc2:d7d6|1aquy37:f2f4g1f3|x67aee:d8a5|1i5ueo2:d7d6|4om5pg:c7c6|6lsxtv:c1g5|5c1v0a:d8b6|kvt63l:d1d2|h66a70:b6b2|muu9hm:c7c5|11crzyp:g1f3c2c3|1ppelmi:d8a5|9b4jne:f8g7|fox25d:f2f4|i3jyl2:c7c5|1n9sxp1:g1f3|oiz6mi:d8a5|ubxiya:d8a5|1g2a1cm:d7d6|1p5f0ue:d8a5|ju85w5:b1c3|730xv1:d8a5|1f5hl4t:c1e3d4d5d4c5g1f3|87dyfy:g7c3d8a5|lp4roe:b2c3|ddv8dc:d8a5|1hhmdjw:f8g7|20nfgj:e2e4|1719la1:g7c3d8a5|j20dgr:b2c3|1qec089:d8a5|1ha5xti:c7c5|9ubkz9:g1f3d4c5|f585xu:d8a5|wgxhih:d8a5|i8emhi:d8a5|1imf28n:f1e2f1c4c1e3d4d5c1d2|1wowr2q:d7d6|143hly7:c1e3f1c4b1c3d4c5|asewhs:d8a5|lb3k1w:f8g7|559wln:d2d4|agw8ru:c5d4|11h6uzs:f3d4|sd4t6u:d8a5|1bnfb9b:b1c3|gmu944:c7c6|v3st2q:c7c6b8d7g7g6e7e5|1dorolb:f2f4g2g4g1f3|vrz62y:e7e5|1vpw7wt:g1f3|7iitbw:e5d4|1gopkim:d1d4|1hwauhs:c7c6|mbexaz:f1c4|11vgdd0:d6d5|1uu8mqd:c1e3f1e2c1g5f1c4g2g3g1f3f2f4|xbftpg:c7c6|1kxxim5:d1d2h2h3|19spvnw:c8g4|16jg74y:f8g7|1rkr8ej:h2h4g2g4|1qo263y:f8g7|18vo73b:f1e2h2h3|wwnvya:e8g8|93iwc3:e1g1|rb2r1o:b8c6c7c6c8g4|p87jyg:f8g7|uzmxdl:g1f3f1c4|1g9w2c8:e8g8c7c5|t37ti1:c1e3e4e5f1d3|g9zui0:f6d7|180mgap:h2h4|kk8e53:b1c3c2c4g1f3d2d3b2b3f1c4b2b4g2g4d2d4|1bh7g96:d7d5|om4fye:d7d5e7e5|1y4qb0j:e4d5c4d5e4e5|1fat33d:c6d5|1w237vf:c4d5|1vrkr49:g8f6d8d5|sr6vyx:c6d5|2pqs3v:d1b3|l3p3pw:d7d5|1ehct6x:e4d5d2d3|1s8rfrv:c6d5|19ysqft:f3e5|jagql6:d7d5|4l27nb:b1d2|8lxo58:g7g6|vfel37:g1f3|1k01iqg:f8g7|fe0vax:g2g3|11a9gby:e7e5|l448t5:f1g2|18i0kzy:g8e7|rehi4l:e1g1|13k6u7q:e8g8|1tdiv27:b2b4|1a6eqfq:d5e4|17tocc2:f3g5d3e4|2vpur2:d8d1|1fi2s8t:e1d1|9gpjlj:d1f3g1f3d2d3h2h3|jo8iki:d5e4c8g4|pftpys:f3g5|15b0txu:d7d5|1feyqmv:c4b3|1ve32t0:d5e4|1xfrgrm:d1h5|fjoto:d7d5e7e5|xwceh5:b4b5|hqg4mj:c1b2|mt87o4:d5e4|orfp5y:c1g5|hoffma:d7d5|1d24upj:b1c3|1yoc9jq:d5e4|1lcz8k8:d2d3|71xuv1:h2h3|1md2d6:g4f3g4h5|m4emwm:d7d5b8a6g8f6f7f5|1emumnj:e4e5b1d2f2f3f1d3c1e3g1f3e4d5b1c3|15qnn74:c8f5c6c5|ionjo9:g2g4g1e2b2b4g1f3h2h4b1c3c2c3|9atdoy:e7e6d8b6|r9gm3j:g2g4|akd5k8:f5g6|7uv301:g1e2|s8q9bq:c6c5|1i6fbk7:h2h4|1q0r2iq:e7e6|1o3oe4j:f1e2|1rtnmhj:b1c3|10tpfws:a6c7|pkk0h0:d8b6d5e4|1irs4iu:d5e4|1qxbu7u:f3e4|jgl5g:e7e5|8kuuq7:g1f3|1ofywok:e5d4|o9h6yk:f1c4|k7my40:g8f6|18gmmbl:e4e5|90egx6:f6d7|t1sizv:e5e6|1tj4mx2:d5e4|s26y60:f3g5|15bfhmr:c6d5|19eriq3:c1f4g1f3g2g4f1d3c2c4|1ucogyq:b8c6|1c04aek:b8c6|1yw2ltp:c2c3|1w7xoeu:g8f6|pp06v7:c1f4|hb5svi:g8f6b8c6|p8iptd:b1c3c4c5|60kcbs:b8c6e7e6g7g6|oukc0r:c1g5g1f3|y8o7u2:e7e6d8a5d8b6d5c4|w543au:c8g4e7e6|1kqh5bg:d4d5|c7lo31:c6a5|uhhvcr:b1c3|10nt75y:g8f6|gscqxf:c4d5c4c5|m4xzun:e6d5|pwpe3v:f1b5|19q1dsi:c8g4f8d6|4z7brv:c4d5|1b3ij1r:f8g7|zp6pwd:g1f3|158c3c0:f8b4|x717as:d5e4g8f6b7b5g7g6|fpwsza:c3e4f2f3f1c4|1evd0ba:g8f6h7h6b8d7c8f5|1h6y3lz:f1d3e4g5e4f6|4c1iji:h7h6|16rphyv:g5f7|10xhxdb:e7f6g7f6|10gm3in:f1c4c2c3|3q0ca4:d2e4|1gv1msq:f8d6|jm2t1z:f1d3|15d8d5i:e8g8|1a9t2gn:d1c2|6n95aq:h7h6|h0r9hf:e4g5g1f3f1c4|1sam7ai:g8f6d7f6|1dvgtrl:f1d3|wd1nhu:e7e6|vnz8x:g1f3|1trc3gk:f8d6|8rgor1:d1e2|a41qsm:h7h6|1kwemse:g8f6|1i3yd8d:e4g3|1ppac5c:g8f6|1f1y673:e4g5e4f6|j5t3oq:e7e6|sze1d5:d1e2|1yn5dps:d7b6|apeso7:c4b3|19x8ksl:d7f6|15sn59p:e4g3e4g5|zbh4lg:f5g6|2eqamr:g1h3h2h4f2f4|d3anc6:f5g6|q13lqf:g1f3|9rl2pe:h7h6|1d80rqt:g5e6|tgu30a:h7h6|dluwh1:g1f3|1ejn80s:b8d7|10mkzhd:h4h5|j7ney:g6h7|4xllnn:d1g4d2d3f1c4g1h3b2b3c2c4g2g4g1e2e1e2b1a3g2g3a2a3a2a4h2h4b2b4f2f4d2d4c2c3g1f3b1c3|1wb11q:b8c6|qf7tw1:c2c3|t0zplq:d7d6|1rzj6m7:f2f4|12dmdho:b7b6d7d5|w4nbyn:c1b2|1omo72r:b1c3|1octzn6:b8c6|8z0lpx:g2g3|raxnh8:h7h5|sol0jc:b8c6|yjbk57:d2d4|uy5hyq:c5d4|1w7brgy:f1c4|mp9h20:c5b4|1fdcj6i:c1b2a2a3c2c4|1ufk6ub:b4a3d7d5|h5t6zy:e4d5|c07gzo:d8d5|gqaqme:c1b2g1f3|1gr9ar1:e7e5|ffhdc4:c2c4c1b2|1syep6b:d5e6|w82yq2:f1d3|5amc9f:b8c6|123w50:c2c4|mb074f:d5e6|zqnani:d7d5b8c6e7e5|1i1aq3l:g1f3e4d5b1c3|fa4n60:d5e4|1dajd3m:c5d4|1kxnfcs:d1d4f2f4g1f3c2c3|46ffjm:b8c6|8qkgbh:d4d1|1a6tcb6:g8f6|114wjed:f1c4|1b8yv8h:g1f3|ev9kjs:e7e6g7g6|12p1qyr:d2d3|16b9ogb:f1b5|1quph2e:f8g7|b2rzd1:c2c3b5c6|cce7k6:g8f6|11hswn7:b7c6|11j5yr7:e1g1|1ef606k:d7d6|jg5lhb:d2d3|1c0dncy:g8f6|jvemd:g8f6|10wetkx:e7e5|1wmnqmy:c2c3|c4s5uh:d4c3g8f6e7e5d4d3d7d5d8a5|1ld23cl:b1c3g1f3|1eahkll:b8c6d7d6g7g6e7e6|fn89li:f1c4g1f3|6wcjnv:e7e6|131uqq8:g1f3|1xweioz:d7d6d8c7f8c5a7a6f8b4|1eeae0c:e1g1|1uhk921:a7a6|14u1clu:d1e2|gtv60b:b7b5|17c4sjo:g1f3|11li2j5:e7e6g7g6|gcqomk:f1c4|wmpdaf:g8f6a7a6|1a18wbe:e1g1|1cc0yyf:a7a6|1rvkf2z:d7d6g7g6e7e6|eg1pr2:f1c4|gwuvot:a7a6g7g6e7e6|1pzlp1i:e1g1|5m5uo3:g8f6|1fa381q:g1f3f1c4|158qayr:d7d6a7a6|19bmgik:e1g1|11hs2qx:f8e7|1ebg43a:d1e2|3ey3dj:g8f6|12suznk:f1c4|1ef78vg:d1e2|1dr65fz:a7a6g8f6|ebdr3u:e1g1|dg6z4l:f8d6|1mpac3m:e1g1|uj6ixb:b7b5|107vidw:c4b3|10l360t:f8c5|1ll4nkg:e1g1|131a9wr:f6g4|1969rxv:a7a6|1nb64d4:g1f3|1ydr92z:g8e7|5q3yf2:c3c4|h1f2hy:d7d5g8f6|1b1g9ip:e4d5|sbusn7:g8f6d8d5|8c23j9:d2d4|omh8yy:g7g6b8c6c5d4g8f6|1idj53t:g1f3|51y7i3:g1f3|1md9oiy:c3d4|196961c:b8c6|lion6x:g1f3|15sdmze:c8g4e7e5|xt7aa5:b1c3|19pov06:g4f3|j2rb2u:g2f3|19btqh4:d5d4|8junju:c5d4|acmzci:c3d4|et0hrt:b1c3|1wkxuwy:f8b4|1bhufwf:f1e2|jrqv4d:g1f3|axdw4:c8g4|1no4dln:e4e5|6q7hu8:f6d5|bt8qvx:d2d4g1f3|168f642:c5d4|klvopc:b8c6|1cpgifb:f1c4b1a3|28zixy:d5b6|1h05km5:c4b3|1jy5k7i:c5c4|yw5rxd:b3c2|1rhgako:d8c7|o4mcdz:d1e2|1ck45fs:g7g5|la40io:e7e6g7g6f7f5h7h6e7e5b7b6d8a5b7b5d8c7a7a6g8f6b8c6d7d6|7dpfwj:c2c3d2d4b2b3b1c3c2c4b2b4|1d2mqsc:d7d5g8f6|1nc5fo3:e4d5|1ihlrtl:d8d5e6d5|dqx4un:d2d4|1tewl7k:g8f6|17vsc7t:f1b5|1qzjrga:b8c6|1ptbg89:e1g1|6nzh8a:f8d6|1lwf1pv:d2d4|o9ch06:e7e6d7d6b8c6|mzfvvd:g2g3f2f4g1e2|15y26dq:b8c6|1sup6o1:g1f3|pjc3li:d7d5|kfwhk9:f1b5|1vzv238:a7a6|hyp0nr:g2g3|y5xcqv:d2d4f2f4|1ldr8k:c5d4|2o0w9a:d1d4|1ut5lbk:b8c6|ozbjhf:d4d2|18rzqht:g1e2g2g4d2d3f2f4g2g3|hqt2tk:d7d5|1famz4q:g7g6|1loxayd:g2g4|1o6hml2:g7g6|ne01s9:g1f3|wbymzi:f8g7|1j8u519:f1c4|q5v564:e7e6|qmkc8b:f4f5|18kyh9s:g7g6|hpayhn:f1g2|sxylfs:f8g7|tre0av:d2d3|vmyagu:e7e6d7d6|1mnvpj9:c1e3|1welc74:c6d4|76e3ph:c3e2|1fzh7aj:f2f4g1e2c1e3|1l32new:e7e5|1wpxnf9:g1h3|yrp1iw:g8e7|gol3qw:e7e5|1ojclyj:d2d4c2c3c2c4|1ansaao:f8g7f7f5c5d4|1x9klmz:d8a5|pz7em:b1c3|imybtj:g7c3|167q7q3:b2c3|g4akx0:f8g7|85v8sr:d2d4|1sa5aq4:d8a5|tbmyy:f8h6|jz6g8j:e4f5|t0b56h:g8h6|1jwu86p:a5c3|1oi24rt:f1e2b2b3c2c4d2d4d2d3g2g3c2c3b2b4b1c3|i8jeu4:e7e6d7d6|yx2siu:c5d4|6or9sw:f1c4c2c3f3d4d1d4|1dyvt6s:e7e5|1l1wxwq:g8f6d7d5b7b5d7d6|1mwbt8p:e4d5|1lft31n:g8f6|1jvqyph:e4e5b1c3|59pls2:f6d5|n5ujhz:b1c3|fm9qo0:d5c3e7e6|1fmafsz:c3d5|c0oipl:e6d5|nlfbq9:d2d4|1g7ytzo:b8c6|cynwgb:b1c3f1b5b2b4d2d4|15f1ofo:e7e5|1ygqclf:f1c4|12owinm:f8e7|4xz3v5:d2d3|mgu7je:d7d6g8f6|m5govf:f3d2|m1ylw:e7g5|1giwnoq:c6b8c6a5g7g6|km2odz:b2b4|rqzghx:e1g1|kb4xfa:f8g7|drx839:c2c3f1e1|3jfvni:e7e5g8f6|o2806j:d2d4|bzesb7:d2d4d1a4|13hq9ao:e7e5|1g4pkot:b2b4|1uxp4zk:c5d4e7e6|12y7jgm:f3d4|1va6yfi:g7g6d8c7d8b6e7e5d7d5a7a6g8f6|1a5k23h:d4b5|1bqlin0:d7d6|s5n77x:c2c4|1eiafqw:e7e5|1avkd3t:b1c3|1xa5dm2:e7e5d7d6|1x7zq31:d4b5d4c6d4f3d4b3|1wprhmo:d7d6|11ciqq1:c1g5|7zt54u:a7a6|i155h3:b5a3|fm492m:c8e6b7b5|1sg2se1:d4c6b1c3c2c4c1e3|dcv8ju:f8g7|k3tnip:c1e3|zel0dq:g8f6|6txnsr:f1c4f1e2|1myogfu:d7d6|1wm3sfg:g8f6f8g7|osllnp:b1c3|2892a4:c6d4|1entqn4:d1d4|d3fxam:d7d6|12dikqb:d4c2c1e3|1bll1gw:d7d6|zw4q75:f1e2|xyeybq:g8h6|1d5qezo:g8f6|1mjafk5:b1c3|yig15a:f6g4|1met16f:e4e5|uygdvw:f6d5|169rsr7:d2d4|eam1h0:b8c6|1lc8arc:a7a6c5d4d7d5|22qy3y:f3d4c2c3|k87c5i:g8f6d8b6f8c5a7a6b8c6|27w9ux:b1c3|1wgssii:d8b6f8b4d7d6|3v16cs:a7a6|1trkgfb:g2g3|1z0dhuw:b7b5|1mz73j1:d2d4|1efeu1o:c5d4|1lvawqi:f3d4|13j7j81:f1d3e4e5|zo01xa:e6e5|yzuqw9:c2c4f1d3b1c3|bhmmnw:g8f6g7g6|9luxp5:b1c3|1ltwikg:f8b4|1h6aayt:f1d3|qyp4k6:b8c6|1916nqh:d3c2|ii5mja:g8f6f8c5g7g6|dan4v3:e1g1|5nm1iw:d7d6|o3uwa9:c2c4|i7pv66:g7g6|3bdyje:b7b5|1c18f2x:g2g3f1d3|1qcz1ja:c8b7|1qiybv9:f1g2|1bat286:d8b6|ud18vl:c1e3d4f3|1y3e8he:f8c5|9fonat:d1g4|12ymhbl:d4b5b1c3|1oa9l64:d7d6|h4seg3:c2c4|1sx56oq:g8f6|b7nl6d:b1c3|1tfw81o:a7a6|s0ryj1:b5a3|bu7ees:d6d5f8e7|1iz8e1e:g8f6a7a6d8c7d7d6|1gwxamx:d4b5d4c6|1tmmweo:f8b4f8c5d7d6|sz8qup:b5d6|1h9bdl5:d4b5c1e3f1e2|hmwu00:c7b8|1yc60hb:c1e3|1sllhfc:a7a6|yli3sd:e3b6|8pt22e:a7a6|1cosclz:f1e2|foky1l:d2d4c2c3f1d3g2g3b2b4f1b5|1m75sty:c5d4g8f6|hdqdru:g8f6|1bbxi6p:f1e2|1jyf7mm:b8c6|av6pef:d2d4|o93wjy:c5d4|19ic5gm:c3d4|kumpqy:f6e4|h3lggq:d4d5|x9fffd:d8a5|khgor4:b1c3|1q0eo75:e4c3|16ssbn4:b7b5|1pbt9lx:d4c5|1w4vo61:f6e4|qcuc9c:c2c3d1d4f3d4|osyy8:b8c6c8d7|y7as43:e1g1|15emej0:c8d7|qqk47n:d1e2c2c3|1vc1jn8:g7g6|1vbazpp:e4e5|1ox0tz8:g8f6|1oc9sjv:f1e1|1y1stxy:a7a6|1f12i9:b5c6|1tmx8gl:d7c6|km9xj3:d2d4|1dal17u:c6e4|1s3phsf:b5d7|1g5b1ox:d8d7|hnt7hb:e1g1c2c4|tkhzlk:b8c6|1w7u58t:c2c3|ikv6om:g8f6|17v0enp:d2d4|dk9af6:b8c6|1jupcnh:f1b5|eafimw:d8d7|1nq4904:g7g6g8f6|1miemqz:f1c4f2f3b1c3|iggwa8:e7e5|t6q8fx:f1b5|o0zho8:b8c6c8d7e7e5g7g6a7a6|1mtz2kd:g2g3d4e2f1c4f1e2c1g5|14lt19t:f1b5|smbsxe:d8b6g7g6e7e6|1917xqx:d4c6|wen4i3:b7c6|e9ny0d:e4e5|1mwichk:e7e5c6d4g7g6|yki5d9:d4c6d4b3|1sup4cg:d1d4|1wycayo:g7g6|1pylgzo:g7g6c8d7e7e6|4jfhb9:d1d2|l8eehn:d1d3d4c6d4b3f1b5d1d2|1dhbes2:f8e7d8b6a7a6|a2a92v:e1c1|bu0bks:c6d4e8g8|1d5lygv:e1c1|1btxh90:c8d7|14cxdyx:f1e2g2g3f2f4c1e3|vak158:b8d7|yp13gm:f8g7b8c6|1aul6nx:f1e2f2f3|2wskas:b8c6|1q8dyrx:d4b3d1d2|1xcupdj:c1e3|7e8wfc:f8g7|ebhe12:e8g8|1vnwh18:f8g7|ecdo17:e1g1|rkpzmc:b8c6e8g8|nmywdl:c1e3|1jq5d05:c1e3|vel8du:b8c6|nj3vug:f8g7|1mqnwt3:f1e2|qf17wu:g8f6|190e0l3:b1c3|jobha2:e8g8|5e1joh:e1g1d4b3|1hq50xu:d7d6|1b11ra:f3d4|6z7gry:g8f6|1qu1ddh:b1c3|1uxrugm:d7d6|zdv50y:d7d6|1ylrj08:b8c6|thce4b:g1f3|18dp5io:g7g6|1mqcbhp:d2d4|eysncy:c5d4|101jhqg:f3d4|18syxn8:f8g7|1qd5t6l:c1e3|1qfkvj4:g8f6|11rsmuj:f1e2|qvy6z2:e8g8|1cgtah8:b8c6e8g8|12xodgp:f2f3|1nqgdww:h7h5|2ogir5:d1d2|1eb1rt0:b8c6|1wucq71:d1d2|1f5s7oo:e8g8|sfi5st:c1e3f1e2f2f4f1c4h2h3g2g4h1g1f1d3g2g3c1g5|1iqxloi:e7e6e7e5f6g4|mvtjqx:d1d2g2g4f2f3|13lfhgn:g2g3f1b5g2g4f2f4f1e2f1c4|iwkx8q:b8c6|1gktzl3:c1e3|1qiyd9a:f8e7|1eemnon:d1f3|1k2lqo9:f1e2|1a64mr0:g8f6|941tqa:f8e7|ik7207:e1g1|phzdn4:e8g8|i540j5:f2f4|5ap46a:b8c6|1iy1izc:e7e6e7e5|o3oljb:e1g1|bsq5ww:b8d7d8c7|1c0rq0c:a7a6|jo0301:e1g1|1r50ecy:g8f6|13ryn0j:c1e3g1h1|yti12k:f8e7d7d6|u6alaw:e7e6|1mgjxc7:f1e2|1i6l158:d8c7|10iwb2p:e1g1|1yn3y1e:b8c6|1ko879w:f8e7|o2lmmq:e7e6|q84ueh:c4b3|v1tll2:b7b5|18987d5:c4b3c1e3|12uzjdy:f8e7|pwg5ln:c1e3|xnj90q:e8g8|120g64s:f8e7|13r9yy1:c4b3d1e2|vhq97n:d4b3|eb3hf8:c8e6f8e7|1txord5:f2f3h2h3|sox2nf:f2f3h2h3|dshxyq:e6e5|1vs2v1r:d4f5|4wpll8:g7g6|buxrz2:d7d6|17rytwp:d2d4|16xilik:c5d4|3jh28q:f3d4|ujuqx9:d4b3|116d2:c8e6f8e7|s8faon:c1e3|i4tpdx:e1g1|gfdfau:c8e6e8g8|e0knl0:b8d7e7e6|q4v2ex:f1c4|fy4vzy:d8a5|ic3ig3:d1d2|3u45he:e7e6|2h4zgb:f2f4|vijsku:b8c6b7b5d8b6f8e7|pogm9t:e4e5|vpwr68:d6e5|p3gxkd:d1d2|1v4wcrc:b6b2|15vdhvh:d1f3|n70ci6:h7h6d8c7|1rwmh5n:c1e3g1f3c2c4d1e2g1h3f1d3e4d5b1c3e4e5b1d2|1vnvxno:f8b4|p97n2e:e4e5|1kxnd5e:d5e4|fz9ias:f3e5|hfd242:d5e4|lu2g8v:e4f5|1xq6qle:e6e5|ig9orb:f2f4|16766qu:e5f4|ji8s20:d7d5|wnq601:c1b2|hpok3g:f7f5d7d5|1yr2fuq:d7d5|1bfmjdv:g1f3|gdyta:d5e4|1sbev32:d7d5|15uxsof:c4d5|r0t7at:e6d5|7qew9z:d1b3|gzsl0y:d7d5|5nlc6b:f2f4d2d4|1c2efy7:f1e2|czz597:c2c4g1f3|11jts6q:b7b5|mhtpip:c4b5|1uofimt:a6b5|x387ki:b7b5|bw06ht:f1d3|3fquo6:c7c5|1l56225:c2c3|3j5ixg:c8b7|1rmorhn:e1g1|17njfx0:g8f6|wg2pw5:b1c3e4e5|3arvia:c7c5|19e249f:b2b4|got7pj:e6d5|1rtpo9r:g1f3b1c3c2c4|1sudvno:g8f6|lguv37:c1g5|12tu0tm:b8c6|bosuv4:g8f6b8c6c7c5d5e4a7a6f8b4|strgm1:e4d5e4e5f1d3c1e3c1g5|1ixk7f9:e6d5|bvi390:c7c5c8d7|kvcfvx:c2c3b2b4d1g4g1f3d4c5|ilfxm6:b8c6d8b6|1rbmp4t:g1f3c1e3|pbamjo:c8d7d8b6|yq5g59:a2a3f1d3|offe68:g8h6|13wodb4:c5d4|n0i6ly:e1g1c3d4|6xy2tv:c8d7|1hn2i8s:f1e1|1vnmhuu:c8d7|do8al1:e1g1|122nnza:c6d4|19bw6zy:c5d4|pkoguq:g1f3|1epkgzc:c5d4|cjauss:f1d3|1dvjn5t:g1f3|rbezwo:c8d7|1wej2xc:b8c6f7f5a7a6f8e7g8f6c7c5d5e4|otozid:c2c3g1f3|mroz5w:d5e4|63v3tc:d2e4|kajffy:e6e5|ftq6q6:g8f6|i8bbp:e4e5|z8f8yu:f6d7|y04p8z:f1d3f2f4|a5i562:c7c5|pae1gf:c2c3|urmy2s:b7b6b8c6|40erwr:g1e2|1u7xhiu:c5d4|1acp7zs:c3d4|10k7f78:d7b6|d9p4bl:e4d5g1f3c2c3|eau68n:d8d5g8f6e6d5|h2lug5:g1f3|176ly5q:c5d4|sldms6:f1c4|1wwaoyt:d5d6d5d8|uijaim:e1g1|1fiw5aj:g8f6|qx9ktw:d2b3|1q4c6a5:b8c6|x9vgdz:g1f3|1co4mc:c5c4b8c6|o5sbsz:f1b5|92ttuw:f8d6|erjv2l:d4c5|11ke779:d6c5|1xf2akr:e1g1|91jos4:g8e7|d8kxoy:c3e4|npvyo2:b8d7e6e5c8d7d8d5|1x4fha7:g1f3|1seh83e:g8f6|1yd0yy5:e4f6|1lkcnsd:d7f6|1uoyi8j:f3e5c2c3|mp0ti1:g1f3|167c3oo:d7c6|1sjw6qg:d2e4|xbdin6:f6d7|1879qcj:c3e2f2f4d1g4|1cgwce9:g1f3|1xe98vu:g8f6|a97nux:e4e5|1kyc7zm:f6d7|1p9ub03:a2a3c3e2c1g5|19ihh74:c7c5|17220el:d4c5g1f3|1utf9uf:b8c6f8c5|6efszg:b8c6|1ryb3xf:c1e3|iiu5nb:d1g4|10ewgxk:a2a3|1gqag5l:f8c5|1omksv5:d1g4|5na18a:e8g8|2ekse:f8b4f8e7d5e4|3pnk9r:e4e5e4d5|vj5dz8:h7h6|eksb3x:g5h4e5f6g5c1g5d2g5e3|xvm01j:d8d5|1bibdsp:g5f6|k1t0il:g7f6|1lkbn07:d1d2|ldqzs2:d5a5|1yx3onk:b4c3f6d7|1w2h7xi:b2c3|cq3buw:f6e4|1a79y49:d1g4|1jh9bhy:e8f8g7g6|8v78iz:h6g5|4yk7zx:f6g7|ouw1ph:h8g8|8q76te:h2h4|2vzgyz:g5h4|o3cjrd:e4e5g5f6|1gsuhvw:f6d7f6g8f6e4|1o64k67:h2h4g5e7|5mm1n8:e7g5c7c5a7a6e8g8f7f6|i054a4:h4g5|67l8vs:d8g5|1x9k62i:c3e4|adzdmw:f8e7|1nljaab:g5f6|1frxbbl:e7f6g7f6|1wkwbdl:g1f3|1sbm0jy:e8g8|1gjmpwx:g5e3|16bifyi:b7b6|ocacob:e7f6|1u5bxoz:e4e5|11z5hz8:f6e7|1f4urbv:d1g4|193uycz:d8e7|1kabk75:c3b5d1g4d1d2f2f4f1d3|zfc3oo:e8g8|13fczk3:g1f3|1qpdw84:c7c5|1l4suyp:g1e2e4d5c1d2f1d3a2a3e4e5|15kit78:g8f6d5e4|u0one9:c1g5|1uxriiw:a2a3|bsouvf:b4c3b4e7|6kiorm:c3e4|12lr65c:g8f6|1xnozxx:e2g3|1keas6a:e8g8|1igr89v:f1e2|emjh2e:b8c6|yj06mb:e2c3|5zr2cp:b8c6|7efl1p:e6d5|zlni3p:f1d3|mmpaoo:g8e7|u56665:d1h5|30h6ue:d5e4g8e7|r4s648:d1g4|1d6ie89:d8d4g8f6|1lrve1o:g4g7|meqwni:h8g8|so8021:g7h6|kfq4w3:c3b1|c3bvb8:c7c5|1h3lshx:e4d5|1dzwty3:d8d5|mpy4j5:c1d2|9ykdc8:b4c3|etzz8a:b2c3|1c4qabs:d5e4|1lkf0ne:f2f3|10vkfi8:d8d7c7c5g8e7|1oxjzs5:a2a3d1g4c1d2|bcsex8:c5d4b4a5b4c3|1q93dvk:a3b4|o8d7kc:d4c3|10rd5ni:g1f3|1d4vdu:g8e7|1kp7hep:f2f4|1uy08od:b2b4|xajte8:c5d4|6gbbqw:b2c3|1jmg3n6:g8e7d8c7d8a5b8c6|10i8r41:f1d3h2h4d1g4a3a4g1f3|1fv026u:d8c7b8c6|1c72yxy:d8c7|i3j1xy:e8f8d8c7c5d4e8g8|1qz6gxo:g4g7|6rusnq:h8g8|1ksfw0t:f1d3g4g7|qd8oe5:h8g8|wjnbnx:a2a3|8crj8k:b4c3|gc8bxc:b2c3|1otykmi:c7c5|1cer6w0:d8c7b8c6|f2lmzf:g1f3|1gbocoq:d8a5|b2zwil:g1f3|169gif8:g8e7d8a5|9nhyrc:d8c7|1xn9n27:h2h4|16tie7d:g1f3|15te9rp:c1d2|1n5snfu:g8e7|12lzhji:g8f6|13ihrq3:f1c4b1c3|74jihn:e1e2d2d4c2c4g1e2d2d3f2f3c2c3a2a3d1f3f1d3d1h5b2b3d1g4d1e2f1b5f1c4b1c3f2f4g1f3|s8f6yy:d7d5|pzbq3u:d7d5d7d6e5d4|xx5ebq:f7f5g8f6d7d5|1xy9pgj:f2f4|xm8bfm:f8c5|1x01rpq:f7f5d7d5|1eug4d9:d1h5|bw48hk:f8d6|cg0tnv:d4e5|qcgeyn:c8d7|1e09d16:g8f6b8c6|uyggd9:f1c4|q99s24:g8h6|1x6cw23:d2d3|1o1l5ks:g7g6|qeekz:h5f3|7whsm6:f7f6|1poceit:g1e2|1jkixeo:d7d5|1d4llmd:e4d5|6g9n3d:c7c6|1lvep2u:d5c6|hfsjnc:b8c6|1okyvyg:g8f6|1qd51dx:g4f5|9l1nok:b8c6|1mx0vq7:c2c3|12k0ws2:g8f6|1g3476l:g1f3|1icvjf4:f8c5|dddga7:d2d4|zhhe4e:e5d4|ufhbj0:c3d4|90y8xm:c6d4|107tkyq:f8c5g8f6|dvg6qf:b2b4|or4tm7:d2d4|1uz5pdg:d1d4f2f4g1f3f1d3f1c4c2c3|1mrziz3:f8c5|7rz6a8:g1f3|c7k973:b8c6|1ys07ag:c2c3|1hy3ex5:c7c5f8c5|vdu2ve:f1c4|1sklxuq:c2c3|1gvb7j7:d4c3|10wsjvv:f1c4|utx0vl:d4c3g8e7d7d5|1ef3m65:f1c4|3f949k:c3b2|1ukrojm:c1b2|x4juuw:d8e7g8f6f8b4d7d5|15okoa2:b8c6|k1o2w5:d4e3d4c4|ppxk62:g8f6f8b4f7f5|gqdi7h:c2c3|1soggji:b4e7|10a48xx:b1c3|9k3y22:f8b4|1iz2h61:c1d2|1qo7c0a:e8g8|p8wb2p:e1c1|khapfs:f8e8|1obemml:f1c4|u4ippm:d7d6|1uv757q:b7b5f8c5f7f5d7d5c7c6g8f6b8c6|ao66vr:c4b5|lzldox:c7c6f7f5|1joysad:d2d3|146gx2l:b2b4c2c3d2d4d1e2f2f4|1jko7z6:c5b4|1v29pae:f2f4c2c3|1pam7xt:e5f4|1k69chp:g1f3|1yhp3co:b4e7|tbnpn3:d2d4|1jmjum2:e7h4|1k3neuz:g2g3|1701u6c:f4g3|1trunoo:e1g1|j22qgl:g3h2|1un1zpw:d7d5g8f6d8g5|m0oz7x:c4d5|1thw0df:g8f6|a6fg6:d2d4|1ussiwh:d2d4|rnia8o:d7d5|m6o50f:e4d5|1pbs2fx:c6d5|1ku0iap:c4b5|11esj4i:c8d7|rew3s1:b5d7|1neoev1:b8d7|wd1lxf:d4e5|40okkf:d7e5|11yc8j3:g1e2|e6rvz2:b8c6g8f6|frhzs5:c2c3|6h3vlo:g8f6|ouu06r:f2f4|12mn8xl:f2f4|1a5mbcv:d2d4|epk1k2:e5d4|2eo4uk:e4e5|nllied:d7d5|1czty6i:e5f6|245n7u:d5c4|12el6zs:d1h5|1u0iv2l:e8g8|i2utej:f2f4d2d3f2f3g1e2d2d4b1c3|xgsvsc:f8e7c7c6b8c6|10ap7t5:g1f3|cnmxhs:e8g8|azmhuo:f8c5|1e7dk41:g1e2|1tic4x0:b8c6|zeaicn:b2b4|1ckbgzi:f6e4|14pv86u:e2c3|14un3ua:e5d4|1kk2pqq:g1f3c2c3|1v5xpep:d7d5f6e4|aa4pxi:e4d5|t80dp4:f8b4|3aq5ir:c2c3|1d5pkqi:d8e7|52ewnd:b1c3|1j5n6xq:b8c6f8c5d7d6f8b4g8f6|89y4e1:f2f4d2d4g2g3f1c4|1dbw032:e5f4f8c5|1kqveqg:g1f3d2d4|h3gk9z:f8e7g7g5|mr3cb4:h2h4f1c4d2d4|1c67y07:g5g4|pwrhmo:f3g5|13y7fy1:d7d6h7h6|hlc7mu:e5f4f8c5b8c6d8h4d8f6f7f5g8f6f7f6g7g5d7d5|1fc9vl0:g1f3d1e2f1c4d1f3d1h5d1g4g1h3g2g3b1c3b2b3g1e2f1b5f1d3h2h4f1e2e1f2d2d4|1f72del:b8c6h7h6g8e7d7d6f7f5g7g5g8f6h7h5f8e7d7d5|1bsxro2:b1c3f1c4|1ehjc50:g5f7|1uy0g30:e8f7|w0jq4:d2d4|93as2v:g5g4|mjbva:e1g1|18lma0j:g4f3|h565w1:f4e5|1whyotp:d7d6|1ovun55:d8h4|uzrtu0:e1e2|pnw5r:b7b6d7d6g7g5d7d5|4osolx:d1g4c3a4|116847d:d1f3|g63cg7:c6e5|u0amcs:f3f4|1t4v1hc:d8f6|ib1rqr:f2f4|11tuzs8:g8f6f8c5|1fsvjw3:f1g2|zq3zts:f8c5|1dst7hb:g1e2|1pzqwca:d7d5|d1w5xf:f1g2|1osmnyo:h7h5|1851wc3:g1f3|y9y4z4:h5h4|1tewyd2:f7f5|hgxtxv:g5g4|1fqo69o:f1c4|11xnr5h:g4f3|18rrpfd:e1g1|51i9t6:d7d5|2tro1l:e4d5|1yq3m45:c8g4|1kphakk:f8c5g8f6|1bxyizb:d1g4|cfhkkg:d8f6|ursrmd:c3d5|3w3v0h:d1g4|4fmlpy:g8f6|14qzs36:b7b5f8c5f8b4f6e4|fzt5sr:f1c4a2a3g2g3f2f4|1rkr8z7:d2d3g1e2|1ouj7me:d7d5f8c5|7gdqu3:e4d5|1re7jh:c7c6|wzqfe7:f1g2|1ygr0ic:b8c6|niarbz:e4d5|t3mymm:b7b5|1d3tmzs:g8f6d7d5d8e7f8c5f7f6c7c6d8f6f7f5d7d6b8c6|1udmc7h:f1c4f3e5d1e2b1c3d2d4|17tljzg:f6e4|13v9mlg:b1c3|36lbgj:d7d5|hlvr6o:d1h5|1i8bsr3:e4d6|tdr8oe:c4b3|dymwb7:b8c6f8e7|21s4x2:d2d4c3b5|1a86o52:g1f3|1wxkic9:b8c6|119fjom:f3e5|g8llu5:g7g6|1wqwq7o:h5f3|7ncy2b:f7f5|77tuek:f3d5|1yglv51:d8e7|362daf:d2d3f2f4|1lkakh4:f8b4f8c5|wuspfh:g1e2|1qpzqz4:f6e4|13hx9po:g1f3|19l5iac:d7d5|1sv8tft:f4e5d2d3e4d5|1wr4p3p:f6e4|1005akb:d1f3g1f3d2d3|1d6prha:f7f5|14kz9ff:d2d4|1w7x01c:f8e7c8g4|jppxu5:d1e2|13hjkcy:d8h4|1n1fez5:g2g3|qtw4a8:e4g3|1ohhuvy:g1f3|79ubw3:h4h5|1h0lk5k:c3d5|1o9iyb1:g1f3d1h5|xr0oyc:d7d6g7g5|1wm6gwz:c2c3b2b4b1c3f4e5|o2998c:c8g4f7f5|wsdb79:f4e5|g5t52r:d6e5|4rr4rv:d1a4|1un12mu:b8d7|1ajd401:f4e5|1slrfyx:d6e5|1kkdv2n:d2d4|1mlmei6:e5d4|4mwu2q:f1c4|1vnqvld:b1c3|14xyo93:f2f4|19w6w7m:d7d6|7re18d:g1f3|cmewfy:c8g4|1nq3pwb:h2h3|60uog6:g4f3|81uzvi:d1f3|1oo44ma:e5f4|1l5yauh:g1f3|14m8m74:g7g5f7f5|1qwtuff:f4g5|ei5dcn:h7h6|131djuj:g2g3|16w9coc:h4e7|x7gqid:b1c3|p8ksoa:f6f4|9ca31e:g1f3d2d4|1ais8zd:f8b4|62rmcu:f1c4|134q1bp:e4f5|ms9iy1:d8h4e5f4f8c5|ktoglf:d1h5g1f3|zec2ui:g7g6e8e7|rm4y9t:f5g6|1ox4sav:d8e7|khogdm:e1d1|1xcphsu:d7d5|99fgxb:d2d4|1idrxeg:f8d6|1bhsror:f1d3|1lcc5tb:f4e5|1rd713:b8c6|1qlh3it:e4d5g1f3d2d4b1c3|kfgeix:e5e4f8c5e5f4c7c6|4jvhlm:f1b5d2d3b1c3|63io5p:e5e4|1uke34m:d2d3d1e2|19psj57:f8b4|perwn8:c1d2|rwbwxh:e4e3|1hmh02u:d5c6|10c7ey4:f8c5|nqt6y5:g8f6|1x9bzii:d5e4|unfvd2:c3e4|17vztw1:g8f6|8q2jgi:d3e4b1d2d1e2|vrgifw:f6e4|tumkoc:g1f3d1e2|wur7mz:f8c5|ictge2:d1e2|ujzezt:c5f2c8f5|1fzukta:e1d1|zhd0hx:d8d5|1cl1e1b:d8d5|uwh3m7:b1d2|1y3ts2u:f7f5|nm6l5:g2g4|wffxaa:g2g4|yt3m6j:e8g8|181mr4p:g7g5d7d5d8h4g8f6f7f5b7b5c7c6b8c6g8e7|19i80d0:c4d5|1v30jky:c7c6g8f6d8h4|15ss51g:e1f1|1mm6ruf:b8c6b7b5d7d5g8e7g7g5d7d6g8f6f8c5|1xf3t6g:b1c3|o3o5iz:c7c6f8b4|1uh1wm9:e1f1|143244i:f8d6g7g5|1fl0kdm:c4d5|tfy0eh:g2g3|xzhqt6:b1c3|19wa10p:g7g5|ktd6hi:d2d4|5c8wc7:f8g7|1mnmnsw:d1f3b1c3|sj6pcb:f8g7|1h6gf2s:g2g3d2d4|1t81yd:f4g3|lq1err:d1f3|145wnmh:d7d6g8e7|9qeou6:e4e5|ek0h36:g2g3|1567eam:e4e5|gdoksw:d1e2|9bgt05:d8h4|mu3htc:e1d1|1pw8nl:f5e4|vsww61:b1c3|e53hes:e8d8|ib5sb3:f7f5|15u7du:e4f5|1neinmy:d7d6|1yo6kfw:b2b4d2d4f1c4|1299pvl:g8f6|1b6oksm:f1d3|oowpbz:h7h6|wwnzlm:d2d4|19b266d:g7g5|1krhuqw:h2h4|yg8eeh:f8g7|1myb5f8:e4e5|1mcuuul:f6h5|1df6gv8:g2g4|1xpq9i:f1c4|ib3j8l:e7h4g8f6|19cdysy:g2g3|uhbmel:f4g3|17nxj81:e1g1|7nvrm:g3h2|1fcaui4:g1h1|1bprf1c:e4d5|1q816wy:g8f6|1edy0u9:f1b5|ni3qxi:c7c6|2qwiwp:d5c6|krtw63:b7c6|14virlh:b5c4|15mdykw:f6d5|osx1i:f1c4b1c3d2d4h2h4|4cibth:g5g4d7d6f8g7|1fx5i2c:h2h4e1g1d2d4c4f7b1c3f3e5|p08ojd:g7g5|1dy7175:g4f3d7d5d8e7|xnahzz:d1f3|1w8eel:d8f6d8e7b8c6|d72zku:e4e5b1c3c4f7|z1iwbp:f6e5|t7i5yf:c4f7d2d3|1a3ok2r:f6d4|1h9xtgs:g1h1|1b7v72v:d4c4|19g6aqm:f8h6|1i8hfbm:e8f7|t1r07c:d2d4|5s9nwz:f6d4|1q5cpx9:g4f3|1bamxep:d1f3c1f4|1vv4cmq:e8f7|89bsqg:e1g1|jrwx45:g4f3|1fak1sr:d1f3|1oajg7d:d8f6|1fhfiac:e1g1|10bq54h:c8g4|144zqrg:h2h3|jymput:h7h5|1j2ifow:h3g4|e3aeje:h5g4|1apkwdz:g5g4|127rrlk:f3e5b1c3c1f4|1gtf8sd:d8h4|1w1djm6:g2g3|1xpzmcb:d8h4|s4afs4:e1f1|12ctlip:g8h6f4f3g8f6b8c6|5c3ju6:d2d4|dq94qr:d7d6f4f3|1sdou06:h2h4e1g1d2d4|1t1tejz:h7h6|1r4xcgk:d2d4|nmk727:d7d6|13b7oro:b1c3d1d3|414p7v:c7c6|1ewatiw:h4g5|lglzw2:h6g5|11o2ke9:d7d6|in19qu:c2c3|189dg44:f1c4|spx30n:d7d6|7a08q1:g5g4|bdmfm:f3g5f3e5|suox65:h7h6g8f6|dbwqe4:g5f7|46dk60:e8f7|z5wgxk:d2d4f1c4b1c3d1g4|usjvrl:d7d5|1s6azbw:c1f4|qp3g12:d5e4|higq4w:g8f6|1vtks3f:g4f4|gdlkdh:f8d6|gzd4vl:d7d5|j0qxes:c4d5|1sul34m:f7g7|11xfqu5:g8f6d7d5d7d6h7h5b8c6f8g7d8e7f8e7|1mxf4es:f1c4d2d4e5g4|1ejsb5x:d7d5|y2835e:e4d5|1m7iy54:f8d6f8g7|12lj1a3:d2d4e1g1|1e3v3ym:f6h5|1lyzvt8:d7d5|1a7ca40:d2d4|19v2eeh:g8f6|dsyete:c1f4|1a2uqng:f6e4|190bmqe:b1d2|1r9hryc:d6e5|1lxktx2:f1c4|1tc6grv:h8h7|1e2qjbs:d2d4|hlcpe3:f8h6|1yq6t3c:b1c3|10wpqlq:d2d4|1rdgwij:f7f5|14im5ak:f1c4|1q71wzb:e4d5f3e5|1gjz7cd:f8d6e5e4|3ja0sx:d5e4|13hyfdd:f1c4|1iqc8a0:d8g5|1c4gj7j:f3e5|p9bq4p:b8c6|1pv9j49:f3e5|19ebr9b:f6e5d8e7|1yx42cb:d1h5|rz9ork:g7g6|1nu54r3:h5e5|13sbbe5:d8e7|1ud7ahc:e5h8|1d76e3k:e5f3|1vr9ot3:d7d5|12ncbiv:f1c4|zbohdu:f7f5|1la2o5z:f1c4|1e1a7pe:f6g6|117kw2x:e1g1|t1xzvb:e4f5f3e5f1c4c2c4g2g4d2d4b1c3b2b4|6zlroh:d8f6g8f6b8c6d8e7|zydk2u:d2d4e5c4|2g5nev:d7d6|xezxya:e5c4|ywfbhh:f5e4|1ax7609:f1e2d1h5c4e3|qxfm7a:g7g6|nldtzp:h5e2|11nmg9n:f5e4|1hgxhh:d2d3b1c3|13yz0ci:f5e4g8f6b7b5|1joqcmc:f3e5|1q2jbok:d8g5g8f6d7d5|bcl777:e5f7d2d4|14tvkpq:g5g2|rjuurk:h1f1|95if7z:d7d5|9w5i3a:f7h8|1m74pua:g8f6|105zxi6:f1c4|4qbutd:f5e4|jcr0yf:e5f7|1gjfuig:d8e7|wqjznr:f7h8|108bm1v:d7d5|pocg3o:g5g2|1l0m7dx:d2d4f1c4|1lk1n10:f8e7f7f5|u4f1xe:c8g4e5d4b8d7g8f6f7f5c8d7|tdatmf:d4e5|286mjh:b8d7|11jpung:f3d4c2c3d1d4f1c4|5sum5c:g8f6g7g6d6d5|1msexg3:b1c3|pd8ds:f8e7|1nxhxj7:f1e2|m32zye:e8g8|rmceqf:e1g1|1kvop28:c7c5|8hwekr:d4f3|7z7dco:b8c6|ua6xja:c8d7|u3lewf:f1c4b1c3|1f1mkt6:c7c6d7b6|1qpmnpv:c2c3e1g1b1c3f3g5|1t913rg:f8e7|qrjv67:d4e5|4dddh9:b1c3d4e5f1c4f3g5|5eqvqc:b8d7|12b84gj:f1c4f1e2g2g4|64l5w2:f8e7|7rga5d:c4f7d4e5f3g5e1g1|1kqt18g:e7e5|tthpv9:d6e5|1mn8bqz:c4f7|1b4aiw4:e8g8|13l2xbf:c4f7|1aqfbjh:f8f7|fqq8ct:g5e6|1ex2lc2:h7h6e8g8|1unqit2:f8e7|11bjg0t:e1g1|18ne7oe:c7c6|1j9v6o6:g8f6|2vfyz7:g1f3|ubjquh:d1e2|1hpix0i:c7c6|12qeju5:a2a4|17hqsve:e5d4|n4nkyd:f1c4d4e5b1c3|t24xb8:e5d4|1ftsjpo:f3g5|1hhfdkl:g8h6|1ftwmte:g5h7|1quif29:f6e4|hbqdo9:d1d5b1d2|14cc4yb:e4d5|10ipqsp:f5e4|1ne4qxz:f3g5|10cyuhw:d6d5|1vgu6dv:e5e6|8pu2t4:f8c5|32m1f:b1c3|1wzmccj:c2c3|1mhbss3:d7d6f6e4b8c6|e1k64o:e5f3e5f7e5d3e5c4|1vseb4v:f6e4|mouhx5:d2d4d1e2d2d3c2c4f1d3b1c3|p5ct46:d6d5e4f6|smfgih:f1d3|5q6k7i:f8e7b8c6f8d6|1ez5rtl:e1g1|pljp6y:b8c6e8g8|t23ppj:f1e1c2c4|55gs96:c8g4|erioj:e1g1|pe2bnw:f8e7|1c4t1ha:c6b4|40j8vl:e1g1|15o01f6:e8g8|zvmekf:c2c4|1bo1906:c8g4c7c6|r6l87i:e8f7|7ci6b8:f1c4d2d4|dsebcx:d1e2|3b10i2:d8e7|1nye66:b8c6|14enfp3:d2d4|ku8zwa:e5c6|17a5lwq:d7c6|9a16rg:b1c3d2d3|qm08a1:f8c5|1j2m9pt:f8c5|1ty9ik7:d1d4|t8g9my:e5d4f6e4d7d5|znciis:e4e5|p41s51:f6e4|11e8i44:d1e2d1d4f1b5|1ufy7rh:e4c5|16fud4:f3d4|fcp9t6:b8c6|1sqxr78:f1d3|1mt5d0l:b8c6d7d5|nv6klm:f3e5|nx1ul8:f8d6|4ppqcf:e1g1|wnd720:e8g8|5s4k29:c2c4|1bsx3ui:d6e5|10eelpf:c2c4f3e5g2g3b2b4f1e2d2d3c2c3d2d4f1c4b1c3f1b5|13n6r1e:g8f6|nee3yd:f3e5|p1xgm5:c6e5|1b2qnap:d2d4|1mgkmhs:g8f6|1tnptzf:d2d4d2d3|13wrtkg:e5d4|1fwvsm2:e4e5|1qr9te4:d7d5|pdwcff:b1d2|11qk4ak:f7f5|pdmvoh:e4f5|gpifcs:d7d5g8f6f7f5f8e7g8e7|1tx7pn1:d1a4f1b5|2ahxnw:c8d7g8f6f7f6|1g1dh6n:d2d3f1c4d2d4|192st0q:d7d5|12vwweh:b1d2|qsarxx:d2d4|y3dt0y:d7d6|1hnkv3d:d4d5|127i8ve:d5e4|12pzdku:f3e5|11igftc:d8d5|17dsqx5:d1a4|h625wo:f6e4|1bknk0y:d4d5|g1uyox:f8c5|1chtbiw:e5d4c6d4|1qf9r7q:f8e7g8f6f8c5h7h6c6d4d7d6f7f5|1m10qgd:d2d4|1pqm2i:e5d4|1rew7um:f1c4c2c3f1b5f3d4|142ac73:f8b4f8c5g8f6|urxfp8:c2c3|6an11z:d4c3|zp1f1t:b2c3e1g1|638p9h:b4a5|1qikjrq:e4e5|5tzpcs:f3g5e1g1|loya5r:g8h6|1lft8be:g5f7d1h5|t3b9ys:h6f7|1devfd0:c4f7|1eyyhli:e8f7|10ee6ua:d1h5|1wccsb1:g7g6|15aby3b:d4c3d7d5|1doak53:f1c4b1c3|43xb6e:g8f6|1jzagsp:b1c3|xplpn7:f8b4|126bkkz:f8b4d7d6|h9yagi:c3b2|1bzt876:c1b2|1rxrfso:g8f6|ol1naf:f3g5|1f2r1jy:e8g8|12yqdz6:f3d4|5ozwj8:e5d4|1g4qo5k:d1d4f1c4|1wkv9ms:e4e5e1g1f3g5|y1abjd:d7d6g8f6|1r0a9jc:c2c3|1a0hdkn:c8g4|19dftix:d2d4b1c3e1g1d2d3f3g5|1umcbom:e5d4d7d6|oe3dup:f6g4d7d5|1c6mqdy:f1c4|nr04mt:c8g4|1aapxii:e1g1|hop1if:c6e5|4dq1kc:f3e5|cxadt2:g4d1|n6ozhy:d8h4g8f6f8c5c6d4f8b4|srej5v:d4b5c1e3d4f3b1c3d4f5|3uperu:f8b4|1suvh0l:c1d2|gsswox:e4e5d4c6|1jhdwqx:c1e3d4c6d4b3|u0gl48:d8f6|ds6d5t:d4b5c2c3|mr9gvy:g8e7f6g6|pugrxf:d1d2d4c2f1b5|9rhnyx:d8f6|1fs8muq:d1d4|qmerdy:d7d6|8lezrh:f1d3|17al7z8:d7d5|ta1x8t:d4b5|1hls9ne:c5e3|c9epue:h4e4|1ull02u:f1e2|17p1ovj:e8d8|14eyu1i:e1g1|17aqiyb:b4d2|1bgtzdd:b7c6|1chx6u1:e4e5b1d2|1fsioao:f8b4|1ohu9oi:c6d8|5a8y8w:c5b4|h6ds7g:f8b4g7g6f7f5g8f6|18x83:c3d5|1a8dhio:g8f6|1basonj:d2d4|1res2qi:e5d4|9kfajo:c3d5|ziaccv:g2g3a2a3f3e5c3d5d2d4f1b5|84vfk0:d7d5|1nlioev:e4d5|gv4bhf:f6d5|fnp8bj:f1g2|m58rgk:d5c3|nc8cs0:b2c3|1o5ttzc:d7d6|6p57wf:h2h3|ya18kj:c6e5|16nybi1:d2d4|10zvs0y:e5g6e5c6|1uzv7tn:e4e5|1ibtk6u:f6g8|slg30l:f1c4|2p23se:f8b4|3imnrz:d1f3|1q5ohpu:f7f5|114zs53:d4d5|1aqxmpe:c6e5|80e5ut:f2f4|35u6xs:e5g6|5ypk67:e4e5|i10puk:f6g8|9ukk3a:f6e4|1gokcn8:c4f7c3e4|1xbj4t6:e5d4f8b4|stecpw:f3d4c3d5|pvqwjm:f8b4f6e4|1m451yt:d4c6|1j2oslt:b7c6|gvfui1:f1d3|1yrukqe:d7d5|1rsbzbv:e4d5|rjf6nb:e8g8|lgjokn:f6e4|kzhgw3:d1e2|gzll6a:f7f5|1m4hxzl:f3e5d4d5|1v3croj:d8e7|1wcqoc4:c6d4|1pkwd8a:f8c5a7a6c6d4f8b4|2y672j:e1g1|twsk50:e8g8|bs4fdn:f3e5|10v7znb:c6e5|fepefz:d2d4|1qzlf1w:c5d6|161pe4f:f2f4|19qq5je:e5c6|vulsnj:b5c6|1em47v7:b5e2f3e5f3d4e1g1b5a4|sq5i8m:b8c6|el8h0p:d8e7f8c5|pra2wi:f2f4|1siz11a:f8c5|1hdim3p:f3e5|r560yj:e8g8|8gqcem:e1g1|1eomt2z:e8g8|1irdgis:d4f3|195ysa4:e2f3|15v0m60:f8c5|12a0z33:e1g1|1r5tm9k:e8g8|5jwijb:d2d3|oidt7s:d7d6|dwqt7h:d7c6|1eilq81:f3e5|9zxu13:f6e4|1nc6vft:c3e4|1kwrj2r:d8d4|2mdnaa:e1g1|1orbwof:d4e5|zzh3d9:e1g1|17tlawe:e8g8|s0l7xp:d2d3c3d5b5c6|121j30u:b4c3d8e7d7d6|1rg36t:c3e2|1a276ya:d7d5|1k52qwk:f6d5|13mskgg:e4d5|4vsoj4:e5e4|uvmui6:b2c3|7bzd9g:d7d6d7d5|1ntoud3:f1e1|1qm45jd:c1g5c3e2|57f0o6:b4c3c6e7c8e6|13t0ee0:b2c3|1ctf0jk:d8e7|1ji5m1t:f3h4|1axf820:c7c6|xf3rex:b1c3e1g1d2d3c4f7d2d4b2b4c2c3|rs11t2:g8f6|stznru:g8f6|i2mzwx:c2c3d2d4b1c3d2d3|t2o5ey:f8c5|2rvnae:d7d6e8g8|1o0czr5:d2d3|1udgn4l:e1g1|14460hx:d2d3|am4h8g:g8f6f7f5|9eys1b:b1c3|1x104t2:d7d6|8zfpqh:c1g5|xx25dz:f3g5|1ooz3z4:f5f4|1ye9rf4:f8c5f8e7h7h6|ox3s7c:c2c3|rycnyj:g8f6|17vukq4:e4e5|re5xpp:f6e4|7i7m6m:c5b4c5b6b7b5d7d5|39t940:c2c3|1b4h079:b4c5b4e7b4f8b4a5b4d6|18bmv5w:d2d4|14hspaj:e5d4|1nl1vxl:e1g1c3d4|vjdzi2:d7d6|hx7t2r:c3d4|5aivsh:c5b6|1qbj0sj:a2a4c1b2b4b5|1l6y4ak:c6a5|115lj27:f3e5|1fav4wv:d8g5g8h6|u6i0tk:d1f3c4f7|upcj6f:g5e5|1sa8h21:f3f7|azifrb:e8d8|113l80c:d2d4|1hrsms1:d7d6|l9qdnu:c1h6|vs26g0:d6e5|haydji:a7a6|10g9i1v:b1c3|1ducohc:e8e7|jo0smv:d1h5|1hu98uw:d2d4|z16xf3:c6a5|dj07jd:c5b4|1r1aaky:c1d2|9o5ll0:d2d4e1g1|1lsy3pn:e5d4d7d6g8f6b7b5|zqwlnt:e1g1|1ii5fei:d7d6d4c3d4d3b7b5g8e7|1qmzj93:c3d4d1b3|1n43mz9:a5b6|23kwxt:d7d6g8f6|hdhnw0:d2d4|1w1ju5v:c8g4a5b6c8d7|16f9fsa:d2d4|5b2pwx:e5d4e8g8|cwt8sc:d1b3|xyuqcj:d8f6|14atzfa:d1b3c1g5|1xiezcn:d8d7|l82ctk:d4e5|148oycy:d6e5|1amtbze:f3e5|l5om42:g8f6d8e7d7d6|1g71095:b2b4d2d4d2d3|9ynhm1:d2d4|o7atp4:c5b6|4ka5w1:d4d5c1g5e1g1|fbgriw:c6b8|ielest:d5d6|1uf0qvn:d2d4|1ithjxa:e5d4|1co7u6y:c3d4|1xp0e7s:c5b6|14lrvf6:d7d6|1xulk2b:a2a4|160pqro:a7a6|1lguqnl:h2h3|1oz4fik:g8f6|1lltm60:e5d4|12lqzs8:e4e5b2b4c3d4e1g1|16ewqpd:f6e4d7d5|1oj50se:c4d5|1ob4eb1:e4f2|11n0s79:e1f2|1801jm9:d4c3|1klm44e:d7d6a7a6d7d5|17k21i1:b1d2b2b4e1g1|bnb8ag:e8g8a7a6|1p7hlnb:e1g1|jpvf1k:h7h6d7d6e8g8a7a5|mmldbr:c2c3|1trdpbv:c2c3|iticsq:a7a5a7a6c5b6e8g8h7h6|1l4wiql:a2a4f1e1|1x2fyo:c5a7e8g8|a59qfs:c5a7|iydshj:f1e1b1d2|16gxkx3:c2c3|low7b2:d7d5|4j3pxt:f1e1a2a4|7lgop0:a7a6|w6fcs7:c4b3|56suok:c5a7|1fdjobo:a7a5|uknh0d:c2c3|1vzbulg:c4b5|rsym5v:f6e4|1hnvlk4:c3d4|mo3cey:c5b4|ti2kfy:c5b4|1flth9p:b1c3e1f1c1d2|18qgrzu:f6e4|vqojqe:e1g1|1jnsr8j:e4c3b4c3|9beaxi:c5d4e5d4|g7t39m:f3d4|n3yit0:c6d4|b8lh50:c1g5|1r40ck1:d7d6h7h6|4unjza:f2f4|jy9p9l:d8e7|2k2me:f6e4|1y5er9a:d2b4|1o0t2kw:c6b4|15xqo0c:g5h4|1stdvkz:g7g5|fpemxw:d7d5|32yeux:e1g1|1wne5t6:d7d6|hzat35:f6e4d7d6f8c5f8e7|15uuomv:f1e1b1c3|1mmnnju:d7d5|1n08jbz:c4d5b1c3|lvndux:d8d5|ftvn99:b1c3|14rkylo:d5a5|p9w54i:c4b5|2spmhv:f6e4|1bezma:e4e5|1myvzlj:d7d5f6g4|m9mrqu:e5f6|3sygik:d5c4|1jagzyk:f1e1|mfz25:c8e6|inaxoo:f3d4|1og6msu:f8c5|iwxnil:d4c6|dj8hyh:c5f2|vimqfo:c2c3|1fwzg26:d7d5f6e4f8c5|1n4rit:e4d5|51ppud:f6d5c6d4c6b4b7b5c6a5|qq1mr1:g5f7d2d4|18ea3z1:e8f7|1q6fzsv:d1f3|lgoxbs:f7e6|7gsgan:b1c3|1ylfdgs:c6b4|bj5qbm:c2c3|19natxj:b7b5|h2c62w:c4f1|24wi0n:f6d5|1p4hder:g5e4|1t46lsw:f8b4|gs97zh:c4f7g5f7|ktczth:c5f2|436rc5:e1f2|gykaal:f6e4|dnatq5:f2e3|1x5qz0d:e8e7|17vjgiq:d2d4|sk65gq:c4f1|1d11ibl:h7h6|dsp9ic:g5f7|1kk4wc:c4b5d2d3|lw04oj:c7c6|1uklpxi:d5c6|ujg5ma:b7c6|1suci2s:b5e2d1f3|ott4er:c6b5a8b8d8c7|4tiof3:h7h6|1be8yfe:g5f3|1vgoagd:e5e4|14n59yc:d1e2|e541s3:a5c4|12aff2b:h7h6|137rz1u:f8b4g7g5a7a5g8e7g7g6f8e7f7f6c6a5c6b8b7b6d7d5d8e7c6d4d7d6f7f5g8f6f8c5a7a6|1k3l6bl:c2c3|7ahm7e:b4a5|hmmbt7:b5c6|1i71p7b:d7c6|10ew3zz:b1c3|17n0vxo:g7g6|1mgqt5p:d2d4c2c3|1xyhacu:e5d4|1pa3l2a:f3d4|1kv220k:f8g7|12sl57v:c1e3|1p2ochy:g8e7|2yznfr:b1c3|dolsk0:e8g8|1kze0cv:d1d2|kujsuu:d7d5|vgq8ie:f7f5a7a6|lpww75:f3e5|rrhxox:d8g5|bqywya:e1g1e5c6|1wj8drp:f3d4|1edloi7:e5d4|1ehreff:e1g1|1bdb52s:g8e7|1ekbve7:d2d4|pjzxzk:e5d4c8d7|1n2pgmw:e1g1|18o0vn:b1c3c2c4|1xt4hca:g8f6|rki5op:b5c6e1g1|1cmfo3d:b1c3b5c6e4f5d2d4|1ojypti:f5e4|n9op66:c3e4|198hmn4:d7d5f8e7g8f6|1dauk9l:f3e5|1rpt53t:d5e4|5ipnc5:e5c6|15k535n:d8g5d8d5|19bk6hp:e1g1d2d3d2d4f3e5|1gfzvi:f8c5f6g4d7d6f6e4|eocpq7:c2c3|8y9abk:e8g8|12bphgf:d2d4|n5ekw6:c5b6|1mn9vuv:c2c3e1g1b2b4|1ng6two:d8e7c5b6f7f5d7d5|1akhz3k:c6d4|x6vgz5:b2b4|joq78z:c1g5|1fgphxo:d7d6f8c5c6e7|11l0auz:b5c6c2c4|10eyott:c1e3|1k1xyct:f3e5|jtngpf:c7c6|1kqu2r2:e5d4|nxgtk2:e1g1|nwpi91:d2d4|g2thx2:c8d7f6d7|cs08kb:b1c3|1wjdbh6:f8e7e5d4|j6o017:c1g5b5c6f1e1|ywtf92:e8g8|kly1vi:d2d4|1ijdpop:e4d6f8e7a7a6|1j43x5k:b5c6b5a4d4e5|y8j0ji:d7c6|1wp80cs:d4e5|ka79sk:d6f5d6e4|74s7ur:d1d8|1yeij0k:e8d8|17hgoti:d1e2d4e5|1b52otv:e4d6d7d5|56rikq:b5c6|1t775yo:b7c6|bnhcwm:d4e5|1yux5iu:d6f5d6b7|pe5ajd:b5c6b5a4|1t84eqz:d7c6b7c6|17c1k6l:d2d4b1c3e1g1|1s12q8u:e5d4|1xqjrka:d1d4|tgen6i:d8d4|171egep:f3d4|534nos:f8d6c8d7|1s41z1m:f7f6|1u3h1vr:d2d3|r2agwe:c8g4d8d6f7f6f8d6|y7r2zd:h2h3|1cmk3me:h7h5|y3tvpk:c6d4f8b4b7b5f8c5g8e7g7g6f7f5d7d6g8f6|105dv8x:a4b3|qfi674:f8c5c6a5d7d6|1kfd1ad:b3f7|1m55qyp:e4f5|s8yn3h:b1c3c2c4e1g1a4c6c2c3|19kckj5:d2d4|103otm0:c6d4|15hof4y:f3d4|tg9nb2:e5d4|e98sr8:d1d4|uchdn8:c7c5|1k8asy6:c8d7|1i74uur:c2c3|p7db1g:g8f6|181qhcx:d2d4|1muwsxa:f8e7|1kq45gr:b1d2|1mczvym:e8g8|rsb7sd:b7c6|rzqd05:d2d4|zwr8p2:f7f6|12s60g6:f7f5c8d7|vkr78x:e4f5|5kd0hh:c8f5|dh8hxt:e1g1|19tsv8b:d2d4|dk8i7s:g8e7|lq7axf:b5a4|781lx2:d7d6|kdep3l:d2d4|gjzsau:c8d7|12axe8l:d2d3a4c6c2c3d2d4b1c3d1e2e1g1|ec82pg:d7d6|tiq92v:c2c4|1xi5i6e:b7b5f8e7|1254hcx:a4b3|suon74:f8e7|mc5w1p:d2d4|69dfhm:d7d6|7rm3i9:c2c3|1lghhco:c8g4|1cisfa:g7g6d7d5b7b5f8c5d7d6f6e4f8e7|ec7xzt:a4b3|12md9fc:d7d6c8b7f8c5f8e7|lp9mvh:a2a4|c6o3xz:f3g5|mubvos:d6d5|1fvir9h:e4d5|16ccnhb:c6d4|1uznoft:a4c6|1hchv4f:b7c6|8txi9n:d2d4|1dctm3w:f6e4c8g4|aft3au:f1e1|orfe6n:f7f5|1mr3was:d1e2d2d4b1c3f1e1|9x3an5:b7b5e5d4f8e7|15ygsd6:a4b3f3e5d4d5|nrgbex:d7d5|xqw1ry:d4e5a2a4c2c4|3360tf:c6d4|1tk66i4:c8e6c6e7|kj9kfp:d7d5|1rio2hy:f1e1|3lrun3:b7b5|8qy4n6:a4b3|1bihqpd:d7d5|1ggb361:d2d4d2d3b1c3a4c6d1e2f1e1|z97ceo:e5d4|1ts6y3c:e4e5|z8gmgh:f6e4|w7zckm:c2c3|oqqiwh:d4c3|g6ghki:b7b5|1ie3rsz:a4b3|1155s1y:e8g8d7d6|1es2wgh:e1g1|q0rov9:c2c3|1yw0yb2:d7d5|z5n1j0:d7d6b7b5|wb2s2d:a4b3|v7j2so:e8g8d7d6c8b7|1aorliv:c2c3d2d4|gpqib4:c6a5e8g8|1rmfokn:a2a4c2c3d2d3|1sf1dra:c6d4|19vlncw:d7d5|12k7f8y:d7d6|swzc4f:d1d3e2e4e2e3c1f4b1c3c1g5f2f4g2g4g1f3c2c4|12ak0fg:d5e4|1y2r54q:b1c3f2f3c1e3f1c4|1ctcmp:g8f6e7e5f7f5c7c5c8f5|6cqm5c:f2f3c1e3c1g5|1efnu1b:e4f3c7c5e7e5a7a6b8c6e4e3c7c6c8f5e7e6|mj9hhj:g1f3d1f3|179tij9:g7g6e7e6c8f5d8d6c7c5b8c6b7b6b8d7c8g4c7c6|1hkrf6k:f1c4|bns4vp:f8g7|1n0xy9w:e1g1h2h4f3e5|1m7h94x:e8g8|1f82ie8:g1h1d1e1|13ijs4u:f1d3c1g5|1pev2d:f8e7|1vd3uqi:f1d3|1j465vh:b8c6|ipajnw:e1g1|ezq54p:c6d4|18kbmww:f3e5|4dd337:e7e6|1aiqrds:g2g4|at87f9:f5e4|s1vzdw:h2h3|bywah5:g4f3|1wjbmmf:d1f3|1jw55s5:c7c6|1g7gk00:f3f2c1e3g2g4|1nr6yfs:f3e4|4msu6m:d4e5c3e4g1e2d1h5c1e3|c7mbc0:f2f3|yaxpqn:g8f6|kygedm:f1c4|mdfxwp:c8f5|z311ae:g5f6|kzvgra:e7f6|v1kfec:g2g4|76qe3n:f5g6|q7b4ag:d1e2|qrn037:f8b4|5ueg3o:e2b5|5xff3w:g8f6|uqbklc:c7c5|mq82it:d4c5e2e4|bl1vry:d5e4|lc6x86:e7e6c8f5c8g4c7c5e7e5h7h5g8f6|1hkm366:d7d5|12dkpzg:c8g4|1a7kvc5:f1d3|rk889o:e7e6g7g6|1rxwo25:c1f4|pzpxjc:c8f5f6e4c7c5b8d7|13gm59z:g5f6|11fsau9:g7f6|ewu3hx:e2e4|zmthbg:d5e4|dwhqp8:d4d5|13xthe1:f2f3g5f6|1h0821t:g1f3|mofxlq:g7g6|18lgggh:c1f4g2g3c2c4c1g5e2e3|g4s0sa:c7c5|rmnf69:e2e3|11fdpqs:d8b6b8c6|qgbu9f:b1c3|5wqvi8:c8f5c8g4c7c5b8c6c7c6g8f6e7e6|169k4al:c2c4|4me09c:e7e6|jbf6j9:b1c3|1ijwcwg:c7c6b8c6|1deaxxx:g2g3e2e3|126j1kg:c5d4|1r9f52u:f1g2|1rbyx23:c1g5|gr6z6s:h7h6|1h0wkkf:g5h4|19vzs5e:d8b6|12kuojr:b1d2|1lolrim:e7e6|qkjdtz:c2c3|ajxiy6:c7c5|x171gt:c2c3|1pk6mn8:c5d4|1qe12bo:c3d4|dpdni:d8a5|1w6yvjr:c1f4|1ci5c4c:g8f6|1cpa90s:c7c6|1tmyf8n:f1g2|1y3llmk:c8g4|1n5zdod:d2d4|1il5beo:e7e6b8d7|1383ml8:b7b5c7c6e7e6|11ti7dq:e7e6f6e4g7g6|1f5kny8:b8c6|17q0dfn:c2c3|1k9edsd:b1d2|1wssyei:f8d6f8e7|hqo5gf:f1d3|k7s6vr:f1d3|ybznxq:f8e7|poo41t:c2c3|18641d6:b8d7|1jojp3p:e2e3|17mzown:e2e3|1oe2xvg:c8f5g7g6e7e6|1yi0lal:f1d3|1rav5ys:f8g7|1ggwe3v:f1d3b2b3|lzad5e:c7c5|1xugg3v:c1b2|15dh15i:b8c6|vezndl:f1d3b1d2|f1cadm:b7b6c7c5|ozh59z:f1d3|10rrree:c8b7|jnnnc6:c7c5f8e7|18uav6b:b2b3c2c4|s9mxgw:f8e7|ra1x93:c1b2|1ojt82e:e8g8|3d137h:b1d2|1r6v4nc:d7d5|1yinygb:f1d3|1u0s2gq:d7d5|1w6obdj:c2c3b2b3|y2oawo:g8f6|16dqo43:b1d2|1p03j92:e7e6|1omc8cr:b2b3|w5o5es:b8c6|j94m3j:e1g1|r604vs:f8d6f8e7|2rbmsl:c1b2|t1rpnw:e8g8|1lbw6kl:c1b2|9mvcuk:e8g8|1us843e:f8d6|gxqlkl:e1g1|1o25wli:e8g8|1hp3jjr:b2b3|emvup8:b8d7|nu8vl5:c1b2|lkxw1k:c7c6|4cc6d:b1d2|octtpw:c7c5c8f5g8f6b7b5b8c6e7e5c7c6d5c4e7e6|168ql5t:d4c5c4d5g1f3|1sok56l:d5d4|1fifffp:g8f6|1uege9e:e2e4|195wko7:f6e4|mqbvsd:d4c5|118sba5:d8a5|13ni1uh:c4d5b1c3d1b3|1w6zh8t:f5b1|oyrakb:d1a4|1v8sqr2:c7c6|i5xi3b:d5c6|1bjee4p:b8c6|1uwuwwu:e7e6|1obfp4r:g1f3d1b3|jkghfp:c4d5|bp6yp5:c7c6|9kqikj:b1c3c4d5g1f3|ovkdgc:d5c4e7e6e7e5|1hspac9:g1f3|d5kg0e:g8f6|1l0fuln:a2a3c4d5c1g5|sx4smr:d8d5|1th7v87:e2e3|1o6e6co:e7e5|feuzwt:b1c3|2gpmvs:f8b4|1vhwspj:c1d2|b5vk6c:b4c3|199l6e2:d2c3|n2nkt8:e5d4|16q3u3u:g1e2|4fj5jy:g1f3|vjopge:e7e5c8g4|1hdbkwf:d1a4|1569rz9:g8f6|zbrxut:d4e5|yylffl:d5d4|htk8ra:g1f3e2e3e2e4|otdoej:b8c6c7c5|1j4n07a:b1d2g2g3|wygfbh:d8e7f7f6c8g4|1r4m6y:h2h3|138w2m3:g4f3|13s7rjp:d2f3|1expu2j:f8b4|1wsrohk:c1d2|1mbr685:d8e7|1dnpskn:f8b4|1gy0zvy:c1d2|oyooal:d4e3|en25ul:c8e6c8f5c8g4|15qmy7z:b1c3e2e4c4d5g1f3|1prv2ag:d5c4e7e5g8f6|198a1fj:c6d5|6hrqb:b1c3|now94s:g8f6|ptm6v3:f2f3g1f3|140d5my:e2e4|1i0nwhh:e2e4|b7un6i:g8f6e7e6|1l6528f:c1g5b1d2g2g3e2e3c4d5b1c3d1c2|1z0okv2:d5c4c8g4|r1tnha:f1g2|1x2i5nv:g7g6|1mwycz3:f1g2|y0tevo:e7e6|17semep:e1g1|11ewfnb:e1g1|t16nnc:c8g4c8f5e7e6|18njvv3:c4d5b1c3|1l8yv6z:c6d5|17hzj19:b1c3d1b3|1th31fm:e7e6|1ktlp63:f3e5|1n1b0zq:f6d7|mu1z7i:d8c8|1qnp3bh:c1d2|1ahxnxa:e7e6|1rp63j7:b1a3|ej1huw:e7e6|acdbcj:c6d5|le1xms:b8c6|vuij9z:c1f4|1qfg3ck:c8f5|1kmbnl5:b1c3|1n2fw6x:e2e3|jlfz9o:e7e6|4xih2x:d1b3|jpap4a:f8b4|gq4pgy:d5c4a7a6g7g6d8b6e7e6|m73jkk:e2e3e2e4a2a4|15xvafl:e2e3c4c5|16x9808:c8f5|19npcb1:b7b5|1c27ajy:e4e5|7clbhj:b8a6e7e6c8g4c8f5|9el9jw:f3h4f3e5e2e3|thyrxn:b8d7b8a6e7e6|q6428s:e5c4|1w47cuy:d8c7|15wp46j:g2g3|1m32epc:e7e5|1047f8k:e2e4|vi1aqa:f2f3|1h77d6t:f8b4|1bbbkby:e2e4|2toe6b:b8a6e7e6|tfx3q2:f1c4|u4k0om:f8b4|ccwxcz:e1g1|1i85jb0:e8g8|okdt1u:d1a4e2e4e2e3g1f3|1gtgrt3:g8f6b7b5e7e5b8c6c7c5f7f5|xrcylg:f1c4|ibfv0g:d4d5|l6ioa3:b7b5g8f6|1sdla9s:b1c3|63v5x1:b7b5|4jdqzf:e7e5g8f6|5yzreg:f1c4|1y8v2gc:e5d4|13hvvbw:d1b3|11gm3lr:d8e7|742gs8:a2a3g1f3e1f1b1d2|1wf27rr:a7a6b8d7c7c5e7e6b7b5g8f6|149w5uu:e2e4e2e3|nodcb9:c8g4b7b5|c5ozs8:f1c4|1j0bzms:e7e6|8id9tp:d4d5|1kc5lu:d1a4b1c3e2e3|8sko89:c7c6|h29ory:a4c4|10c9ep0:e7e6|1083w59:c4c2g2g3|1dts0eb:g1f3b1c3|1ss0p5q:g8f6c7c6c7c5|1qx5mln:b1c3c1g5e2e3g2g3|s6o1ha:d5c4b8c6b8d7f8e7f8b4c7c5c7c6|zz5wb4:e2e4c1g5e2e3|vnto3b:a7a6c7c5|mfp2ga:e2e4|it33fm:d4d5|ry05ud:e7e6|2o6xbc:e2e4|trs579:e6d5|qamu2t:e4e5|1nd58nt:c8g4g7g6c8e6e7e6|v2xooa:f1c4|1fdfzmm:c7c5a7a6f8e7|q8280h:e1g1d1e2|134uuqa:b8c6c5d4a7a6|hys6fe:a7a6|7hh46l:d4c5|sm2z73:f8c5|2xqa29:e1g1|7zj3f6:b8c6|1qw8oq5:b1c3|1cqweq6:b7b5|6np8qv:c4b3|1tq2alg:c8b7|mckudt:e1g1|10gpext:e1g1|42e8si:a7a6e8g8|1pveilj:b1c3|1nd5g1h:b1c3a2a4e3e4d4c5d1e2|1xrijwy:c7c5|12pqu8w:e2e3|1ssl5tb:g8f6|1y0aexw:a7a6|1o39lux:a2a4|c9kzw4:c7c5|v1t0j6:f1c4|e603vq:e7e6|a5g5m5:g1f3|cmn5qf:f8c5|ch5mhi:b7b5|15ckp5v:c4b3|1j4d7he:b8c6c8b7|1rs42u9:d1c2b1c3e2e3|4fa93e:d5c4|1jfqwt6:c2c4|ec9mey:g8f6|11f3bgw:h7h6c7c6d5c4f8b4|8qqc19:b1d2|1un4j0g:b8d7|1o4j7kx:e2e3|1btazx9:b1d2b1c3|1s9dhj4:b8d7g7g6f6e4|56xqzd:f1d3|1q9v9og:c6c5|ok5lm4:c7c6c7c5b7b6f8e7|ujpgp3:f1d3|510yi6:f7f5|1g8g3hr:c4d5|9gmyj7:e6d5|1g59vlh:c1g5g2g3|1c9xu3y:d1a4|buis8d:c7c6|1mlau9c:a4c4|1m3wd5o:f8e7a7a6c7c6c7c5g8f6|9wzznf:e2e4g1f3|104kjg8:d5e4|utf0ny:f2f3|q9i2qf:g1f3e2e3e2e4|t6cllo:d5c4g8f6|mi4hmi:a2a4e2e3g2g3c1g5|4ty7n9:f8b4|1kda2j2:e2e3|8cb8wx:b7b5b4c3|16o4see:c1d2|1wj0jlp:a7a5d8b6d8e7|xwft3n:b7b5|zltuja:a2a4|pq8c7f:f8b4|4hup5q:f7f5g8f6|191evnz:g2g4|rlni3o:d5e4|usfih6:f2f3c3e4|w0zwkc:f8b4|17moztf:e4c3c1d2|15osncw:d8d4|t7whc6:d2b4|1gwpxeo:d4e4|xao4eu:f1e2|1pfbdb1:c6c5|10t6gur:b2c3|13n18vj:b7b5|ihyha4:a4b5|1foikg0:c6b5|2fufsx:f7f6|1adi93x:c4d5e2e3|9f7tnl:e6d5c5d4|1jq628r:g1f3e2e4d4c5|1ntmnn4:b8c6|1mpkb3r:c1g5d4c5g2g3|8n0aaw:f8e7|cunpqv:g5e7|frl0y7:g8e7|dqlbo1:c4d5|mvpyhd:e6d5|1sbkj3r:b1c3|d4ljio:a7a6|dyq6ut:f1e2|xoe8jm:b8c6|l72u6n:d5d4|ukjhaw:c3a4|8as8w9:b7b5|1fhwzcs:g8f6|1v6mjad:g1f3|1u9c7au:b8c6|1st6aos:g8f6|1xiisda:e7e6|1xn9rl1:d2d4|1jkvxic:d7d5|1me4n61:c4d5a2a3f1d3|nwudyp:e6d5|yuhlrb:d5d4|f1o5ww:c3a4|44qi0r:b7b5|1s3n2tn:d1d4|18cc00v:b8c6|qzukpc:d4d1|1gxcimv:e6d5|1d763vf:d1d5|1jfy00f:c8e6|1e1xdsg:g8f6c5c4|17ltogv:f1g2|1nxawqs:c5d4c8g4f8e7|57tyow:f3d4|wvh2u2:f8c5|1jid2gb:e2e4|l53ucc:b8c6|kguqor:f1g2|1q01sw:g8f6|79mtu7:e1g1|1f0mux4:f8e7|15wnid1:b1c3|7dzepm:e8g8|1gwix7t:e1g1|bocjls:c7c5d7d5f8b4|1gyoyzt:g1f3|49qynv:c4d5e2e3c1g5|zk3uun:e6d5f6d5c5d4|5zctw9:g2g3|txtiei:b8c6|hm3n8p:c4d5e2e3c1f4g1f3c1g5|456j3z:b1c3b2b3|1a8gvjs:f8d6c8b7|zpskmr:c4d5f1d3|1d07e9z:e6d5|1oiur4:f8e7|q17yir:c4d5|s5tqmx:e6d5|3yp6sx:f1d3|mhq3ai:e8g8|1exe5bn:g1f3|3z0ege:c7c6|po3clb:e6d5|atdv43:c1g5|shcgcs:f8e7|153wh33:e2e3|1ym5am5:e6d5f6d5|bu7iuv:c1g5|17u6k1u:f8e7c7c6|t065wt:e2e3|1j3j6di:h7h6e8g8|1jvl4k9:g5h4|1wua9oe:c8g4|xntg9n:f1d3|1gxyxjm:b8d7|s2mxgn:d1c2|5g4mhu:f8e8|yd0ss5:e2e3d1c2|1ag9kri:f8e7|mxpy6t:c4d5c1g5|ojhskt:e6d5|818o57:c1g5c1f4|sz20no:c7c6|nbar51:e2e3|1gmkya8:f8e7|1vnxd28:f8e7|1vuvahx:e2e3|tcbsru:b8d7e8g8|4vvwd9:f1d3|yoczgn:f1d3|1s9x12u:h7h6|tnky1r:d1c2f1d3|1iyx4xo:e8g8d7f8|1mjr2gf:f1d3|1xobx8u:b8d7|qkxnxl:g1e2|vq41h0:e8g8|ouvkhl:c1f4c1g5e2e3|18tg99m:e8g8|thi7en:e2e3|vudl06:c7c5b7b6c7c6b8d7|1bxnxh:d4c5|1gg8qg5:e7c5|3l0cgj:d1c2|vn3fdi:b8c6|1aw27ps:g8f6|17450pr:c4c5|1v89l70:h7h6c7c6|y9e7tz:g5h4|bxhr0m:d5c4|1b28szc:e8g8c7c6h7h6|3y7bv1:d1c2e2e3|hxq3ow:e8g8|913bhp:d1a4c1g5|synb3q:b8d7d5c4|1y8bitd:e2e3|c2dwic:c7c5|1560czy:c5d4|4nw6qw:e3d4|518j6k:f8d6|k8yvqw:f8d6|865rbp:e1g1|mqrrqe:e8g8|8ciz9h:d1e2|2rfn4:d8e7|cqdhvs:g8f6|l7rctv:b1c3|r63q2u:e7e6|9g9rbl:g2g3e2e4e2e3|t0divm:b8c6|j09u3p:f1g2|1ehbxtd:d1d4|1jga3yh:e6d5|9ac1c5:e2e4|1qjb5cc:d5e4|1mgyj70:d4d8|rdz6pk:d5c3|11rqc0m:b2c3|1gv3eoo:c5d4|1u19eke:c3d4|iyrvu8:f8b4|tuskyb:e2e4|4ghldc:d5c3|19t32la:b2c3|1sqlcli:c7c5|1a5e5n:g1f3|afnow8:b8c6|1glcb3v:f1d3|ik59en:c1g5e2e3|19qokd6:h7h6d5c4b8d7f8e7|1herm6d:g5h4g5f6|1i1qynj:d8f6|bhhi83:d1b3|gewg9a:e2e4|1vm40in:b7b5|1jo7ri:e4e5|19ddwi5:h7h6|35zzv8:g5h4|zojql9:g7g5|8ygmwt:e2e3g1f3|1srp6qk:e7e6g7g6|sen1n5:g1f3|1f94ite:a7a6b8d7f6e4f8d6|p5s24d:c2c4|evvi7a:c7c6e7e6|1jka2s9:c1b2|kl1w1c:e8g8|17bccm5:d2d4|9i981i:b8d7|1mbnayb:b2b3f3e5d1c2f1d3|nde6ye:f8d6|16nuzbf:c1b2|1xt0t7o:e8g8|bxxeqz:f1e2f1d3|1lv7daq:b7b6f8d6|1t9dww9:b2b3|wc757u:c8b7|1jyklcb:b2b3e3e4g2g4|4kf6vo:e8g8|1izx2rf:c1b2|1fcez3o:d5e4|12iqs7o:c3e4|1cnycvq:f6e4|10i3slt:f1d3|1xsrs9c:f7f5|13q904a:f8e7f8d6d5c4f8b4|pdr5ev:d1c2|l3lprb:f1d3|zfcbgu:f8e8d8e7|191ob9u:g8f6|1xm35x:f1d3|18q4p1w:d5c4|1f9vlks:d3c4|1t2pys4:b7b5|adxa4n:c4d3|1i6ppns:b8d7|129h8a6:d3c4|1o5aqwu:b7b5|6ap0nl:c4d3|1lpd30u:f8d6b5b4c8b7a7a6|16nbp14:f8e7|15xme0h:f1d3|jqp034:d5c4|etdeko:d3c4|1dwshyw:b7b5|s1p9sx:c4d3|q4owce:c6c5|1bnp04a:c7c5b8d7f8e7c7c6|mg144j:c4d5g1f3|nk5fdb:d8b6|1ctbetq:c5d4|12mho9c:d1d4f3d4|11pn9yw:e6e5|14nijm3:d4b5|11ugydi:a7a6|shh0r7:d1a4|17mgngp:g1f3e2e3|32r2mz:e2e4a1c1e2e3|6a0vay:c7c6f8b4|1bsdt89:a2a3g1f3|1ocme90:d8a5|74qj7:g5d2|pmjchm:d8a5|1p6n3xl:c4d5f3d2g5f6|dwg60k:f8b4d5c4|du3cdz:d1c2|1ndq0t2:e8g8|1ob9gt:f6d5|s5w351:g1f3e2e3g5f6|5pv8h3:e2e3|1ogn7cu:d5c4b8d7|1axvx2m:f1c4|1tin6jn:f8e7|1fn6fkw:e2e4|dctfdq:f8e7|1uque55:e2e3|wii370:e8g8|pl62ni:f6e4e8g8h7h6b8d7|1rvnub7:g5h4g5f6|k94m3m:e8g8|wfjmer:a1c1e2e3|pakezg:d5c4|1xnbulv:a1c1g1f3|1ctklx4:h7h6b8d7|14sfv7v:g5f6g5h4|y8xcpx:e7f6|efyvur:e2e3|1n4m72a:e8g8|suw05z:a1c1|1vdanqg:c7c6|ps099j:b1c3g2g3a2a3c1f4e2e3|ytttai:d7d5c8b7f8b4|4os5up:c4d5|m1x52h:e6d5|1l759jb:c1g5|1snhcew:f8e7|1jjce55:e2e3|lb0370:e8g8|1ilgyz5:f1d3|1jif9fq:c8b7|ozzlf7:a1c1|hv0dzw:h7h6|3ruydf:g5h4|e4c502:f6e4b7b6|1ueenei:f6e4|mpcx1l:h4e7|1fptro7:d8e7|dc4qdd:g5h4|131dr7s:e8g8|3qojnl:g1f3|16i189j:c4d5|ridf6b:e6d5f6d5|w9qwv5:f1d3d1b3d1c2a1c1|1cljr5i:c7c6|u847e4:c7c5c7c6a7a6|1clvuf7:a2a3a1d1|c7x4h:c4d5|1ihts7x:e6d5|1mt8ys2:a7a6|1upxerb:c4d5|19a550q:b7b6a7a6c7c6h7h6|1kc9yyf:c4d5|h0ds2n:e6d5|1f2y0b3:c4c5c4d5|1a5tt5y:c7c6|v1jsqh:g1f3|p6914q:e8g8|m670yt:g5h4|1v5cbew:c7c5|jpd4ld:a2a3d1c2f1d3|iryimg:a7a6|1rhvy62:a7a6f6e4|46uel2:h7h6d5c4|odsqm7:g1f3|12g93e9:a1c1|1q6pafu:e8g8|16m7u6e:d7d5f8g7|ih1pg4:d7d5f8g7|oycpgt:f1g2|yj9txe:d7d5e8g8|1eswu5p:c4d5g1f3|1nos195:f6d5|1ox2kvv:f1g2|g0p3ag:f8g7|islfol:d2d4|13puz1f:g1f3e2e4|w54mbv:f1g2|1pvfmmw:f8g7|hyvqk0:d5b6|1ddaocr:g1e2|1hqd1vb:g2g3b1c3b2b4|3o0cvq:e8g8d7d6c7c5|1bs4ocf:f1g2|1upw138:d7d5c7c6d7d6|19mg6yr:c4d5e1g1|ps427z:f6d5|7kywbx:e1g1|ho16t6:e8g8d7d5d7d6|gsafej:g2g3e2e3|16w2ufo:d7d5|1rddsub:c4d5|1e1kb0h:f6d5|1d89l3p:f1g2|tthlqi:c7c5|ppvg9p:e1g1|wswrbi:c7c5d5b6|cfnmu1:d4c5|g1ple:f8g7|4h599b:f1g2|91yf6s:e8g8|9qcm81:e1g1|1i6gs9u:d7d5|1a7ovo1:c2c4|psazj0:d5c4b8c6c7c6|ounwwp:e1g1|137ntai:d7d5|1m2qwzx:c4d5|1gk79v7:c6d5|1nn1klt:b1c3f3e5|1u0i5km:b8c6f6e4|m1ctna:b8c6e7e6c8f5f6g4|n67ojq:e8g8|4iuyvv:g2g4c1g5f2f3h2h4d1b3c1f4c4d5g1f3e2e3|zcjmc0:f6e4|4brald:c3e4|1q3c45x:d5e4|1vvs5ax:d1d2|1i8p8a4:c7c5|pnhzeo:c7c5|ls5li1:c4d5|1xakobx:f6d5|mxxzxn:c3a4|1l5whpu:f8g7|1iwl517:e2e3a1c1|uoq7xw:e8g8|1r7nxml:a1c1c4d5|1fglx1q:c7c5|g6woct:d4c5|mwrstv:c8e6d8a5|11qe6o4:e8g8|afuydh:e2e3|1e25tlp:f6d5|12mu03n:c3d5|htjih5:d8d5|169x38l:f4c7|ghvtuj:f6d5|u1o49x:e2e4c3a4|1jxlhra:d5c3|akl9ok:b2c3|1pysc9s:f8g7|ul8cyx:g1f3f1c4|1nmgkwu:c7c5|7f0z0d:c4d5d1a4c1g5c1f4e2e3d1b3|kdxqbp:f6d5|9n6e1v:e2e4|1jol72e:d5c3|1vaz49c:b2c3|1mcbkk9:a1b1h2h3|vc21t0:e8g8|14bwip0:e8g8c7c5|6cg9gp:g1e2|pwe61q:d8d7b8c6b7b6|c5pobb:g1e2|3hc1x0:b8c6e8g8|ijpkds:f8g7|1j2p286:e8g8|ew4d2f:e2e3|n7m9ix:g1f3|578bmi:f8g7|1nauq6x:f1d3|sngu20:e8g8|t7camh:e1g1|1ge62u2:c8f5c8g4|1lw2cjg:e8g8|9ndw4t:b2b4c1d2f1d3d1b3|1eee5py:e7e6|tuuyt6:f8g7|105pgwf:d1b3|1giurjk:d5c4|18pmehm:f1c4|1gq74yi:e8g8|12izv8r:g1f3|10478li:b8d7|1f6tedf:f3g5|gtihha:d5c4|1rmjftu:b3c4|1e0p702:e8g8|3yiuer:e2e4|1qfov7a:b8c6a7a6b7b6b8a6c7c6c8g4|ek374d:c1e3|1yqjhe6:f6d7|ushfpd:f1g2|1ezblhq:c7c5d5c4f8e7|2q5k3f:g1f3|d29s78:b8c6|60yqlo:d1a4g1f3|1y3akar:b8d7|mdj4fo:a4c4|1ej4736:a7a6|1rw6nzn:c4c2|1wyigca:c7c6f8e7f8b4|reoos3:f1g2|6rputk:d5c4|ztpkfr:b8c6f8e7|1yrqib6:d1a4|147u5qh:f8b4|60gpq5:f1g2|12m5r1e:e8g8|kzr7gr:e1g1|1qoyz78:d5c4c7c6b8d7|1sf52pt:g1f3|zbuo8h:c1d2|1905zag:b4e7|106udn:f1g2|q1wemk:e8g8b8d7|1ggkiod:e1g1d1c2|1o7p832:c7c6|lpffp5:d2f4d1c2|12cbts:b7b6|3r5igv:d1c2|1465092:b7b6|g7vapt:b1d2f1d1|qe7t6k:c8b7|xxvi79:b1c3d1c2|3ysh56:c7c6|g6nfl:d1d3|au6ok4:c7c6|ghu4az:b2b3c1f4f1d1b1d2|ffh4pq:b7b6|99zlhm:b8d7|19ibd22:b7b6|1vvp1fp:f1g2|vjhg62:d7d5|ow6m0k:b7b6|15kq6i0:e7e6|lp73x:b1d2|enuyxc:f8e7|zpx7mx:g2g3|1xaa2ge:b8d7|szu3l5:f1g2|1igrvpa:e8g8|16jraot:e1g1|hp9que:b7b5b7b6|172qsqr:d5e6c1g5|bjcrzv:f7e6|dfje4v:c4b5|1ieu5kv:d7d5|gnzpme:e6d5|qx4hty:c4d5|1ug3w42:h7h6|a5hwlf:c1d2b1d2f3d2b1c3|o1s8u4:b4d2b8c6d8e7b4e7c7c5a7a5|18iwhfq:c8b7c8a6|4qfrwl:f1g2|16wu2yi:f8b4c7c5f8e7|1rtuhu1:c1d2b1d2|oln2po:b4d2b4e7|bij4o:d1d2|w8e64c:e8g8|6x8pez:b1c3|16prbn8:f6e4|1ins2k9:c1d2|ghtkfu:b4e7|1bcxqvp:f1g2|bfgfim:d7d5|3mhfkd:g1f3|10lqfbk:c7c6|14pxavv:e1g1|1i5islz:e1g1|6v11cw:e8g8|1imwg8v:d1c2|185x6bg:c7c6|1sv67pu:b8d7|143k1yp:c1g5a2a3|1rrlcag:h7h6|1k3w20x:g5h4|1wvnuqs:g7g5|1dnh3d1:h4g3|10v944i:f6h5|b10zmw:c8b7c8a6|12edr5z:b1c3|jkuyx0:f6e4d7d5g7g6f8e7|17wwee3:c4d5|1b7nfux:e6d5f6d5|1td4ef9:d1c2e2e3e2e4d1a4c1d2|1k1b6sb:d1c2|1n7hwlg:a6b7|1f7kpur:c1g5e2e3|ti7pco:h7h6|1c3mb83:g5h4|vqhh3w:c8b7|15s2d9g:f8e7g7g6|h4y4gd:c2c4|1vozlri:e8g8|1d6q99h:b1c3|p7k0xf:c1b2|182j5zs:d7d6|133wlpr:e1g1|h71eug:e8g8|1dj26xm:e8g8|13j5343:e1g1|47levw:c8b7|uilk9j:b1c3b2b3|1b0x585:b2b3|16272jk:b7b6|1nfwlbm:e8g8|1c7cx1r:f1d3c1b2|1w4j50u:b7b6|1cwggl4:b7b6|5hujf1:b1d2|vrjr1m:c8b7|1qwczgl:f1d3|68gxli:b7b6|1sgxxgj:a2a3e2e3|1k8lu9c:b4d2|qlqn0u:d1d2|yfwwwe:c8b7|1l30xjz:e2e3|m20pod:b1c3|1qkn4r2:f8e7|cyao35:d2d4|1ckvp9p:c4d5|dw8k81:e6d5|1o26jkf:c1b2|1ok7lbc:c8b7|1ap9yq2:c8b7|xfknch:f1d3|4vghow:b8d7|hhtj6f:e1g1|7ynv34:f8d6|z6trjt:c1b2|1t3ixnw:e8g8|6bhm9w:c8b7|90iw6o:c8b7|ar5h8v:f1d3|wzkeom:c7c5d7d5|1ukuc2j:e1g1b1c3|11arnwz:b2b3|1b6zlz6:e8g8|xoczi9:c1b2|15omutg:c5d4|xx8lzk:c5d4|pazhq8:e3d4|127q8z6:f8e7|1nfqtox:e1g1|sop8ia:d7d5|448ryn:d4d5|dq3ioc:e6d5|151kmz8:f3g5f3h4|1ppyvex:b2b3d1a4d1b3|1buggre:f8b4|15pebnd:c1d2|ercph6:b4e7d8e7|epm0cy:e8g8|1lvg8yp:e1g1|1vloqq:d7d5a7a5|j9xl0j:e1g1|hptp30:e8g8|oz9m7f:b1c3|1g8bzh2:d7d5|1oci9ip:g2g3|xtwr7i:b7b6|oosrzj:f1g2|rhmw00:c8b7|ka6aft:b1c3e1g1|18napl6:e8g8|2k86rt:d4d5b2b3f1e1b1c3|1af5c76:e6d5|djymac:f3h4f3d4|17mqxt2:f6e4|lvyadb:c1d2|25e7vy:b8a6d7d5f6e4|10pkcb3:d1c2|c3ltj4:e4c3|15r00dd:e2e4f2f3d1d3g2g3g1f3d1b3a2a3e2e3c1g5d1c2|4j7jg6:c7c5b4c3b7b6|1we8sdv:g2g3d4d5|hkuc7w:e8g8c5d4|4n745p:f1g2|n00sae:f3d4|1srsam2:e8g8|15b1uqj:f1g2|17tbedc:d7d5|jl0w3v:c4d5|10tgdsn:f6d5|14ctkdw:f6e4b7b5|1rubjd6:c7c5|jckxyn:d4c5|1j7u0i1:b8c6|1am1inw:g1f3|qy2hi3:f6e4|1wc5qdi:c1d2|1667t0t:e4d2e4c5|3x9tqx:b3c2|c2vp22:f7f5|57pi8e:d7d5|16l0xut:a2a3|18s0rm4:b4c3|1jbxg5o:b2c3|xusprm:c7c5|10r5kdf:e2e3c4d5|1stfucy:e8g8|m1aior:c4d5|17ghoo5:f6d5|1xtfxu3:f6d5|1kevlfd:d4c5|ebkjon:f7f5|1exodag:b4c3|ne53qw:b2c3|rgrrhq:c7c5e8g8|19zlqbr:e2e3|1a4iowe:b7b6|76qxo8:e8g8c7c5b8c6b7b6f6e4|1x39v71:a2a3f1d3g1e2g1f3|1io910:b4c3|1ybpwy:b2c3|1tm0be5:f1d3g1e2|6ci7oe:b8c6|1meb8vv:a2a3g1f3|nuc5de:b4c3|228990:b2c3|140tfcg:e8g8|pg0unj:g1e2|twvpiq:b7b6|exjvys:h7h6|j6i093:g5h4|nd66ro:c7c5|4hi397:d4d5|ngg7w2:b7b5d7d6|1aw506q:e8g8b8c6d7d5c7c5|1axhhv3:a2a3e2e3|9oyevi:b4c3|exfaww:c2c3|jgs5h0:b7b6b7b5|p4fnij:g1f3|1h85yci:d7d6e8g8|54x3d:e2e3|1fg48uv:c1d2|5ll8ip:c4d5a2a3|1rbp7hl:d8d5e6d5|1cujkjj:g1f3|zopeqe:d5f5|18x46qx:c2d1|n7vk34:e6e5|11z5ka0:b4c3|fnyzim:c2c3|14dhnh2:b8c6f6e4c7c5|1icco3x:c3c2|3poh72:c7c5b8c6|exkhq9:e2e3|1te3jvc:e6e5|1e7ygwi:d7d5|1xub1ct:g1f3|tmmr4s:c7c5|17g7y27:d4c5|7ov84d:b4c3e8g8|17g8g2k:a2a3|1o0jgdz:b4c5|1wi0e5l:g1f3|blumw4:b7b6|pxbkl2:b4c3|q3dn2u:b2c3|f2xek4:d7d6|qizjuv:e1g1|bpwbao:e8g8|1hl4rty:c5d4|hakioa:e3d4|1i9jrbq:e8g8|1elchtv:a2a3c4c5|tja8v1:f1d3g1e2|1db263y:c8b7|10qtgpn:g1f3|1ctj8ye:e8g8f6e4|ofrvul:e1g1|idivem:c7c5d7d5|1szctz3:c3a4|kwad7o:c5d4d8e7|1trob15:d1c2|at9kbi:f7f5|lyxbez:g1f3|1k46idq:b7b6|1tycdll:f1d3|14j45ey:c8b7|9trrha:c7c5d7d5|1g5rxjr:g1f3|1ewjlzu:b7b6|5yumoj:e1g1|1raeefg:c8b7|dz27qc:b2c3|10l3888:b7b6|1bxpmeh:e2e3|2ygcrm:c8b7|53kbwb:f1d3|10rux1w:e8g8|kjmd2r:e1g1|1d5deda:f6e4|a3rdfr:d1c2|opht46:c8b7|1ei2u4n:f1d3|19lrhm0:b4c3|14oxq8y:b2c3|sr1szi:f7f5|1828po6:f6e4c7c5c8a6|11z01kz:a2a3|nuw5r2:b4a5|1yrcdpi:d7d5|mkit5:a2a3|q16er8:b4d6|te25g9:g1f3a2a3|3q4exs:b8c6b7b6c7c5|1caf13h:e1g1|qaxuq0:b4c3|uio7jy:b2c3|1f7idim:d7d5|1wn4udd:c1d2a2a3|1b398hk:b8c6|uu84ap:a2a3|u5m166:d5c4|xy7789:e1g1|c6phxm:b8d7b7b6d5c4b8c6|1i008g6:d3c4|1netne8:c5d4d8e7b8d7|p45069:a2a3|1xglevy:d5c4b4c3|150iaxm:d5c4|10illnw:d3c4|1sih078:c7c5|1im9md8:b7b5|7qrm2e:d7d6|1hz8x4j:f1e2|12m2ac:c7c6b8c6b8d7|1m1stkv:g2g3c1g5|kbriko:e8g8|4smb65:f1g2|teu4sy:c7c6b8c6c7c5b8d7|23nrc9:e1g1|qo4gca:d8b6d8a5c8f5|40x36p:e1g1|10jksqq:e7e5|titlwj:d4e5b2b4|gv13hd:d6e5|1kdrszf:b1c3|g8lrvk:d7d6|90slil:g1f3|rjqxmd:e1g1|3k1g06:c7c6b8c6b8d7c7c5|1i8kz9:b1c3|kkd5q9:e1g1|1lat8bm:c8f5c8g4e7e5a7a6|11k8rr1:b1c3|1av6isd:d4d5h2h3|9sdboe:c6a5|xq6ciy:a8b8|1gl5lxv:f1g2|b53o6g:e8g8|1y331lv:b1c3|n1lou8:e7e5a7a6|q5gyg9:b2b3e2e4|1szsbqr:f1g2|15xroso:d8a5|vi20yf:b1c3|1c0vqp0:b8c6|1t76jb:d4c5d4d5|99myyt:d6c5|rzsd9z:e1g1|2xdp0w:f8e8c7c6|pn4nzs:e8g8|1w3026l:c1e3|1g01qtm:e8g8|1avx02f:f1g2|t0trw:e7e5|spy4nl:g1e2|1khqfra:e8g8|1vpujfn:c1g5c1e3f2f4|1ufrxgk:h7h6b8d7b8a6b8c6a7a6c7c5|17byoej:d1d2|1tqrmk6:c7c6|a5it3l:d4d5d4c5|4p7huc:e7e6|1b2ojvo:e8g8b8a6|5hdi95:g1f3f1e2|bbver2:c7c5|72aczr:d4d5f1e2|im0eqa:e7e6|17ix6yj:f1e2|u7f5fw:e6d5|7rq8ie:c7c5|1x47z1n:d4d5|xmgc62:e7e6|mqyxof:d5e6|rn6yd5:f7e6|1riovn4:c5d4|1a7egw4:f3d4|1g8tnd8:b8c6|zcn0ev:g5f4|kjb79u:c7c6c7c5b7b6b8c6e7e5|1j4c8a1:f1d3|62ckj8:a7a6|6baelr:d4c5|1ied2bd:d6c5|19md617:d1d8|w4j4os:f8d8|1w3byj5:g1e2|4b7wey:a7a6a8b8|1eylou5:d1d2|bo07bq:a8b8|1sstnij:g1e2d4d5|1pnxd5s:c7c6|1wtzfny:f6h5c7c6|1tfp0g9:d1d2|pnnh7a:d8h4|o4d161:d4d5|wc872g:c6d5|1wvah9e:e8g8|194mfdn:c1e3c1g5f1e2|thiaos:b8a6e7e5b8d7|1nn7wk1:d4e5c1e3d4d5e1g1|uw3uwo:a7a5b8d7|238ou9:c1g5|dsrna0:h7h6|1bgm7bm:c7c6b8a6a7a5b8d7b8c6|18eff52:g7g6|182st77:f1e2|becxf8:f8g7|7t4ctn:e1g1|m4nj4k:e8g8|136c9l5:e1g1|4pha8q:e7e5|1m9jomz:d4d5f1e1|1k50zom:c7c6|i1extd:d4d5|1m1hgq0:c6e7";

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
    const primaryArrowGroups = [];
    const chipsGroup = document.createElementNS(ns, "g");
    const badgeOverlayGroup = document.createElementNS(ns, "g");

    for (const plan of plans) {
      const { move, index, cell } = plan;
      const pal = paletteFor(move, index);
      const isMuted = (EYE.mode === "legit" || EYE.mode === "lose") && move.role && !move.picked;
      const isPrimary = move.picked || (!move.role && index === 0);
      const alpha = isPrimary ? 1 : isMuted && EYE.mode === "legit" ? 0.38 : 0.46;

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
      s1.setAttribute("stop-opacity", isPrimary ? "1" : "0.9");
      const s2 = document.createElementNS(ns, "stop");
      s2.setAttribute("offset", "100%");
      s2.setAttribute("stop-color", pal.to);
      s2.setAttribute("stop-opacity", "1");
      grad.appendChild(s1);
      grad.appendChild(s2);
      defs.appendChild(grad);

      const g = document.createElementNS(ns, "g");
      g.setAttribute("data-role", isPrimary ? "eye-arrow-primary" : "eye-arrow-secondary");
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
        underlayGroup.appendChild(fromSq);

        const toSq = document.createElementNS(ns, "path");
        toSq.setAttribute("data-role", "eye-sq-to");
        toSq.setAttribute("d", squareBoxPath(plan.toCol, plan.toRow, cell, 1.0));
        toSq.setAttribute("fill", sqFill);
        toSq.setAttribute("stroke", sqStroke);
        toSq.setAttribute("stroke-width", "2.2");
        toSq.setAttribute("stroke-opacity", "0.90");
        underlayGroup.appendChild(toSq);

        if (isCapture) {
          const capRing = document.createElementNS(ns, "path");
          capRing.setAttribute("data-role", "eye-cap-ring");
          capRing.setAttribute("d", circleArcPath(plan.to.x, plan.to.y, cell * 0.38));
          capRing.setAttribute("fill", "none");
          capRing.setAttribute("stroke", "#f43f5e");
          capRing.setAttribute("stroke-width", "1.6");
          capRing.setAttribute("stroke-opacity", "0.72");
          underlayGroup.appendChild(capRing);
        }

        const originDot = document.createElementNS(ns, "circle");
        originDot.setAttribute("cx", plan.from.x.toFixed(1));
        originDot.setAttribute("cy", plan.from.y.toFixed(1));
        originDot.setAttribute("r", Math.max(4.0, cell * 0.085).toFixed(1));
        originDot.setAttribute("fill", pal.to);
        originDot.setAttribute("stroke", "#ffffff");
        originDot.setAttribute("stroke-width", "1.5");
        g.appendChild(originDot);
      }

      // Contrast casing: bold dark rim for primary line so it pops across light & dark squares.
      const casingGroup = document.createElementNS(ns, "g");
      casingGroup.setAttribute("opacity", isPrimary ? "0.42" : "0.18");

      const casing = document.createElementNS(ns, "path");
      casing.setAttribute("d", plan.shaftD);
      casing.setAttribute("fill", "none");
      casing.setAttribute("stroke", "#090d16");
      casing.setAttribute("stroke-width", (plan.width + (isPrimary ? 3.4 : 2.0)).toFixed(1));
      casing.setAttribute("stroke-linecap", "round");
      casingGroup.appendChild(casing);

      const headCasing = document.createElementNS(ns, "path");
      headCasing.setAttribute("d", plan.headD);
      headCasing.setAttribute("fill", "#090d16");
      headCasing.setAttribute("stroke", "#090d16");
      headCasing.setAttribute("stroke-width", isPrimary ? "3.4" : "2.0");
      headCasing.setAttribute("stroke-linejoin", "round");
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
      bodyGroup.appendChild(shaft);

      if (isPrimary) {
        const sheen = document.createElementNS(ns, "path");
        sheen.setAttribute("d", plan.shaftD);
        sheen.setAttribute("fill", "none");
        sheen.setAttribute("stroke", "#ffffff");
        sheen.setAttribute("stroke-width", (plan.width * 0.24).toFixed(1));
        sheen.setAttribute("stroke-linecap", "round");
        sheen.setAttribute("stroke-opacity", "0.45");
        bodyGroup.appendChild(sheen);
      }

      const head = document.createElementNS(ns, "path");
      head.setAttribute("d", plan.headD);
      head.setAttribute("fill", pal.to);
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
        g.appendChild(mateRing);
      }

      const bInfo = badgeByIndex.get(index);
      if (bInfo) {
        const badge = classifyMoveBadge(move, index, plans, isCapture, EYE.fen);
        const src = CHESSCOM_BADGES[badge.kind] || CHESSCOM_BADGES.good;
        const size = bInfo.badgeR * 2;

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
        img.style.cssText = "filter:drop-shadow(0 1px 2.5px rgba(0,0,0,.45))";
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
      chipsGroup.appendChild(label);

      if (isPrimary) {
        primaryArrowGroups.push(g);
      } else {
        svg.appendChild(g);
      }
    }

    for (const pg of primaryArrowGroups) svg.appendChild(pg);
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
  let hudAutoBtn = null;
  let hudAutoDelayBtn = null;
  let hudVoiceBtn = null;
  let hudMirrorBtn = null;
  let hudHideBtn = null;
  let peekEl = null;
  let peekDot = null;

  function isCompactHud() {
    return IS_MOBILE || (window.innerWidth || 999) <= 520;
  }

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
      const maxWidthGuess = hudEl.offsetWidth ? hudEl.offsetWidth + 8 : isCompactHud() ? 270 : 340;
      const clampX = Math.max(6, vw - Math.min(vw - 12, maxWidthGuess));
      const left = Math.max(6, Math.min(clampX, EYE.hudPos.left));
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

  function applyHudCompact() {
    if (!hudEl) return;
    const compact = isCompactHud();
    hudEl.style.gap = compact ? "1px" : "3px";
    hudEl.style.padding = compact ? "2px 4px" : "3px 5px";
    if (hudDot) {
      hudDot.style.width = compact ? "6px" : "7px";
      hudDot.style.height = compact ? "6px" : "7px";
      hudDot.style.margin = compact ? "0 2px" : "0 4px 0 3px";
    }
    if (hudEngEl) {
      hudEngEl.style.display = compact ? "none" : "inline";
    }
    if (hudPaceEl) {
      hudPaceEl.style.fontSize = compact ? "9px" : "10px";
      hudPaceEl.style.minWidth = compact ? "14px" : "22px";
      hudPaceEl.style.margin = compact ? "0 1px 0 0" : "0 3px 0 0";
    }
    if (hudAccEl) {
      hudAccEl.style.fontSize = compact ? "9px" : "10px";
      hudAccEl.style.margin = compact ? "0 1px 0 0" : "0 3px 0 0";
    }
    const modePad = compact ? "5px 5px" : "6px 8px";
    const modeFont = compact ? "10px" : "11px";
    if (hudButtons.win) {
      hudButtons.win.style.padding = modePad;
      hudButtons.win.style.fontSize = modeFont;
      hudButtons.win.textContent = compact ? "Поб." : "Победа";
    }
    if (hudButtons.legit) {
      hudButtons.legit.style.padding = modePad;
      hudButtons.legit.style.fontSize = modeFont;
      const pct = LEGIT_PRESETS[EYE.legitLevel].label;
      hudButtons.legit.textContent =
        EYE.mode === "legit" ? (compact ? `Лег. ${pct}` : `Легит ${pct}`) : compact ? "Лег." : "Легит";
    }
    if (hudButtons.lose) {
      hudButtons.lose.style.padding = modePad;
      hudButtons.lose.style.fontSize = modeFont;
      hudButtons.lose.textContent = compact ? "Слив" : "Проигр.";
    }
    const iconPad = compact ? "5px 4px" : "6px 7px";
    const iconFont = compact ? "10px" : "11px";
    for (const btn of [hudAutoBtn, hudMirrorBtn, hudVoiceBtn, hudPinBtn, hudHideBtn]) {
      if (!btn) continue;
      btn.style.padding = iconPad;
      btn.style.fontSize = iconFont;
    }
    if (hudAutoDelayBtn) {
      hudAutoDelayBtn.style.padding = compact ? "5px 4px" : "6px 6px";
      hudAutoDelayBtn.style.fontSize = compact ? "9px" : "10px";
      hudAutoDelayBtn.textContent = formatAutoDelay(EYE.autoPlayMs, compact);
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
      "max-width:calc(100vw - 10px)",
      "box-sizing:border-box",
      "overflow-x:auto",
      "scrollbar-width:none",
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
        "flex:none",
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

    hudAutoBtn = makeBtn("⚡", () => toggleAutoPlay());
    hudAutoBtn.title = "Автоплей (Ctrl+Shift+A)";
    hudAutoBtn.style.padding = "6px 7px";
    hudEl.appendChild(hudAutoBtn);

    hudAutoDelayBtn = makeBtn(formatAutoDelay(EYE.autoPlayMs, isCompactHud()), () => cycleAutoPlayDelay());
    hudAutoDelayBtn.title = "Задержка автоплея: 0 / 0.1 / 0.25 / 0.5 / 1с (±0.05с, Ctrl+Shift+S)";
    hudAutoDelayBtn.style.padding = "6px 6px";
    hudAutoDelayBtn.style.display = EYE.autoPlay ? "inline" : "none";
    hudEl.appendChild(hudAutoDelayBtn);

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

    listen(
      window,
      "resize",
      () => {
        if (!hudEl || !hudEl.isConnected) return;
        applyHudPosition();
        applyHudCompact();
      },
      { passive: true }
    );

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
    applyHudCompact();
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

    applyHudCompact();

    if (hudPinBtn) {
      hudPinBtn.textContent = EYE.peekOnly ? "🔒" : "📌";
    }

    if (hudAutoBtn) {
      hudAutoBtn.style.background = EYE.autoPlay ? "rgba(34,197,94,.24)" : "transparent";
      hudAutoBtn.style.color = EYE.autoPlay ? "#4ade80" : "#94a3b8";
      hudAutoBtn.style.borderColor = EYE.autoPlay ? "rgba(34,197,94,.6)" : "transparent";
      hudAutoBtn.style.opacity = EYE.autoPlay ? "1" : "0.55";
      hudAutoBtn.title = `Автоплей ${formatAutoDelay(EYE.autoPlayMs, false)} (Ctrl+Shift+A)`;
    }

    if (hudAutoDelayBtn) {
      hudAutoDelayBtn.style.display = EYE.autoPlay ? "inline" : "none";
      hudAutoDelayBtn.style.background = "rgba(34,197,94,.16)";
      hudAutoDelayBtn.style.color = "#86efac";
      hudAutoDelayBtn.style.borderColor = "rgba(34,197,94,.45)";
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
      // DOM boards animate pieces briefly; direct state readers (React/Chess.com) are instant.
      const settleMs = state.source === "react" || state.source === "chesscom" ? 0 : 40;
      if (state.fen !== pendingFen) {
        pendingFen = state.fen;
        pendingSince = performance.now();
        if (settleMs > 0) return;
      }
      if (settleMs > 0 && performance.now() - pendingSince < settleMs) return;

      // Rotate legit salt and clear transposition table only when a fresh game starts.
      if (state.fen.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w ")) {
        if (sawNonStart) {
          sessionSalt = (Math.imul(sessionSalt, 1664525) + 1013904223) >>> 0;
          sawNonStart = false;
          legitStats = { moves: 0, totalLossCp: 0, lastFen: "" };
          EYE.legitAcc = null;
          clearNextSearch = true;
        }
      } else {
        sawNonStart = true;
      }

      lastFen = state.fen;
      clearAutoPlayTimer();
      lastAutoPlayedFen = "";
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
        } else if (code === "KeyA" || key === "a" || key === "ф") {
          block();
          toggleAutoPlay();
        } else if (code === "KeyS" || key === "s" || key === "ы") {
          block();
          cycleAutoPlayDelay();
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
    isBookMove,
    classifyMoveBadge,
    estimatedLegitAccuracy,
    computeThinkMs,
    searchPlanFor,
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
    toggleAutoPlay,
    setAutoPlayDelay,
    cycleAutoPlayDelay,
    computeAutoPlayDelayMs,
    scheduleAutoPlay,
    executeAutoMove,
    isCompactHud,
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
