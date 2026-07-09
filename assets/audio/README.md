# Audio assets

Drop optional audio files into this folder to replace the game's built-in
synthesized sounds. The game works perfectly well with **no files at all** —
`AudioEngine` in `script.js` detects missing/failing files and transparently
falls back to tones generated with the Web Audio API, with no console errors
either way.

If you'd like to use real recordings instead, add files with these exact
names (any bitrate/quality is fine, `.mp3` is assumed by the loader):

| File           | Used for                                   |
|----------------|---------------------------------------------|
| `bgm.mp3`      | Looping background music                    |
| `select.mp3`   | Selecting a piece                            |
| `move.mp3`     | A non-capturing move                         |
| `capture.mp3`  | Capturing an opponent's piece                |
| `gameover.mp3` | End of game (win, loss, or draw)             |

No code changes are required — `script.js` looks for these exact paths
under `./assets/audio/`.
