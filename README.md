# CREWLIKE

A browser-based, multiplayer **Among Us–style** social-deduction game. Node.js
WebSocket server + HTML5 canvas client, no build step, no external runtime assets.

![gameplay: top-down spaceship with cartoon crewmates](https://img.shields.io/badge/status-playable-38fedc)

## Run it

```bash
npm install
npm start
```

Then open **http://localhost:3000**. To play with friends on the same network,
share your machine's LAN IP (e.g. `http://192.168.1.42:3000`) and the 4-letter
game code. Playing solo? Add **bots** in the lobby — you need at least 3 players.

## How to play

- **Host** a game or **join** with a code. The host sets impostor count, task
  count, kill cooldown, and meeting timers.
- **Crewmates** win by completing every task or voting out all impostors.
- **Impostors** win by reaching numeric parity with the crew — kill, sabotage
  the lights, and hop through vents without getting caught.

### Controls

| Key | Action |
| --- | --- |
| `WASD` / arrows | Move |
| `E` / `Space` | Use task · fix lights · call emergency meeting |
| `R` | Report a body |
| `Q` | Kill (impostor) |
| `F` | Vent (impostor) |
| `X` | Sabotage lights (impostor) |

## Features

- Authoritative server: rooms, roles, kills, meetings, ranked voting (ties,
  skips, non-voters), task progress, sabotage, and win detection.
- Client-side movement with server walkability validation and remote
  interpolation; fog-of-war vision that differs for crew vs. impostor and
  collapses when the lights are sabotaged.
- 11 distinct task minigames (wiring, card swipe, asteroids, keypad, fuel,
  manifolds, shields, data upload, scan…).
- Meeting room with live chat, click-to-vote, vote reveal, and an animated
  ejection cutscene ("… was The Impostor").
- Server-driven bots that pathfind the ship so you can test or play solo.
- Ghosts, emergency meetings, host migration, and rematch support.

## Architecture

| File | Role |
| --- | --- |
| `server.js` | HTTP static server + WebSocket game server (authoritative) |
| `public/shared.js` | Map geometry, task/vent/station tables, shared math (loaded by both sides) |
| `public/client.js` | Rendering, input, prediction, minigames, meeting UI, cutscenes |
| `public/index.html` / `style.css` | UI shell and chunky retro-space styling |

The server ticks at 20 Hz and broadcasts snapshots at 10 Hz. Clients own their
own position (validated against the walkable map) and interpolate everyone else.
Only living players receive live positions; ghosts are sent separately so the
alive can't see the dead.
