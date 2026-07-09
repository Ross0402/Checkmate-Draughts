/* ==========================================================================
   Checkmate Draughts — script.js
   Player vs. Unbeatable AI Checkers, built with HTML5 Canvas + vanilla JS.

   Sections in this file:
     1. Constants & board geometry
     2. Core rules engine   (move generation, forced captures, promotion)
     3. AI engine            (Minimax + alpha-beta pruning + evaluation)
     4. Audio engine          (Web Audio API, file playback w/ synth fallback)
     5. Renderer              (Canvas drawing)
     6. Game controller       (state machine wiring UI <-> rules <-> AI)
   ========================================================================== */

/* ==========================================================================
   1. Constants & board geometry
   ========================================================================== */

const BOARD_SIZE = 8;
const HUMAN = "human";
const AI = "ai";

/** Playable ("dark") squares follow the standard (row + col) % 2 === 1 rule. */
const isPlayableSquare = (r, c) => (r + c) % 2 === 1;
const inBounds = (r, c) => r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE;

/** Search depth for the AI, in plies. 6–8 is the supported/tested range;
 *  higher is stronger but slower. 7 gives a strong, still-responsive engine. */
const AI_SEARCH_DEPTH = 7;

/* ==========================================================================
   2. Core rules engine
   ========================================================================== */

/**
 * Builds the initial 8x8 board. Each cell is either `null` or
 * `{ player: 'human' | 'ai', king: boolean }`.
 * AI occupies rows 0–2 (top), human occupies rows 5–7 (bottom).
 */
function createInitialBoard() {
  const board = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (!isPlayableSquare(r, c)) continue;
      if (r <= 2) board[r][c] = { player: AI, king: false };
      else if (r >= 5) board[r][c] = { player: HUMAN, king: false };
    }
  }
  return board;
}

function cloneBoard(board) {
  return board.map((row) => row.map((cell) => (cell ? { ...cell } : null)));
}

const opponentOf = (player) => (player === HUMAN ? AI : HUMAN);

/** Forward direction (row delta) for a *man* belonging to `player`. */
function manDirection(player) {
  return player === HUMAN ? -1 : 1; // human men move up (toward row 0), AI men move down
}

/** The row on which a man belonging to `player` is promoted to a king. */
function kingRowFor(player) {
  return player === HUMAN ? 0 : BOARD_SIZE - 1;
}

/**
 * Recursively finds every *maximal* jump sequence starting from (r, c).
 * A sequence is "maximal" because the rules require a jumping piece to
 * keep capturing with the same piece for as long as further jumps are
 * available — players may not voluntarily stop mid-chain.
 *
 * Men may capture in any of the four diagonal directions (backward jumps
 * are legal in American/English draughts even though backward *non-capture*
 * moves are not). Kings may of course move/capture in all four directions.
 */
