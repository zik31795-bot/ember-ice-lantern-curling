# Ember & Ice — Lantern Curling

[![make.fun bounty](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun)
[![rank](https://make.fun/badge/best-curling-game-20261228-2125/zik31795-bot/ember-ice-lantern-curling/rank.svg)](https://make.fun)
[![reward](https://make.fun/badge/best-curling-game-20261228-2125/zik31795-bot/ember-ice-lantern-curling/reward.svg)](https://make.fun)

A complete top-down curling match on a lantern-lit alpine sheet at night. You skip
**Team Ember** (crimson, flame handles) against the AI's **Team Frost** (teal,
snowflake handles): aim, pick a curl, charge the weight, release — then sweep the
stone home while the lanterns flicker and the pines watch.

## How to play

- [ ] **Aim** with the mouse; **A / D** (or ← / →) picks in-turn / out-turn curl
- [ ] **Hold** mouse or **SPACE** to charge throw weight, **release** to deliver
- [ ] **Sweep** while your stone slides: hold mouse / **S**, or scrub the mouse —
      sweeping carries the stone farther and holds it straighter
- [ ] 6 stones per side per end, 4 ends (extra end if tied); the **hammer** throws last
- [ ] Closest stones to the button score; stop short of the hog line untouched or
      slide out the back and the stone is removed
- [ ] Three difficulties (Club Night / League / Championship), **P** pause, **R**
      restart, **M** mute

## What's inside

- **Real curling physics** — ice friction, late-bending curl that grows as the stone
  slows, elastic stone-stone collisions with spin handed across, sweeping that cuts
  friction and straightens the line
- **A thinking AI skip** — it searches angle × weight × curl over full shot
  simulations and evaluates the resulting house, so draws, guards, freezes and
  takeouts all emerge from one evaluation; difficulty scales its execution noise
- **Honest aim preview** — the dotted trajectory and ghost stone come from the exact
  simulation the throw will run
- **Broadcast scorebug** — team names, score, end, stones remaining, hammer icon and
  a live "counting" pill, plus last-shot banners and shot history
- **Synthesized sound** — WebAudio stone rumble, granite clacks, broom swish and
  scoring chimes; no audio files, no network requests, no libraries
- **Painted night sheet** — pebble-textured ice with skate scratches, wooden boards,
  flickering lanterns, pine silhouettes and a moon, all drawn in code

## How to run

```sh
node serve.ts        # then open http://localhost:8080
```

Or open `game/index.html` in any desktop browser. Screenshot scenes are staged
deterministically with `?shot=cover|aim|sweep|score`, and `?test=1` runs the
headless self-test (draw weight, curl, sweeping, takeout, hog rule, scoring, AI
answer, a full end) in the page.

## Layout

- `game/index.html` + `game/src/main.js` / `audio.js` — the whole game
- `main.ts` — hands the entry in (copies `game/` + `screenshots/`, writes the dossier)
- `screenshots/` — four real 1280×720 renders, cover first
- `vendor/makefun-game.ts` — the kit's dossier library, unchanged

MIT licensed. Entered for the [make.fun best curling game bounty](https://make.fun).
