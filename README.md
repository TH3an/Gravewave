<p align="center"><img src="screenshots/logo.png" alt="GRAVEWAVE" width="720"></p>

<p align="center"><strong>Made by thunthean</strong></p>

A browser zombie-wave FPS. Hold outpost 13 against escalating waves of the undead.

<<<<<<< HEAD
## Screenshots

**Main menu** — bestiary, field manual and calibration

![Main menu](screenshots/menu.png)

**Mid-wave gameplay** — wave counter, vitals and ammo HUD

![Gameplay](screenshots/gameplay.png)

**Between waves** — pick an upgrade without stopping the fight (auto-selects after 30 s)

![Upgrade picker over gameplay](screenshots/upgrade.png)

**Karambit equipped** — the secondary melee weapon

![Karambit](screenshots/knife.png)
=======
>>>>>>> 49bb7f8393a71ee79aa27f32c058ab8dd7a39fcf

## Play

Double-click `index.html`, or launch it with Node:

```powershell
node server.js        # serves http://localhost:8000 and opens your browser
```

Options: `PORT=3000 node server.js` for another port, `NO_OPEN=1 node server.js` to skip opening the browser.

## Controls

| Input | Action |
|---|---|
| W A S D | Move |
| Mouse | Aim |
| Left click | Fire (hold for auto) / knife swing |
| Right click | Aim down sights |
| 1 / 2 / Q / V | Rifle / knife / quick swap |
| R | Reload |
| Shift | Sprint |
| Space | Jump |
| 1 2 3 | Choose an upgrade between waves |
| F | Toggle FPS counter |
| M | Mute |
| Esc | Pause |

## Features

- 9 enemy types with distinct models and behaviours: Shambler, Sprinter, Crawler, Spitter, Brute, Screamer, Stalker, Bloater, and the Abomination boss.
- Escalating wave system: each wave brings more, tougher and faster enemies.
- Between-wave upgrades chosen on the fly while the next wave is already attacking (30 s auto-select if you don't pick).
- Rifle with a phased reload animation, plus a karambit as a secondary weapon.
- Height-aware movement: vault low cover, stand on barriers.
- Procedural audio and textures: no external assets besides Three.js and the fonts.

## Tech

- Three.js, vendored at `vendor/three.min.js` (works offline).
- Plain HTML / CSS / JavaScript, no build step.
- Zero-dependency Node.js static server in `server.js`.

## Credits

Made by thunthean.

Fonts: Nosifer and Chakra Petch (SIL Open Font License, see `fonts/OFL.txt`).
3D library: [Three.js](https://threejs.org) (MIT License).