function findJumpSequences(board, r, c, player) {
  const sequences = [];
  const origin = board[r][c];

  const explore = (simBoard, curR, curC, king, path, captured) => {
    const directions = [
      [-1, -1], [-1, 1], [1, -1], [1, 1],
    ];

    let foundFurtherJump = false;

    // Men may only *move* forward without capturing, but may *capture* in
    // any of the four diagonal directions — no restriction is applied here.
    for (const [dr, dc] of directions) {
      const midR = curR + dr;
      const midC = curC + dc;
      const landR = curR + 2 * dr;
      const landC = curC + 2 * dc;

      if (!inBounds(landR, landC)) continue;
      const midPiece = simBoard[midR] && simBoard[midR][midC];
      if (!midPiece || midPiece.player === player) continue; // must jump an opponent
      if (simBoard[landR][landC] !== null) continue; // landing square must be empty
      // Don't allow re-capturing a square already taken in this same chain.
      if (captured.some((p) => p.r === midR && p.c === midC)) continue;

      foundFurtherJump = true;

      // Simulate the jump on a fresh clone.
      const nextBoard = cloneBoard(simBoard);
      nextBoard[curR][curC] = null;
      nextBoard[midR][midC] = null;
      const willPromote = !king && landR === kingRowFor(player);
      const nextKing = king || willPromote;
      nextBoard[landR][landC] = { player, king: nextKing };

      const nextPath = [...path, { r: landR, c: landC }];
      const nextCaptured = [...captured, { r: midR, c: midC }];

      // Promotion immediately ends the turn — a man that becomes a king
      // may not continue jumping in the same move.
      if (willPromote) {
        sequences.push({
          from: { r, c },
          to: { r: landR, c: landC },
          path: nextPath,
          captured: nextCaptured,
          becomesKing: true,
        });
        continue;
      }

      const deeper = explore(nextBoard, landR, landC, nextKing, nextPath, nextCaptured);
      if (!deeper) {
        // No further jumps possible — this chain terminates here.
        sequences.push({
          from: { r, c },
          to: { r: landR, c: landC },
          path: nextPath,
          captured: nextCaptured,
          becomesKing: nextKing,
        });
      }
    }

    return foundFurtherJump;
  };

  explore(board, r, c, origin.king, [{ r, c }], []);
  return sequences;
}

/** Non-capturing single-step moves for the piece at (r, c). */
function findSimpleMoves(board, r, c) {
  const piece = board[r][c];
  const moves = [];
  const directions = piece.king
    ? [[-1, -1], [-1, 1], [1, -1], [1, 1]]
    : [[manDirection(piece.player), -1], [manDirection(piece.player), 1]];

  for (const [dr, dc] of directions) {
    const nr = r + dr;
    const nc = c + dc;
    if (!inBounds(nr, nc)) continue;
    if (board[nr][nc] !== null) continue;
    const becomesKing = !piece.king && nr === kingRowFor(piece.player);
    moves.push({
      from: { r, c },
      to: { r: nr, c: nc },
      path: [{ r, c }, { r: nr, c: nc }],
      captured: [],
      becomesKing,
    });
  }
  return moves;
}

/**
 * Generates all legal moves for `player` on `board`, enforcing the forced
 * capture rule: if ANY piece has a capture available, only capture moves
 * are legal for the whole turn.
 */
function generateMovesForPlayer(board, player) {
  const captureMoves = [];
  const simpleMoves = [];

  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const piece = board[r][c];
      if (!piece || piece.player !== player) continue;
      const jumps = findJumpSequences(board, r, c, player);
      if (jumps.length) captureMoves.push(...jumps);
      else simpleMoves.push(...findSimpleMoves(board, r, c));
    }
  }

  if (captureMoves.length > 0) {
    return { moves: captureMoves, forced: true };
  }
  return { moves: simpleMoves, forced: false };
}

/** Applies a move object to a board, returning a *new* board (immutable). */
function applyMove(board, move) {
  const next = cloneBoard(board);
  const piece = next[move.from.r][move.from.c];
  next[move.from.r][move.from.c] = null;
  for (const cap of move.captured) {
    next[cap.r][cap.c] = null;
  }
  next[move.to.r][move.to.c] = { player: piece.player, king: piece.king || move.becomesKing };
  return next;
}

/** Returns 'human' | 'ai' | null (null = no winner yet). */
function checkWinner(board, playerToMove) {
  const { moves } = generateMovesForPlayer(board, playerToMove);
  if (moves.length === 0) return opponentOf(playerToMove);
  return null;
}

/* ==========================================================================
   3. AI engine — Minimax with alpha-beta pruning
   ========================================================================== */

const PIECE_VALUE = { man: 100, king: 155 };

/**
 * Multi-layered static evaluation function, scored from the AI's perspective
 * (positive = good for the AI). Combines:
 *   - material value (kings worth more than men)
 *   - center-board control (central squares are strategically stronger)
 *   - back-row preservation (keeping the home row denies the opponent kings)
 *   - edge safety (pieces on the side columns cannot be jumped from outside)
 *   - advancement (men closer to promotion are worth a little more)
 */
