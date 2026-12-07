<img src="assets/icon.svg" width="64" height="64" alt="">

# guncraft

A blocky 5v5 arena game: scavenge weapon parts, grab the Golden Cube and plant it in the enemy base.
You and 4 CPU teammates play against 5 CPU opponents (Easy, Medium, Hard, Expert or Mixed).

## Play

**[▶ Play Guncraft in your browser](https://spitfire1900.github.io/guncraft/)** (desktop, keyboard and mouse)

Or open `index.html` from a local copy. There is no build step or install, and it works offline.
`index.html?demo` watches a bot play.

| Input | Action |
| --- | --- |
| WASD / Space / Shift | move, jump, sprint |
| Left click | attack or dig |
| Right click / Q | place a block / switch block type |
| 1–9 or wheel | switch weapon |
| E | plant or defuse (hold) |
| G | drop the cube |
| Tab / Esc / M | scores, pause, mute |

## Rules

- You always spawn with just a pickaxe.
- Weapons are assembled from 2, 3 or 4 parts. More parts means more power.
- On death your 3 most valuable items drop. Everything else is destroyed.
- Take the cube to the enemy target pad, hold E to plant, then keep it from being defused.
- 20 minutes, first to 3 detonations (configurable). A tie goes to 5 minutes of sudden death.

| Parts | Melee | Projectile |
| --- | --- | --- |
| 0 | Pickaxe | |
| 2 | Sword | Bow |
| 3 | War Hammer (smashes blocks) | Crossbow, Blunderbuss |
| 4 | Power Drill (bores 3×3 tunnels) | Rocket Launcher (blows up blocks), Thunder Rail |

Ammo refills slowly at your base, or by picking up a part of a weapon you already have.

Sound is part of the game (headphones help): every weapon sounds different, and footsteps, shots
and impacts come from their direction, fading and dulling with distance.

## Code

- `js/sim/` — game rules, world, pathfinding and bots (no DOM, runs in Node). Tunables are in `config.js`.
- `js/client/` — Three.js rendering, HUD, sound and input.
- `node test/rules.js` — rule checks.
- `node test/sim.js 3 medium expert` — headless bot-vs-bot matches for balancing.

[Three.js](https://threejs.org) r160 is vendored in `vendor/` (MIT).
