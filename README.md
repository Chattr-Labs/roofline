# Roofline

A self-hosted companion app for [WLED](https://kno.wled.ge/), made for permanent holiday lights.
WLED stays on the controller, unmodified. Roofline handles the looks, palettes, playlists, schedule
and pixel map.

Roofline is not an official WLED product.

![Tonight: the lights on a picture of the house, one-tap looks](docs/screenshots/tonight.png)

| Looks and palettes | Schedule |
| --- | --- |
| ![Looks](docs/screenshots/looks.png) | ![Schedule](docs/screenshots/schedule.png) |
| **Playlists** | **Look editor** |
| ![Playlists](docs/screenshots/playlists.png) | ![Look editor](docs/screenshots/look-editor.png) |

## What it does

- **Tonight**: see the lights overlaid on a picture of your house, pick a look for both rooflines or just
  one, brightness, on/off, back to the schedule.
- **Looks** say exactly what each roofline does (effect, every slider, palette, colors), the same on
  both rooflines or different for each, and a named section can get its own look. Named palettes;
  WLED's built-in palettes stay hidden unless you star them.
- **Look editor**: one page to browse every effect with live strips, pick or create a palette, set
  colors, motion and spacing, and watch it on the house, plus "Try on the real lights" for 20
  seconds. Previews run WLED's own effect code compiled to WebAssembly, pinned to the controller's
  firmware release. Each effect says where its colors come from (palette, palette plus a
  background, your colors, or its own), and only the color slots it uses are shown. Star your
  favorite effects to make them easier to find.
- **Public effect gallery** at <https://rschuetzler.github.io/roofline/>. I was tired of standing
  in front of my house to figure out what each effect did. It has the look editor's controls
  (palettes against colors, lights per pixel, dark gap) on a sample house, no controller needed.
- **Playlists**: ordered with durations, fade, shuffle, repeat or hold. Run by the server.
- **Schedule**: date rules by priority (e.g. day after Thanksgiving to Jan 1), Home Assistant
  triggers ("game day"), a fallback look, on at sunset, off at a set time (later on weekends),
  and optionally on in the morning until sunrise.
  Picking a look by hand holds until the lights next turn off.
- **Camera scan**: a phone on a tripod maps every pixel's position for the preview. The lights
  blink Gray-code patterns over DDP and the browser decodes them. Unseen pixels are filled in.
- **Home Assistant** over MQTT discovery: house light, one light per roofline, a look list,
  "follow schedule", current look, and a switch per schedule trigger.
- **Changed outside Roofline** banner when someone uses the WLED app, with one-tap re-apply.
  Roofline never fights it in a loop.

## Try it without hardware

Requires Node 24 and pnpm (the repo pins both in `mise.toml`).

```sh
git submodule update --init --depth 1   # WLED source, for the effect previews
pnpm install
pnpm build:fx       # compile WLED's effects to WebAssembly (uses Docker if emcc is not installed)
pnpm dev            # server with a built-in mock WLED controller + Vite
pnpm dev --host     # same, reachable from other devices on your network
```

Without `pnpm build:fx`, `pnpm dev` and `pnpm test` still work (previews fall back to an approximation and the WebAssembly tests are skipped), but `pnpm build` needs it.

Open http://localhost:5173. The mock controller starts with sample looks, palettes, a schedule,
a playlist and a sample map, and has a simulated camera so the whole scan can be tried on a
desktop.

## Run it for real

```sh
cp docker/compose.yaml ~/roofline/compose.yaml   # edit WLED_HOST, TZ, LATITUDE, LONGITUDE
docker compose up -d --build
```

| Variable | Meaning |
| --- | --- |
| `WLED_HOST` | Controller address (`192.168.1.50`), or `mock` |
| `PORT`, `HOST` | Where the server listens (default `8080`, `0.0.0.0`) |
| `DATA_DIR` | SQLite database and photos (default `/data` in Docker). Back it up. |
| `MQTT_URL` | e.g. `mqtt://user:pass@homeassistant.local:1883` to enable Home Assistant |
| `TZ`, `LATITUDE`, `LONGITUDE` | First-run defaults for sunset times (editable in Setup) |
| `ROOFLINE_PASSWORD` | Optional. Ask for this password before showing anything; each device stays signed in for a year or until it changes. `ROOFLINE_PASSWORD_FILE` reads it from a file (Docker secrets) |
| `TRUST_PROXY` | Behind a reverse proxy: the number of proxies in front of Roofline (usually `1`) or their addresses. Then the password's limit of 10 wrong tries per 15 minutes counts each visitor separately instead of everyone behind the proxy together. Only set it if Roofline can't be reached except through the proxy, or visitors can fake their address |
| `ALLOWED_HOSTS` | Comma-separated host names to answer to, replacing the default: IPs, localhost, this machine's name and `.local`/`.lan`/`.ts.net` names |
| `APPLY_ON_START` | `0` to not push state when the server starts |
| `LOG_LEVEL` | `debug` logs every payload sent to WLED |

Notes:

- The container must reach the controller over HTTP and UDP 4048 (DDP, used by the scan). Host
  networking is the simple option.
- The camera scan needs HTTPS (browsers only allow the camera on secure pages). Put Roofline
  behind your reverse proxy, or run `tailscale serve --bg 8080` and open the `https://….ts.net`
  address on your phone.
- Give the controller a fixed IP address.
- With `ROOFLINE_PASSWORD` set, use HTTPS if Roofline is reachable from outside your home: over
  plain HTTP the password and session cookie cross the network unencrypted. Home Assistant talks
  to Roofline over MQTT, so it needs no password.
- The root `docker-compose.yml` is an example homelab setup: a Portainer stack behind a shared
  Traefik router, limited to the home network. It builds without the WLED submodule checked out
  (the Dockerfile fetches the pinned commit).
- Roofline adds its palettes to WLED's custom palette slots after any you already have, and never
  overwrites palettes it did not create. Your WLED presets are left alone, but Roofline does not
  use them: if a Home Assistant automation applies WLED presets, turn it off once Roofline owns
  the lights.

## Check your controller

```sh
node scripts/verify-wled.ts 192.168.1.50           # read-only checks
node scripts/verify-wled.ts 192.168.1.50 --write   # also write tests; lights stay off, state is restored
```

## Development

```
apps/server/        Fastify API + WebSocket, scheduler, playlists, WLED client, MQTT bridge
apps/web/           React app (Vite)
packages/shared/    Types, look-to-WLED compiler, schedule logic, scan encoder/decoder (pure, tested)
packages/mock-wled/ Fake controller (JSON API, live stream, palette uploads, DDP, fake camera)
packages/fx-wasm/   WLED's effect engine (submodule, unmodified) compiled to WebAssembly
scripts/            Controller check, scan re-decoder, effect color measurement
docs/               How it works, WLED API notes, screenshots
```

```sh
pnpm test        # unit + integration tests (server runs against the mock)
pnpm typecheck
pnpm build       # web app into apps/web/dist, served by the server
```

The server and shared code run directly on Node's TypeScript type stripping; there is no build
step outside the web app. See [docs/architecture.md](docs/architecture.md) for the design rationale,
data model and how each part works, and [docs/wled.md](docs/wled.md) for the WLED API and what was
verified on real hardware.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[EUPL-1.2](LICENSE), matching WLED. See [NOTICE](NOTICE).