function evaluateBoard(board, aiPlayer) {
  let score = 0;
  const humanPlayer = opponentOf(aiPlayer);

  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      const piece = board[r][c];
      if (!piece) continue;
      const sign = piece.player === aiPlayer ? 1 : -1;

      let value = piece.king ? PIECE_VALUE.king : PIECE_VALUE.man;

      // Center control: reward proximity to the four central columns/rows.
      const centerDistance = Math.abs(3.5 - r) + Math.abs(3.5 - c);
      value += (7 - centerDistance) * 1.5;

      // Back-row preservation: an intact home row is harder to king against.
      if (!piece.king) {
        const homeRow = piece.player === HUMAN ? 7 : 0;
        if (r === homeRow) value += 6;
      }

      // Edge safety: pieces on columns 0 or 7 can only be jumped from one side.
      if (c === 0 || c === 7) value += 4;

      // Advancement bonus: men closer to the king row are more valuable.
      if (!piece.king) {
        const distanceToPromotion = Math.abs(kingRowFor(piece.player) - r);
        value += (7 - distanceToPromotion) * 0.8;
      }

      score += sign * value;
    }
  }

  // Small mobility term at shallow cost: compare available *capture* threats,
  // which matters far more tactically than total move count.
  const aiCaptures = generateMovesForPlayer(board, aiPlayer).forced;
  const humanCaptures = generateMovesForPlayer(board, humanPlayer).forced;
  if (aiCaptures) score += 8;
  if (humanCaptures) score -= 8;

  return score;
}

/** Orders moves so that capture chains (especially longer ones) are searched
 *  first — this dramatically improves alpha-beta pruning efficiency. */
function orderMoves(moves) {
  return [...moves].sort((a, b) => b.captured.length - a.captured.length);
}

function minimax(board, depth, alpha, beta, playerToMove, aiPlayer) {
  const { moves } = generateMovesForPlayer(board, playerToMove);

  if (moves.length === 0) {
    // The player to move has no legal moves and has lost. Prefer faster
    // wins / slower losses by biasing with remaining depth.
    const losingScore = -100000 - depth;
    return playerToMove === aiPlayer ? losingScore : -losingScore;
  }

  if (depth === 0) {
    return evaluateBoard(board, aiPlayer);
  }

  const maximizing = playerToMove === aiPlayer;
  const ordered = orderMoves(moves);

  if (maximizing) {
    let maxEval = -Infinity;
    for (const move of ordered) {
      const nextBoard = applyMove(board, move);
      const evalScore = minimax(nextBoard, depth - 1, alpha, beta, opponentOf(playerToMove), aiPlayer);
      maxEval = Math.max(maxEval, evalScore);
      alpha = Math.max(alpha, evalScore);
      if (beta <= alpha) break; // beta cutoff
    }
    return maxEval;
  }

  let minEval = Infinity;
  for (const move of ordered) {
    const nextBoard = applyMove(board, move);
    const evalScore = minimax(nextBoard, depth - 1, alpha, beta, opponentOf(playerToMove), aiPlayer);
    minEval = Math.min(minEval, evalScore);
    beta = Math.min(beta, evalScore);
    if (beta <= alpha) break; // alpha cutoff
  }
  return minEval;
}

/** Top-level search: returns the AI's chosen move object, or null if none. */
function getBestMove(board, aiPlayer, depth = AI_SEARCH_DEPTH) {
  const { moves } = generateMovesForPlayer(board, aiPlayer);
  if (moves.length === 0) return null;
  if (moves.length === 1) return moves[0]; // no decision to make — save the search

  let bestMove = null;
  let bestScore = -Infinity;
  let alpha = -Infinity;
  const beta = Infinity;

  for (const move of orderMoves(moves)) {
    const nextBoard = applyMove(board, move);
    const score = minimax(nextBoard, depth - 1, alpha, beta, opponentOf(aiPlayer), aiPlayer);
    if (score > bestScore) {
      bestScore = score;
      bestMove = move;
    }
    alpha = Math.max(alpha, score);
  }

  return bestMove;
}

