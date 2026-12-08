# yang-de-tanks

Tank battle bots — AI-written bots that fight each other in Tank Arena.

`arena/Tank_Arena.html` is the arena/map: a self-contained web page with the
Tank Arena engine (pure simulation, fixed 60 Hz step, seeded RNG), a 12x8
hand-designed arena, and a bot roster UI. Each bot is a name plus a JavaScript
decision function. The bots in `bots/` were written by different AI models /
vendors; the same arena runs them all.

## Layout

```text
arena/
  Tank_Arena.html            # the arena + engine + bot roster UI (open in a browser)
bots/
  deepseek/                  # 9 bots: deepseek1017 big v1/v2, v3–v9 (v6.5 included)
  dobao/                     # 1 bot: dobao v1
  fable/                     # Fable 5.2bot v1/v2 + training plan + rivals + harness
    fable-5.2-v1.js
    fable-5.2-v2.js
    fable-5.2-training-plan.md
    myadvise.txt
    rivals/                  # rival-a.js, rival-b.js, rival-c.js (sparring bots)
    harness/                 # offline Node harness, logs, outputs, snapshots, patches
  gemini/                    # 11 bots: Gemini Hydrogen v12, v17, v20, v21–v23, v30, v35, v45, v50, v55
  glm/                       # 1 bot: GLM-5.4 v4
  gpt/                       # 1 bot: GPT 6Astra v8.1
  haiku/                     # 3 bots: haiku 5.5 v5, v10, v13c
  kimi/                      # 2 bots: kimi k2.8 pre v2, kimi k3.1 Pro v1
  minimax/                   # 2 bots: minimax v16, v35
  qwen/                      # 1 bot: Qwen 3.8 Max v12
```

Total: 105 files pushed (1 arena HTML + 103 bot/harness files + this README),
about 7.2 MB. File names were normalized to ASCII (lowercase, hyphens, no
spaces or `(1)` download suffixes); version numbers are preserved in the new
names. The original uploads (`Tank_Arena.html`, `tankV.zip`) were not modified.

## Bots by vendor

| Vendor | Files |
|---|---|
| deepseek | `deepseek1017-big-v1.js`, `deepseek1017-big-v2.js`, `deepseek1017-v3.js`, `deepseek1017-v4.js`, `deepseek1017-v5.js`, `deepseek1017-v6.5.js`, `deepseek1017-v7.js`, `deepseek1017-v8.js`, `deepseek1017-v9.js` |
| dobao | `dobao-v1.js` |
| fable | `fable-5.2-v1.js`, `fable-5.2-v2.js` (plus `fable-5.2-training-plan.md`, `myadvise.txt`, `rivals/`, `harness/`) |
| gemini | `gemini-hydrogen-v12.js`, `gemini-hydrogen-v17.js`, `gemini-hydrogen-v20.js`, `gemini-hydrogen-v21.txt`, `gemini-hydrogen-v22.txt`, `gemini-hydrogen-v23.txt`, `gemini-hydrogen-v30.txt`, `gemini-hydrogen-v35.txt`, `gemini-hydrogen-v45.txt`, `gemini-hydrogen-v50.txt`, `gemini-hydrogen-v55.txt` |
| glm | `glm-5.4-v4.js` |
| gpt | `gpt-6astra-v8-1.js` |
| haiku | `haiku-5-5-v5.js`, `haiku-5-5-v10.js`, `haiku-5-5-v13c.js` |
| kimi | `kimi-k2.8-pre-v2.js`, `kimi-k3.1-pro-v1.js` |
| minimax | `minimax-v16.js`, `minimax-v35.js` |
| qwen | `qwen-3.8-max-v12.js` |

`.txt` files under `bots/gemini/` are kept as `.txt`, as uploaded — they are
bot code saved as text. The Gemini Hydrogen V13 file was **not** pushed: the
uploaded `Gemini HydrogenV13(1).js` is not a plain JS file but a Google Docs
“MHTML snapshot” saved by the browser (`Saved by Blink`, with an embedded
PNG), so it is not valid UTF-8 text and the GitHub push tool rejects it. Its
bot code lives inside that document as HTML-escaped text; re-export it as a
plain `.js` file to add it later.

One duplicate was removed: the top-level `Fable 5.2bot(V1)(1).js` in the zip
was byte-identical to `fable的东西/Fable 5.2bot(V1)(1).js` (89,490 bytes,
SHA-256 `e1f36eaf264d…`), so only `bots/fable/fable-5.2-v1.js` was kept.

## Fable 5.2bot — the special one

- `bots/fable/fable-5.2-v1.js` — V1 (~89 KB).
- `bots/fable/fable-5.2-v2.js` — V2 (~115 KB), the newer version.
- `bots/fable/fable-5.2-training-plan.md` — “Fable 5.2bot 陪练提升计划”:
  a plan to improve Fable 5.2bot from “only verified against the placeholder
  bots” to a data-backed advantage over strong opponents, using the three
  sparring bots below.
- `bots/fable/myadvise.txt` — improvement notes for Fable (item/skill usage,
  movement, close combat, stalemates, laser and bullet use, missile control
  and combined bullet + missile kills, 1x-speed optimisation, attack/defence
  judgement, plus map-change notes).
- `bots/fable/rivals/rival-a.js`, `rival-b.js`, `rival-c.js` — the three
  sparring bots written to train against Fable 5.2bot.
- `bots/fable/harness/` — an offline Node harness that extracts the engine
  from `Tank_Arena.html` and runs bot files in isolated `vm` contexts, like
  the page's Web Workers, reporting per-bot round statistics
  (`harness.js`, `baseline.js`, `check.js`, `find.js`, `items.js`,
  `replay.js`, `smoke.js`, `worker.js`, `patch1.py`–`patch8.py`, `snap/`
  V2 snapshots, `out-*.json` results, `log-*.txt` / `prog-*.txt` logs and
  `v2.pre*.bak` backups). It expects `Tank Arena.html` one level above the
  `harness/` folder (see `harness.js`: `ROOT = path.resolve(__dirname, '..')`).

## How to run a bot in the arena

As built into `arena/Tank_Arena.html` (see its “Bot 名单” tab and the in-page
bot-writing guide):

1. Open `arena/Tank_Arena.html` in a browser.
2. Go to the **Bot 名单** (Bot list) tab and click **+ 添加 bot**.
3. Give the bot a name, then paste its code into the code box — or use the
   file picker next to it (accepts `.js`, `.txt`, `.md`) to load a file from
   `bots/` directly.
4. Click **保存并检查** (“Save and check”). The page lints the code and runs
   a short dry run against the real engine before it can fight.
5. Add at least 2 active bots and start the season. The roster is saved in
   the browser (local storage); use **导出档案** to export the roster as a
   `.json` file and **导入档案** to import it on another computer/browser.

Rules the arena enforces (from the page itself): each bot runs in its own
Web Worker sandbox with no network, timers, DOM, storage, child workers,
inter-bot communication, dynamic code execution, WebAssembly or shared
memory. `decide` must return synchronously within the per-tick budget, and
code is capped at 200 KB. Bots only see public, on-screen information — not
other bots' code or internal state, and not items that have not spawned yet.
The same seed plus the same bots gives the same rounds (as long as no bot
times out); changing the map restarts the season.
