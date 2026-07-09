# Checkmate Draughts — Player vs. Unbeatable AI

A fully client-side Checkers (American/English draughts) game where you play
against an AI opponent driven by a **Minimax search with alpha-beta pruning**,
searching 6–8 plies deep. No frameworks, no build step, no dependencies —
just an HTML5 `<canvas>` board, modern CSS, and modular vanilla JavaScript.

![status](https://img.shields.io/badge/build-static%20site-8a6e1c) ![license](https://img.shields.io/badge/license-MIT-c9a227)

## Features

- **Standard American Checkers rules** — forced captures, mandatory
  multi-jump chains, backward jumping for men, and king promotion on the
  back row.
- **Unbeatable AI engine** — Minimax + alpha-beta pruning at a configurable
  6–8 ply depth, with capture-first move ordering and a multi-layered
  evaluation function (material, center control, back-row preservation,
  edge safety, and advancement).
- **HTML5 Canvas rendering** — crisp, theme-aware board and pieces, with
  click-to-pixel coordinate translation, selection highlighting, and legal
  move indicators.
- **Full audio system** — looping background music and four distinct sound
  effects (select, move, capture, game over), built on the Web Audio API
  with automatic synthesized fallbacks if no audio files are present.
- **Responsive, dark, "wood & brass" themed UI** with a live match log and
  capture scoreboard.

## Live demo

Open `index.html` in any modern browser — there is no build step or server
requirement (see [Installation](#installation) below for the one caveat
around ES module loading).

## File structure

```
checkers-ai/
├── index.html              # Page shell: canvas, HUD, overlays, script/style links
├── styles.css               # Dark "wood & brass" theme, layout, responsive rules
├── script.js                 # All game logic (see breakdown below)
├── README.md                  # You are here
└── assets/
    └── audio/
        └── README.md            # Optional-audio-file guide (bgm.mp3, move.mp3, etc.)
```

`script.js` is a single ES module organized into six clearly separated
sections, in dependency order:

1. **Constants & board geometry** — board size, player identifiers, square
   parity rules, AI search depth constant.
2. **Core rules engine** — board creation, cloning, simple-move and
   jump-sequence generation, forced-capture enforcement, move application,
   and win detection.
3. **AI engine** — the evaluation function and the Minimax/alpha-beta search.
4. **Audio engine** — the `AudioEngine` class (file playback + synthesized
   fallback).
5. **Renderer** — the `BoardRenderer` class (all canvas drawing).
6. **Game controller** — the `GameController` class, which is the state
   machine wiring user input, the rules engine, the AI, the renderer, and
   the audio engine together.

## Installation

No package manager, bundler, or dependencies are required.

### Option A — open directly

```bash
git clone https://github.com/your-username/checkmate-draughts.git
cd checkmate-draughts
open index.html      # macOS
# or just double-click index.html in your file explorer
```

> **Note:** `script.js` is loaded as an ES module (`<script type="module">`).
> Most browsers restrict `file://` module loading for security reasons, so
> if double-clicking the file results in a blank board, use Option B instead.

### Option B — local static server (recommended)

Any static file server works. A couple of zero-install options:

```bash
# Python 3
python3 -m http.server 8000

# Node.js (no install, uses npx)
npx serve .
```

Then open `http://localhost:8000` in your browser.

### Adding real audio (optional)

The game ships fully playable with **synthesized** background music and
sound effects generated on the fly by the Web Audio API — no audio files
are required. To use your own recordings instead, drop MP3 files into
`assets/audio/` using the exact names documented in
[`assets/audio/README.md`](assets/audio/README.md) (`bgm.mp3`, `select.mp3`,
`move.mp3`, `capture.mp3`, `gameover.mp3`). No code changes are needed —
the loader picks them up automatically and only falls back to synthesized
audio if a file is missing or fails to load.

## How to play

1. Click **Start Game / Enable Audio** — this single click also satisfies
   browsers' autoplay policies and unlocks sound.
2. You control the light pieces (bottom of the board); the AI controls the
   dark pieces (top).
3. Click one of your pieces to select it — legal destination squares light
   up. Click a highlighted square to move.
4. If any of your pieces can capture, the engine **forces** you to capture
   — non-capturing moves are hidden until no captures remain. Multi-jumps
   must be completed with the same piece.
5. A man reaching the far row is crowned a king (marked "K") and can then
   move and capture diagonally in all four directions.
6. The game ends when a player has no legal moves remaining.

## The core game loop: Minimax with alpha-beta pruning

The AI treats each turn as a two-player, zero-sum search problem: it wants
to maximize its own advantage while assuming you will always play your
strongest reply.

### 1. Move generation

`generateMovesForPlayer(board, player)` walks every piece belonging to
`player` and produces one of two move sets:

- If **any** piece has a legal capture, the function returns *only* capture
  sequences (the forced-jump rule). Each sequence already encodes a full
  multi-jump chain — `findJumpSequences` recursively continues jumping with
  the same piece until no further capture is available or the piece is
  promoted mid-chain (which, per the rules, ends the turn immediately).
- Otherwise, it returns simple one-step diagonal moves.

This means every element of `moves` is a single, atomic, fully-legal turn —
the search tree never has to reason about "partial" jumps.

### 2. The recursive search

```js
function minimax(board, depth, alpha, beta, playerToMove, aiPlayer) {
  const { moves } = generateMovesForPlayer(board, playerToMove);

  if (moves.length === 0) {
    // No legal moves = that player has lost this line of play.
    return /* large score favoring the other side */;
  }
  if (depth === 0) {
    return evaluateBoard(board, aiPlayer);
  }

  const maximizing = playerToMove === aiPlayer;
  for (const move of orderMoves(moves)) {
    const nextBoard = applyMove(board, move);
    const score = minimax(nextBoard, depth - 1, alpha, beta,
                           opponentOf(playerToMove), aiPlayer);
    // update best score, then update alpha or beta
    // and break out of the loop early if beta <= alpha (pruning)
  }
}
```

At every ply the search alternates between **maximizing** nodes (the AI's
turn — pick the move with the highest resulting score) and **minimizing**
nodes (the human's turn — the AI assumes you'll pick the move that's worst
for it). **Alpha-beta pruning** tracks the best score the maximizer can
already guarantee (`alpha`) and the best score the minimizer can already
guarantee (`beta`); the instant a branch can no longer beat what the other
side already has available elsewhere in the tree, the search abandons that
branch (`beta <= alpha`) without evaluating it further. This typically cuts
the number of positions explored by an order of magnitude or more without
changing the final answer, which is what makes a full 6–8 ply search
practical in-browser.

Captures are searched first (`orderMoves` sorts by chain length,
descending), because strong forcing moves tend to tighten the alpha-beta
window fastest, which improves pruning efficiency in the remaining
branches.

### 3. The evaluation function

Leaf nodes (`depth === 0`, or a position with no legal moves) are scored by
`evaluateBoard`, a weighted sum of several signals, computed for every
piece on the board:

| Signal                  | What it rewards                                                        |
|--------------------------|--------------------------------------------------------------------------|
| **Material**             | Men are worth 100 points, kings 155 — kings are strictly more valuable. |
| **Center control**       | Pieces nearer the board's center are worth more; they have more mobility and more capture options in every direction. |
| **Back-row preservation**| Men still sitting on the player's own home row are bonus-weighted, since an intact home row denies the opponent easy king promotions. |
| **Edge safety**          | Pieces on the outer columns (`a`/`h` files) can only be captured from one diagonal instead of two. |
| **Advancement**          | Men closer to the promotion row score progressively higher, encouraging forward pressure. |
| **Capture threats**      | A small bonus/penalty based on whether the position currently forces a capture in the AI's favor. |

A win/loss at any depth is scored as a very large value (offset by the
remaining search depth), so the AI always prefers a forced win in fewer
moves over a forced win in more moves, and a delayed loss over an
immediate one.

### 4. Choosing and applying the move

`getBestMove(board, aiPlayer, depth)` runs one top-level pass across all of
the AI's legal moves (skipping the search entirely if there's only one
legal move — e.g. a forced single capture), keeping the highest-scoring
move as `alpha` improves. The `GameController` calls this inside a
`setTimeout(..., 500)` after your move completes, both to display the
"AI Thinking…" status and to avoid the AI appearing to move instantly.

## Browser support

Any evergreen browser with support for ES modules, `<canvas>`, and the Web
Audio API (all current versions of Chrome, Firefox, Safari, and Edge).

## License

MIT — do anything you like with this, attribution appreciated but not
required.