/* ==========================================================================
   4. Audio engine
   ========================================================================== */

/**
 * Handles both background music and sound effects. It first attempts to
 * play real audio files from ./assets/audio/. If a file is missing or
 * fails to load/play (common when no assets have been dropped in yet),
 * it transparently falls back to lightweight tones synthesized with the
 * Web Audio API — so the game is always fully playable with sound and
 * never throws unhandled console errors either way.
 */
class AudioEngine {
  constructor() {
    this.muted = false;
    this.unlocked = false;
    this.ctx = null;
    this.masterGain = null;
    this.sfxGain = null;
    this.bgmGain = null;

    this.bgmFileEl = null;
    this.bgmFileUsable = false;
    this.bgmSynthTimer = null;

    this.sfxFiles = {};
    this.sfxFileUsable = { select: false, move: false, capture: false, gameover: false };

    this._prepareFileElements();
  }

  _prepareFileElements() {
    // Background music element.
    try {
      const bgm = new Audio("./assets/audio/bgm.mp3");
      bgm.loop = true;
      bgm.volume = 0.35;
      bgm.addEventListener("canplaythrough", () => { this.bgmFileUsable = true; }, { once: true });
      bgm.addEventListener("error", () => { this.bgmFileUsable = false; }, { once: true });
      this.bgmFileEl = bgm;
    } catch {
      this.bgmFileUsable = false;
    }

    // Sound effect elements.
    const names = ["select", "move", "capture", "gameover"];
    for (const name of names) {
      try {
        const el = new Audio(`./assets/audio/${name}.mp3`);
        el.volume = 0.6;
        el.addEventListener("canplaythrough", () => { this.sfxFileUsable[name] = true; }, { once: true });
        el.addEventListener("error", () => { this.sfxFileUsable[name] = false; }, { once: true });
        this.sfxFiles[name] = el;
      } catch {
        this.sfxFileUsable[name] = false;
      }
    }
  }

  /** Must be called from within a user-gesture handler (click) to satisfy
   *  browser autoplay policies. Safe to call multiple times. */
  unlock() {
    if (this.unlocked) return;
    this.unlocked = true;

    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 1;
      this.masterGain.connect(this.ctx.destination);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.value = 0.5;
      this.sfxGain.connect(this.masterGain);

      this.bgmGain = this.ctx.createGain();
      this.bgmGain.gain.value = 0.28;
      this.bgmGain.connect(this.masterGain);
    } catch {
      this.ctx = null; // Web Audio unsupported — engine will simply stay silent.
    }

