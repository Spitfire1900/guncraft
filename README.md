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
| WASD / Space / Shift / C | move, jump, sprint, crouch |
| Left click | attack or dig |
| Right click | dig, whatever you're holding |
| B / Q | place a block / switch block type |
| 1–9 or wheel | switch weapon |
| E | plant or defuse (hold) |
| G | drop the cube |
| Tab / Esc / M | scores, pause, mute |
| ~ | developer console (debug commands and cheats; type `help`) |

## Developer console

Press **~** during a match. It pauses the match while open. Type `help` for the full list. Highlights:
`give <weapon|all>`, `god`, `fly`, `infammo`, `instadig`, `speed <x>`, `tp base|cube|<name>|x y z`,
`kill enemies`, `freeze` (bots), `timescale <x>`, `skip <s>`, `rotate` (spawner parts), `spawners`,
`who`, `stats` (debug overlay), `minimap` (there is no minimap otherwise), `restart [seed] [mode]`. Tab completes; Up/Down recalls history.

## Rules

- You always spawn with just a pickaxe.
- Weapons are assembled from 2, 3 or 4 parts. More parts means more power.
- Every arrow, bullet and pellet knocks out the block it hits (base walls in Castle siege excepted).
- The Thunder Rail's bolt passes through every player in its path and bores through up to 3 blocks, losing a third of its power with each; a headshot always kills.
- The blunderbuss, rifle and rocket launcher (and rocket blasts) throw out thick black-powder smoke that drifts on the breeze and lingers for several seconds. It obscures the view for everyone, the shooter included, and bots can't make out anyone through it. The Thunder Rail's trail hangs in the air for 5 seconds.
- You step up one-block ledges without jumping. Crouching makes you harder for bots to spot and hides your name tag from enemies.
- On death up to 4 parts drop, in pairs from one weapon, highest tier first and at most two per tier (a tier gives more only when the others run out). Everything else is destroyed.
- Each part spawner always offers parts of the same weapon, and the part it shows changes every 2 minutes. Every part has a beacon, taller for bigger weapons, and faint when you already hold that part.
- Take the cube to the enemy target pad, hold E to plant, then keep it from being defused.
- 20 minutes, first to 3 detonations (configurable). A tie goes to 5 minutes of sudden death.

| Parts | Melee | Projectile |
| --- | --- | --- |
| 0 | Pickaxe | |
| 2 | Sword | Bow |
| 3 | War Hammer (smashes blocks), Power Drill (digs one block at a time, very fast) | Rifle |
| 4 | | Blunderbuss, Rocket Launcher (blows up blocks), Thunder Rail (pierces every player and up to 3 blocks) |

Ammo refills slowly at your base, or by picking up a part of a weapon you already have.

Sound is part of the game (headphones help): every weapon sounds different, and footsteps, shots
and impacts come from their direction, fading and dulling with distance.

## Game modes

Pick a mode in the menu, or add it to the address, for example `index.html?mode=castle`.
The brick modes are experiments in getting players to build and smash more. They add **F** (or
middle click) to raise a wall, and in economy modes **R** to trade 12 bricks for ammo.

| Mode | What changes |
| --- | --- |
| `classic` | The original rules above |
| `stamp_bunker` (default) | Walls from a refilling brick meter, flimsy and gone after 40 s. Planting gives attackers 24 bricks; defusers must see the cube |
| `castle` | Plentiful bricks, breakable base walls with team-only doors, and the bunker rules |
| `stamp` | The refilling brick meter only |
| `eco_bunker` | Plentiful bricks and the bunker rules |
| `economy` | Spawn with 16 bricks, keep half on death, digging pays triple |

## Code

- `js/sim/` — game rules, world, pathfinding and bots (no DOM, runs in Node). Tunables are in `config.js`.
- `js/client/` — Three.js rendering, HUD, sound and input.
- `js/sim/brick.js`, `brickbot.js` — the brick modes and how bots play them.
- `node test/rules.js` — rule checks.
- `node test/sim.js 3 medium expert` — headless bot-vs-bot matches for balancing.

[Three.js](https://threejs.org) r160 is vendored in `vendor/` (MIT).
