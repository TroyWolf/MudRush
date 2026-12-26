<h1 align="center">MudRush</h1>

<p align="center"><strong>Capture the flag, summer-camp style. No guns, just tag.</strong></p>

<p align="center">
  <a href="https://mudrush.app"><strong>▶ Play now at mudrush.app</strong></a>
</p>

<p align="center">
  <a href="https://mudrush.app"><img src="docs/screenshot.jpg" alt="MudRush gameplay: a first-person view of the Red team's flag on a sunny camp field, with players racing past hay bales and a red barn" width="800"></a>
</p>

## What is MudRush?

MudRush is a fast, friendly capture-the-flag game you play right in your web browser. Two teams, Red and Blue, race across a sunny summer-camp field full of barns, fences and hay bales. Sneak into enemy territory, grab their flag, and run it home.

There's no shooting. On your half of the field you **lunge to tag** intruders, and anyone you tag gets **stuck in the mud** until a teammate runs over and pulls them out.

- **Nothing to install.** Open the page, type a name and hit Play.
- **Play solo or with friends.** Computer players fill every empty spot, so a match is always ready. When a friend joins, they take a bot's place.
- **Quick matches.** First team to 3 captures wins, and a game lasts 6 minutes at most.

## How to play

**Win the game:** steal the other team's flag and carry it back to the glowing ring at your own base. First team to **3** captures wins. If time runs out, the team that's ahead wins. A tie goes to **sudden death**, where the next capture wins.

**Tag intruders:** click to lunge forward. You can tag an enemy who is on **your half** of the field, or anyone carrying **your flag**, wherever they are. The grass is warm-tinted on Red's side and cool-tinted on Blue's, and a badge at the bottom of the screen always shows whose turf you're on.

**Stuck in the mud:** a tagged player can't move for 5 seconds. A teammate who touches you frees you right away, so press **F** to call for help. After you climb out, you have a moment of safety to get away.

**Fumbles:** if a flag carrier is tagged, they drop the flag. Either team can then race for it, and if nobody picks it up, it goes home on its own after a few seconds.

**Power-ups:** four pads on the field hand out an item every 20 seconds. You can carry one at a time:

- ⚡ **Speed Boost:** run faster with unlimited sprint for 5 seconds.
- 🟤 **Mud Bomb:** throw a sticky puddle that slows down *anyone* who runs through it, your own team included.

**Watch your step:** a muddy creek runs down the middle of the field. Cross on the bridges, or wade through slowly.

<p align="center">
  <img src="docs/lobby.jpg" alt="The MudRush lobby, where you pick a name, team and team size before pressing Play" width="640">
</p>

## Controls

| Input | Action |
|---|---|
| W A S D | Run |
| Mouse | Look around |
| Shift (hold) | Sprint (uses stamina) |
| Space | Jump over fences, hay bales and crates |
| Left click | Lunge and tag |
| Right click or Q | Use your item |
| F | Call for help |
| V | Switch between the chase view and first person |
| Tab | Scoreboard |
| Esc | Pause menu: resume, or leave the match |

## Tips

- **Save your stamina.** Sprinting drains it fast. Keep some for the run home with the flag.
- **Rescue your teammates.** A stuck teammate is a missing defender. Freeing them is often worth more than chasing.
- **Hop, don't detour.** Jumping a fence or hay bale is usually faster than running around it.
- **Aim your mud bombs.** A puddle in front of a fleeing flag carrier is perfect. A puddle in your own path is not.
- **Watch the flag badges** at the top of the screen. They tell you when your flag is in danger.

---

## For developers

MudRush is open source and written in TypeScript: a Node game server and a Three.js browser client.

![License: MIT](https://img.shields.io/badge/license-MIT-green) ![TypeScript](https://img.shields.io/badge/TypeScript-5-blue) ![Three.js](https://img.shields.io/badge/Three.js-0.188-black)

### Run it locally

Requires Node.js 20.19+ or 22.12+.

```bash
npm install
npm run dev
```

Open http://localhost:5173, type a name, pick a team size and click **Play**. Others on your network can join at `http://<your-ip>:5173`.

### Host a game

```bash
npm run build      # builds the client into packages/client/dist
npm start          # one server on port 8080 serves the page and the game
```

Players open `http://<host>:8080`. To play over the internet, put it behind a reverse proxy with HTTPS. The client connects to `wss://<host>/ws` on the same address that served the page, or to another server with `?server=ws://host:port/ws`.

| Environment variable | Meaning |
|---|---|
| `PORT` | Port to listen on (default 8080) |
| `TEAM_SIZE` | Default players per team (default 3; 0 = no bots). The first player to join can change it from the lobby. |

### Project layout

```
packages/shared   Code used by both server and client: field layout and collisions, runner movement, tag rules, mud bombs, network messages
packages/server   Node server: authoritative 30 Hz simulation, teams, match flow, tags with lag compensation, rescues, flags, power-ups, team bots (bot.ts)
packages/client   Vite + Three.js: toon-shaded rendering, chase camera and first-person view, prediction, HUD, effects, synthesized audio and announcer
```

### How it works

- **The server decides everything.** Clients send only inputs (movement, look direction, sprint, jump, lunge, use item), each with a sequence number. The server runs `stepRunner` from `shared`, resolves tags, rescues, flags and power-ups, and sends a snapshot 30 times a second.
- **Client prediction.** Each client runs the same `stepRunner` on its own runner, so movement responds instantly. When a snapshot arrives, the client takes the server's state and replays the inputs the server hasn't processed yet.
- **Interpolation.** Other runners are drawn 100 ms in the past, smoothed between snapshots.
- **Lag compensation.** When you lunge, the server also checks where your target was when you saw them: your ping plus the 100 ms delay, up to 200 ms back. Close calls go your way.
- **Bots.** Each team's first bot defends and the others lean toward attacking. Every bot drops what it's doing to chase a carrier who has its flag, rescue a stuck teammate nearby, recover a dropped flag, or grab a power-up. They are deliberately imperfect (slower to react, a little slower on their feet, and sometimes they miss) so people can beat them. To change the difficulty, edit the `BOT` numbers at the top of `packages/server/src/bot.ts`.
- **Sound.** All sounds are synthesized with Web Audio. The announcer uses the browser's built-in speech and can be turned off in the lobby.

To change the field, edit `packages/shared/src/map.ts`. The Red half is described once and mirrored onto the Blue half. Tests check that spawns, flags and pads stay clear of obstacles.

### Link preview image

`packages/client/public/og.jpg` is the picture shown when someone shares a link to the game. It is drawn from the game's own models by a page that only exists in development. To change it, edit `packages/client/og.html` (text) or `packages/client/src/og.ts` (scene), view it at http://localhost:5173/og.html while `npm run dev` is running, then capture it with Chrome and ImageMagick:

```bash
google-chrome --headless --hide-scrollbars --window-size=1200,800 --force-device-scale-factor=2 \
  --virtual-time-budget=8000 --screenshot=/tmp/og.png http://localhost:5173/og.html
convert /tmp/og.png -crop 2400x1260+0+0 +repage -resize 1200x630 -strip -quality 86 packages/client/public/og.jpg
```

Then raise the `?v=` number on both image tags in `packages/client/index.html`, because apps cache previews. The tags point at `https://mudrush.app`, so change them if you host your own copy.

### Tests

```bash
npm test           # unit tests (movement, rules, protocol) and server tests (tags, rescues, flags, overtime, power-ups, bots: includes a simulated 3-minute bot match)
npm run typecheck
```

## License

MIT. See [LICENSE](LICENSE).