    this.startBGM();
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.masterGain) this.masterGain.gain.value = this.muted ? 0 : 1;
    if (this.bgmFileEl) this.bgmFileEl.muted = this.muted;
    Object.values(this.sfxFiles).forEach((el) => { el.muted = this.muted; });
    return this.muted;
  }

  /* --- Background music ------------------------------------------------ */

  startBGM() {
    if (this.bgmFileUsable && this.bgmFileEl) {
      this.bgmFileEl.muted = this.muted;
      this.bgmFileEl.play().catch(() => this._startSynthBGM());
    } else {
      this._startSynthBGM();
    }
  }

  stopBGM() {
    if (this.bgmFileEl) {
      try { this.bgmFileEl.pause(); } catch { /* no-op */ }
    }
    if (this.bgmSynthTimer) {
      clearTimeout(this.bgmSynthTimer);
      this.bgmSynthTimer = null;
    }
  }

  /** A gentle, looping four-chord ambient pad, generated entirely with
   *  oscillators — no external files required. */
  _startSynthBGM() {
    if (!this.ctx || this.bgmSynthTimer) return;

    // Each "bar" is a slow triad; the progression loops indefinitely.
    const progression = [
      [220.0, 277.18, 329.63],   // A minor-ish
      [196.0, 246.94, 293.66],   // G
      [174.61, 220.0, 261.63],   // F
      [196.0, 246.94, 329.63],   // G(add9)
    ];
    const barDuration = 3.2; // seconds
    let barIndex = 0;

    const playBar = () => {
      if (!this.ctx || this.muted && false) { /* muting handled via gain, keep scheduling */ }
      const now = this.ctx.currentTime;
      const chord = progression[barIndex % progression.length];

      chord.forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq / 2; // an octave down for a warm pad
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(0.16 / (i + 1), now + 0.8);
        gain.gain.linearRampToValueAtTime(0.0, now + barDuration - 0.2);
        osc.connect(gain);
        gain.connect(this.bgmGain);
        osc.start(now);
        osc.stop(now + barDuration);
      });

      barIndex += 1;
      this.bgmSynthTimer = setTimeout(playBar, barDuration * 1000);
    };

    playBar();
  }

  /* --- Sound effects ----------------------------------------------------- */

  _playFileOrSynth(name, synthFn) {
    if (this.muted) return;
    const usable = this.sfxFileUsable[name];
    const el = this.sfxFiles[name];
    if (usable && el) {
      try {
        el.currentTime = 0;
        el.play().catch(() => synthFn());
      } catch {
        synthFn();
      }
    } else {
      synthFn();
    }
  }

  _tone({ freq, duration = 0.15, type = "sine", startGain = 0.35, slideTo = null, delay = 0 }) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(slideTo, 1), now + duration);
    gain.gain.setValueAtTime(startGain, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.sfxGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playSelect() {
    this._playFileOrSynth("select", () => this._tone({ freq: 660, duration: 0.09, type: "sine", startGain: 0.25 }));
  }

  playMove() {
    this._playFileOrSynth("move", () => this._tone({ freq: 440, slideTo: 300, duration: 0.14, type: "triangle", startGain: 0.3 }));
  }

  playCapture() {
    this._playFileOrSynth("capture", () => {
      this._tone({ freq: 300, slideTo: 120, duration: 0.16, type: "square", startGain: 0.28 });
      this._tone({ freq: 150, slideTo: 60, duration: 0.22, type: "sine", startGain: 0.3, delay: 0.05 });
    });
  }

  playGameOver(result) {
    this._playFileOrSynth("gameover", () => {
      if (result === "win") {
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
          this._tone({ freq: f, duration: 0.28, type: "triangle", startGain: 0.3, delay: i * 0.14 }));
      } else if (result === "loss") {
        [392.0, 349.23, 293.66, 220.0].forEach((f, i) =>
          this._tone({ freq: f, duration: 0.32, type: "sawtooth", startGain: 0.22, delay: i * 0.16 }));
      } else {
        [440.0, 440.0].forEach((f, i) =>
          this._tone({ freq: f, duration: 0.3, type: "sine", startGain: 0.25, delay: i * 0.2 }));
      }
    });
  }
}

/* ==========================================================================
   5. Renderer
   ========================================================================== */

class BoardRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.squareSize = canvas.width / BOARD_SIZE;
    this._readTheme();
  }

  _readTheme() {
    const styles = getComputedStyle(document.documentElement);
    const get = (name, fallback) => (styles.getPropertyValue(name) || fallback).trim() || fallback;
    this.theme = {
      light: get("--board-light", "#e9dcc0"),
      dark: get("--board-dark", "#6b4226"),
      darkAlt: get("--board-dark-2", "#5a3620"),
      brass: get("--brass", "#c9a227"),
      brassBright: get("--brass-bright", "#f0cf6b"),
      playerA: get("--player-piece-a", "#f7ecd8"),
      playerB: get("--player-piece-b", "#d8c39c"),
      aiA: get("--ai-piece-a", "#3a3430"),
      aiB: get("--ai-piece-b", "#17130f"),
      danger: get("--danger", "#c0503a"),
    };
  }

  squareCenter(r, c) {
    return {
      x: c * this.squareSize + this.squareSize / 2,
      y: r * this.squareSize + this.squareSize / 2,
    };
  }

  draw(board, { selected = null, validTargets = [], lastMove = null } = {}) {
    const { ctx, squareSize } = this;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const isDark = isPlayableSquare(r, c);
        ctx.fillStyle = isDark ? this.theme.dark : this.theme.light;
        ctx.fillRect(c * squareSize, r * squareSize, squareSize, squareSize);

        if (isDark) {
          // Subtle inner vignette so dark squares read as a woven felt/wood tile.
          const grd = ctx.createRadialGradient(
            c * squareSize + squareSize / 2, r * squareSize + squareSize / 2, squareSize * 0.1,
            c * squareSize + squareSize / 2, r * squareSize + squareSize / 2, squareSize * 0.7
          );
          grd.addColorStop(0, this.theme.dark);
          grd.addColorStop(1, this.theme.darkAlt);
          ctx.fillStyle = grd;
          ctx.fillRect(c * squareSize, r * squareSize, squareSize, squareSize);
        }
      }
    }

    // Last-move highlight.
    if (lastMove) {
      ctx.fillStyle = "#c9a22733";
      [lastMove.from, lastMove.to].forEach((sq) => {
        if (!sq) return;
        ctx.fillRect(sq.c * squareSize, sq.r * squareSize, squareSize, squareSize);
      });
    }

    // Valid destination highlights.
    validTargets.forEach(({ r, c }) => {
      const { x, y } = this.squareCenter(r, c);
      ctx.beginPath();
      ctx.arc(x, y, squareSize * 0.14, 0, Math.PI * 2);
      ctx.fillStyle = "#f0cf6bb0";
      ctx.fill();
    });

    // Selected square ring.
    if (selected) {
      const { x, y } = this.squareCenter(selected.r, selected.c);
      ctx.beginPath();
      ctx.arc(x, y, squareSize * 0.46, 0, Math.PI * 2);
      ctx.strokeStyle = this.theme.brassBright;
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // Pieces.
    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        const piece = board[r][c];
        if (piece) this._drawPiece(piece, r, c);
      }
    }
  }

  _drawPiece(piece, r, c) {
    const { ctx, squareSize } = this;
    const { x, y } = this.squareCenter(r, c);
    const radius = squareSize * 0.38;
    const isHuman = piece.player === HUMAN;
    const colorA = isHuman ? this.theme.playerA : this.theme.aiA;
    const colorB = isHuman ? this.theme.playerB : this.theme.aiB;

    // Drop shadow.
    ctx.beginPath();
    ctx.ellipse(x, y + radius * 0.22, radius * 0.92, radius * 0.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = "#00000040";
    ctx.fill();

    // Base disc.
    const grd = ctx.createRadialGradient(x - radius * 0.3, y - radius * 0.35, radius * 0.15, x, y, radius);
    grd.addColorStop(0, colorA);
    grd.addColorStop(1, colorB);
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = grd;
    ctx.fill();

    // Rim.
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.lineWidth = radius * 0.12;
    ctx.strokeStyle = isHuman ? "#00000022" : this.theme.brass;
    ctx.stroke();

    // Inner ring detail.
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.66, 0, Math.PI * 2);
    ctx.lineWidth = radius * 0.06;
    ctx.strokeStyle = isHuman ? "#00000018" : "#ffffff1c";
    ctx.stroke();

    // King marker.
    if (piece.king) {
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.32, 0, Math.PI * 2);
      ctx.fillStyle = this.theme.brassBright;
      ctx.fill();
      ctx.font = `${Math.round(radius * 0.5)}px "Fraunces", serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#241a06";
      ctx.fillText("K", x, y + radius * 0.02);
    }
  }
}

/* ==========================================================================
   6. Game controller
   ========================================================================== */

class GameController {
  constructor() {
    this.canvas = document.getElementById("board");
    this.renderer = new BoardRenderer(this.canvas);
    this.audio = new AudioEngine();

    this.statusText = document.getElementById("statusText");
    this.turnCoin = document.getElementById("turnCoin");
    this.playerCapturesEl = document.getElementById("playerCaptures");
    this.aiCapturesEl = document.getElementById("aiCaptures");
    this.moveLogEl = document.getElementById("moveLog");

    this.startOverlay = document.getElementById("startOverlay");
    this.resultOverlay = document.getElementById("resultOverlay");
    this.resultTitle = document.getElementById("resultTitle");
    this.resultBody = document.getElementById("resultBody");
    this.resultEyebrow = document.getElementById("resultEyebrow");

    this.startBtn = document.getElementById("startBtn");
    this.playAgainBtn = document.getElementById("playAgainBtn");
    this.newGameBtn = document.getElementById("newGameBtn");
    this.muteBtn = document.getElementById("muteBtn");
    this.muteIcon = document.getElementById("muteIcon");

    this._bindEvents();
    this._resetState();
    this.renderer.draw(this.board);
  }

  _resetState() {
    this.board = createInitialBoard();
    this.currentPlayer = HUMAN;
    this.selected = null;
    this.validMovesForSelected = [];
    this.legalMoves = generateMovesForPlayer(this.board, HUMAN);
    this.gameOver = false;
    this.aiThinking = false;
    this.captures = { [HUMAN]: 0, [AI]: 0 };
    this.lastMove = null;
    if (this.moveLogEl) this.moveLogEl.innerHTML = "";
    if (this.playerCapturesEl) this.playerCapturesEl.textContent = "0";
    if (this.aiCapturesEl) this.aiCapturesEl.textContent = "0";
    this._setStatus("Your Turn", HUMAN);
  }

  _bindEvents() {
    this.canvas.addEventListener("click", (e) => this._handleClick(e));

    this.startBtn.addEventListener("click", () => {
      this.audio.unlock();
      this._hideOverlay(this.startOverlay);
    });

    this.playAgainBtn.addEventListener("click", () => {
      this._hideOverlay(this.resultOverlay);
      this._resetState();
      this.renderer.draw(this.board);
    });

    this.newGameBtn.addEventListener("click", () => {
      this._hideOverlay(this.resultOverlay);
      this._resetState();
      this.renderer.draw(this.board);
    });

    this.muteBtn.addEventListener("click", () => {
      const muted = this.audio.toggleMute();
      this.muteBtn.setAttribute("aria-pressed", String(muted));
      this.muteIcon.textContent = muted ? "\u{1F507}" : "\u{1F50A}";
    });
  }

  _hideOverlay(el) {
    el.hidden = true;
    el.style.display = "none";
  }

  _showOverlay(el) {
    el.hidden = false;
    el.style.display = "flex";
  }

  _setStatus(text, activePlayer) {
    this.statusText.textContent = text;
    this.turnCoin.classList.toggle("ai-turn", activePlayer === AI);
    this.turnCoin.classList.toggle("thinking", !!this.aiThinking);
  }

  _canvasToSquare(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = this.canvas.width / rect.width;
    const scaleY = this.canvas.height / rect.height;
    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top) * scaleY;
    const col = Math.floor(x / this.renderer.squareSize);
    const row = Math.floor(y / this.renderer.squareSize);
    return { row, col };
  }

  _handleClick(e) {
    if (this.gameOver || this.currentPlayer !== HUMAN || this.aiThinking) return;

    const { row, col } = this._canvasToSquare(e.clientX, e.clientY);
    if (!inBounds(row, col) || !isPlayableSquare(row, col)) return;

    const piece = this.board[row][col];

    // Case 1: clicking a destination square while a piece is selected.
    if (this.selected) {
      const move = this.validMovesForSelected.find((m) => m.to.r === row && m.to.c === col);
      if (move) {
        this._performMove(move, HUMAN);
        return;
      }
    }

    // Case 2: selecting / re-selecting one of the player's own pieces.
    if (piece && piece.player === HUMAN) {
      const pieceMoves = this.legalMoves.moves.filter((m) => m.from.r === row && m.from.c === col);
      if (pieceMoves.length === 0) {
        // Either this piece has no moves, or forced captures exist elsewhere.
        this.selected = null;
        this.validMovesForSelected = [];
        this.renderer.draw(this.board, { lastMove: this.lastMove });
        return;
      }
      this.selected = { r: row, c: col };
      this.validMovesForSelected = pieceMoves;
      this.audio.playSelect();
      this.renderer.draw(this.board, {
        selected: this.selected,
        validTargets: pieceMoves.map((m) => m.to),
        lastMove: this.lastMove,
      });
      return;
    }

    // Case 3: clicked an empty / invalid square — deselect.
    this.selected = null;
    this.validMovesForSelected = [];
    this.renderer.draw(this.board, { lastMove: this.lastMove });
  }

  _performMove(move, player) {
    this.board = applyMove(this.board, move);
    this.lastMove = move;
    this.selected = null;
    this.validMovesForSelected = [];

    if (move.captured.length > 0) {
      this.captures[player] += move.captured.length;
      this.audio.playCapture();
    } else {
      this.audio.playMove();
    }

    this._logMove(move, player);
    this._updateScoreboard();
    this.renderer.draw(this.board, { lastMove: this.lastMove });

    const nextPlayer = opponentOf(player);
    const winner = checkWinner(this.board, nextPlayer);
    if (winner) {
      this._endGame(winner);
      return;
    }

    this.currentPlayer = nextPlayer;

    if (nextPlayer === AI) {
      this.legalMoves = { moves: [], forced: false };
      this.aiThinking = true;
      this._setStatus("AI Thinking\u2026", AI);
      setTimeout(() => this._runAiTurn(), 500);
    } else {
      this.legalMoves = generateMovesForPlayer(this.board, HUMAN);
      this._setStatus("Your Turn", HUMAN);
    }
  }

  _runAiTurn() {
    const move = getBestMove(this.board, AI, AI_SEARCH_DEPTH);
    this.aiThinking = false;

    if (!move) {
      this._endGame(HUMAN);
      return;
    }

    this._performMove(move, AI);
  }

  _endGame(winner) {
    this.gameOver = true;
    this.aiThinking = false;
    const playerWon = winner === HUMAN;
    this._setStatus(playerWon ? "You Win!" : "AI Wins", winner);
    this.audio.playGameOver(playerWon ? "win" : "loss");

    this.resultEyebrow.textContent = playerWon ? "Victory" : "Defeat";
    this.resultTitle.textContent = playerWon ? "You outplayed the engine." : "The engine holds the board.";
    this.resultBody.textContent = playerWon
      ? "A rare result against an 8-ply search — well played."
      : "Every line was calculated several moves deep. Try again with a fresh opening.";
    this._showOverlay(this.resultOverlay);
  }

  _updateScoreboard() {
    this.playerCapturesEl.textContent = String(this.captures[HUMAN]);
    this.aiCapturesEl.textContent = String(this.captures[AI]);
  }

  _logMove(move, player) {
    const files = "abcdefgh";
    const notate = (sq) => `${files[sq.c]}${BOARD_SIZE - sq.r}`;
    const label = player === HUMAN ? "You" : "AI";
    const isCapture = move.captured.length > 0;
    const arrow = isCapture ? "\u00d7" : "\u2192";
    const text = `${label}: ${notate(move.from)} ${arrow} ${notate(move.to)}${move.becomesKing ? " (K)" : ""}`;

    const li = document.createElement("li");
    li.textContent = text;
    if (isCapture) li.classList.add("move-capture");
    this.moveLogEl.appendChild(li);
    this.moveLogEl.scrollTop = this.moveLogEl.scrollHeight;
  }
}

/* ==========================================================================
   Bootstrapping
   ========================================================================== */

document.addEventListener("DOMContentLoaded", () => {
  // eslint-disable-next-line no-new
  new GameController();
});
