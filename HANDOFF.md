# Roofline: hand-off plan

A self-hosted companion web app for WLED. WLED stays on the controller as the backend, unmodified. Roofline owns the looks, palettes, playlists, schedule and pixel map, and pushes complete state to WLED over its API.

This document is written for whoever builds it next, human or coding agent. It is tool-neutral; rename it `AGENTS.md` or `CLAUDE.md` if your agent expects one.

"Roofline" is a working name. Whatever the final name, it must not imply an official WLED product.

---

## 1. Why this exists

The owner runs permanent holiday lights on two rooflines from one WLED controller (a QuinLED Dig-Quad). WLED's own UI causes four recurring problems:

1. Switching effects changes the selected colors (effect defaults, palettes overriding color slots).
2. Custom palettes cannot be named and sit below dozens of built-ins.
3. Upper and lower rooflines sometimes split and sometimes don't, because UI edits apply to whichever segments are selected and presets capture that selection.
4. Presets and playlists are snapshots of live state and are awkward to manage.

The fix is architectural, not cosmetic: **the app is the source of truth, and every apply sends the full state for every segment.** WLED presets and playlists are not used.

## 2. Goals and non-goals

**Goals for v1**

- Named looks, each stating explicitly what the upper and lower roofline do.
- Named palettes, with WLED's built-ins hidden by default.
- A preview that draws the lights at their real positions on a photo of the house.
- Camera scan from a phone to map every pixel's position.
- A date-based schedule with a fallback look.
- Home Assistant integration simple enough for a non-technical family member: on/off, pick a look by name, return to schedule.
- Playlists (ordered looks with durations).

**Goals after v1**

- Effect previews that run without touching the lights, using WLED's own effect code compiled to WebAssembly.
- Per-section colors (different look on each gable).
- Multiple controllers and other people's houses.

**Non-goals**

- No WLED firmware fork or usermod.
- No music sequencing (that is xLights' job).
- No cloud service or accounts.

## 3. Design reference

The `design/` folder holds the mockups as `.dc.html` files. They are design-canvas source, not runnable app code: they need the design tool's runtime (`support.js`, not in this repo), and opened directly in a browser they show unfilled `{{placeholders}}`. The markup, colors, copy and layout are still the spec. `docs/screenshots/` shows the built app. Read them before building each screen.

| File | Screen | Notes |
| --- | --- | --- |
| `Main.dc.html` | Tonight | House preview, Both / Upper / Lower target, one-tap looks, brightness, off |
| `Looks.dc.html` | Looks and palettes | Look cards, named palettes, look editor with "Same as upper" |
| `Effects.dc.html` | Effects | Animated effect grid, on-house preview, "Try on the real lights" (since folded into the look editor; see section 13) |
| `Playlists.dc.html` | Playlists | Ordered steps, cycle timeline, order / fade / repeat |
| `Schedule.dc.html` | Schedule | Year strip, date rules by priority, on/off times, Home Assistant hand-off |
| `Scan.dc.html` | Camera scan (phone) | Step 2 of 3, progress, guidance |
| `MapReview.dc.html` | Map review | Scanned pixels, unseen-pixel warning, named sections |
| `HomeAssistant.dc.html` | Home Assistant card | Target experience inside a Home Assistant dashboard |
| `House.dc.html` | House preview component | Stand-in drawing; the real one draws mapped pixels over a photo |

**Design tokens**

| Token | Value |
| --- | --- |
| Background | `#0F1216` |
| Panel | `#171B21` |
| Raised control | `#1D232B` |
| Border / strong border | `#262D37` / `#39424F` |
| Text / muted / faint | `#E8EAED` / `#B6BEC9` / `#9AA3AF` |
| Accent (text on accent) | `#F5B544` (`#1A1300`) |
| Info, upper roofline in map | `#6CB6FF` |
| OK / danger | `#5BD68A` / `#FF6B6B` |
| Fonts | Inter (body), Space Grotesk (headings) |
| Radius | 8 inputs, 10 buttons, 12 cards |
| Minimum touch target | 44 px |

The look names, dates and counts in the mockups are sample content.

## 4. Architecture

```
Phone / desktop browser
        |  HTTPS + WebSocket
        v
+---------------------------+        MQTT discovery        +----------------+
|  Roofline server          | <--------------------------> | Home Assistant |
|  - REST + WS API          |                              +----------------+
|  - SQLite (looks, map...) |
|  - Scheduler / playlists  |   HTTP JSON API, WebSocket, DDP (UDP 4048)
|  - WLED client            | ----------------------------> WLED controller
+---------------------------+
```

**Recommended stack** (a default, not a requirement):

- TypeScript throughout, pnpm workspace.
- Server: Node 22, Fastify, better-sqlite3, `ws`, `mqtt`, `suncalc`.
- Web: React, Vite, plain CSS variables for the tokens above. Canvas 2D for the house preview.
- Tests: Vitest. A mock WLED server is part of the repo (section 11).
- Deploy: one Docker image; the server serves the built web app.

One language keeps the contributor barrier low and lets the scan's image processing run in the browser. If the owner prefers another stack, the module boundaries below still apply.

**Repo layout**

```
roofline/
  apps/server/        API, scheduler, WLED client, MQTT bridge
  apps/web/           React app
  packages/shared/    Types, look-to-WLED compiler, scan decoder (pure functions, well tested)
  packages/mock-wled/ Fake controller for development and tests
  packages/fx-wasm/   (later) WLED effects compiled to WebAssembly
  design/             The .dc.html mockups
  docker/             Dockerfile, compose.yaml
  LICENSE             EUPL-1.2
```

## 5. Data model

SQLite, one file in `/data`. JSON columns are fine for nested config.

| Table | Key fields |
| --- | --- |
| `controller` | host, WLED version, LED count, RGB or RGBW, last seen |
| `roofline` | name ("Upper", "Lower"), first LED index, LED count, order |
| `section` | roofline, name ("Front peak"), first LED, last LED |
| `map_point` | LED index, x, y (0 to 1 relative to the photo), estimated flag |
| `photo` | file path, width, height, taken at |
| `palette` | name, color stops, device slot (which WLED custom palette it is synced to) |
| `look` | name, per-roofline config: effect id, palette or colors, speed, intensity, custom sliders, options, grouping / spacing / offset; `lower_same_as_upper` |
| `playlist` | name, steps (look, duration), order mode, transition, end behavior |
| `schedule_rule` | priority, target (look or playlist), date range or recurrence, or Home Assistant trigger |
| `settings` | on/off times, latitude and longitude, time zone, who owns on/off (app or Home Assistant) |
| `runtime` | power, brightness, current target, manual override flag |

Rooflines are contiguous LED ranges defined in the app. The app writes them to WLED as segments on every apply; it never trusts the segments it finds there.

## 6. Talking to WLED

Confirm every item in this section against the actual controller before relying on it; WLED's API has changed between 0.14, 0.15 and 16.0.

**Read**

- `GET /json/info` for version, LED count, RGBW.
- `GET /json/eff`, `/json/pal`, `/json/fxdata` for effect names, palette names and per-effect slider metadata. Cache per firmware version.
- `GET /json/state` to detect changes made outside Roofline.

**Apply a look**: one `POST /json/state` containing everything:

- `on`, `bri`, `transition`.
- `seg`: one entry per roofline with explicit `id`, `start`, `stop`, `grp`, `spc`, `of`, `fx`, `sx`, `ix`, custom sliders, options, `pal`, all three `col` slots, `on`, `bri`, `sel`.
- Grouping (`grp`: lights that act as one pixel), spacing (`spc`: dark lights after each group) and offset (`of`: shift in LEDs) come from the look. WLED stores `of` wrapped into 0..len−1 and reports it that way, so the compiler sends it already wrapped and change detection compares like for like. When sections split a roofline, each piece showing the roofline's look gets its offset adjusted by its distance from the roofline's start (modulo group + gap), so an every-third-bulb look lights the same bulbs on both sides of a section.
- Any WLED segment with a higher id than Roofline uses is sent with `stop: 0` so it is removed.
- Never send a preset id. Never rely on "selected" segments.

This compiler (`look + rooflines -> WLED JSON`) is a pure function in `packages/shared`. It is the heart of the app and needs the most tests.

**Things to verify early**

1. Whether setting `fx` over the API pulls in the effect's defaults, and which flag controls it. Looks must store every slider so defaults never leak in.
2. How custom palettes are uploaded and numbered on the installed version, and whether a reboot is needed. WLED 16.0 moved custom palettes to ids counting down from 200 and allows many more of them.
3. For looks of up to three plain colors, the built-in "colors only" style palettes avoid uploading anything. Confirm their ids from `/json/pal`.
4. The live LED stream on `/ws` (send `{"lv":true}`): message format and frame rate on this version.
5. Realtime pixel control over DDP: packet format, the realtime timeout, and that WLED returns to its previous state afterward.

**Verified on the owner's controller (WLED 16.0.1, QuinLED Dig-Quad, 2026-11-28)**

Read-only checks, recorded as fixtures in `packages/mock-wled/fixtures/wled-16.0.1`; rerun with
`node scripts/verify-wled.ts <host>`:

- 829 RGB LEDs on two outputs: 0..441 (442 LEDs, segment "Bottom") and 442..828 (387, "Top"). `maxseg` 32.
- Custom palettes: `paletteN.json` is palette id **200 − N** (palette0 = 200, palette3 = 197); `cpalmax` 129. The owner already has palette0..3 in use by presets, so Roofline appends from slot 4 and never overwrites slots it did not create. WLED stops loading at the first missing file, so slots stay contiguous.
- Built-in "colors only" palettes: 2 `* Color 1`, 3 `* Colors 1&2`, 4 `* Color Gradient`, 5 `* Colors Only`. Looks of plain colors use 5.
- `/json/fxdata` format: `sliders;colors;palette;flags;defaults`, e.g. Palette (65) has defaults `ix=112,c1=0,o1=1,o2=0,o3=1`.
- Live stream on `/ws` after `{"lv":true}`: binary `'L', 1, then RGB triples` (2 + 3 × 829 = 2489 bytes), about 13–15 fps. The same socket pushes the full state JSON on every change, which Roofline uses for change detection.
- Realtime timeout (`if.live.timeout`) is 25 (2.5 s); scan frames are re-sent every second.

Still to confirm with the write test (`--write`, lights stay off, state restored): that `fx` over the API leaves explicit sliders alone (no `fxdef`), that `stop: 0` removes extra segments, and that an uploaded palette loads without a reboot. All three pass against the mock, which models WLED's documented behavior.

**External changes.** If WLED state differs from what Roofline last sent (someone used the WLED UI or Home Assistant's own WLED integration), show "Changed outside Roofline" with a one-tap re-apply. Do not fight it in a loop.

## 7. House preview

- Canvas 2D over the house photo. Each LED is a small radial glow drawn with additive blending at its `map_point`.
- Before a scan exists, fall back to a schematic: each roofline as a straight row.
- **Preview source, stage A (v1): live peek.** Subscribe to WLED's live stream and draw the real pixel colors. Accurate with no effect re-implementation, but it shows what the lights are doing now.
- **Preview source, stage B (after v1): WebAssembly.** See section 12. The canvas renderer takes "an array of RGB values per frame" from either source, so stage B is a drop-in.
- "Try on the real lights" applies a look temporarily and restores the previous target after 20 seconds.

## 8. Camera scan

The owner wants this in v1. The rooflines have many peaks and valleys, so manual tracing is not acceptable.

**Constraints**

- `getUserMedia` only works over HTTPS (or localhost). The dev deployment needs a real certificate (section 11).
- Phones auto-adjust exposure. Decode from differences between frames, never from absolute brightness.

**Flow**

1. **Set up** (step 1 of 3): phone on a tripod or other fixed surface after dark, whole house in frame. Capture a background frame with lights off; this becomes the preview photo.
2. **Scan** (step 2 of 3): the browser first times the camera: it blinks a quarter of the lights twice and watches when each change shows up (phone video arrives late, more so in the dark; the first real scan read frames that still showed the previous pattern after a fixed 300 ms). Then it drives a step-locked loop: ask the server for pattern *k*, wait the measured delay plus 150 ms (at least 300 ms) after the server confirms, grab a frame (average two), repeat. Not free-running video. If no blink is seen, the scan stops and says the camera cannot see the lights.
3. **Review** (step 3 of 3): show results on the map review screen; user fixes, names sections, saves.

**Patterns**

- Drive pixels with DDP realtime frames at low brightness (to limit bloom), re-sent about once a second so WLED does not time out.
- Encode each LED's index in Gray code, one frame per bit plus its inverse. Around 600 LEDs needs 10 bits, so 20 frames, plus all-on and all-off.
- Neighboring LEDs blur together from across the street. Scan in 4 interleaved passes (LEDs where `index mod 4 == pass`), so lit LEDs are always separated. Roughly 90 frames, about 40 seconds.
- Three check bits (parity of all, even, and bits 0-1 of every four Gray bits) reject misreads: one parity bit let half of all misread codes through, each landing at a random index. 829 LEDs in 4 passes is 96 frames.
- The server sends each new pattern again 40 and 120 ms later: a dropped UDP packet would otherwise leave part of the strip on the old pattern until the once-a-second resend.

**Decode** (pure function in `packages/shared`, runs in the browser, tested against synthetic frames)

0. Line every frame up with the reference frame taken with the photo (`Aligner`): a coarse-to-fine search over edge images for the overall shift, then a 5x5 grid of tiles matched to sub-pixel precision and an affine fit (drift, turning, zoom). Tiles and shifts that are no better than their neighbors (sky, or a scene of nothing but lights) are ignored, so the mock's camera is left alone. The second real scan (iPhone, Safari) moved up to 38 px within one pass, with lights about 8 px apart: without this, 0 of 829 decoded; with it, 458 from the same frames. Runs while waiting for the next pattern, so it costs no time. Points end up in the photo's coordinates.
1. Lit spots per pass: peaks of the blurred (all-on minus all-off) image above a threshold set from the frame's own noise (6 sigma, from the median absolute difference), that stand clear of a ring 4 px out (a point of light, not a window brightening with exposure). Peaks, not connected regions: two blooming neighbors merge into one region, which decoded to nothing (0 of 420 in the synthetic test). Intensity-weighted centroid within 2 px.
2. Every frame's sum over the spot is taken against the median of a ring just outside it, so exposure changes cancel locally.
3. For each spot and each bit: sign of (pattern minus inverse). Reject the spot if any bit's |pattern - inverse| is under 0.3 of (on - off), or if pattern + inverse differs from on + off by more than 0.6 of (on - off) on average (a real light is lit in exactly one of each pair; flicker and noise are not).
4. Gray-decode to an LED index; discard check-bit failures; on duplicates keep the brightest. Missing lights are interpolated, misplaced ones are drawn in the wrong spot, so the thresholds favor dropping.
5. Sanity check: consecutive indices should be near each other. Up to 3 lights in a row far from the strip on both sides are outliers, dropped and re-estimated (two misreads next to each other are close to each other, so they are judged as a run).
6. LEDs never seen are interpolated along the strip between seen neighbors and marked `estimated`.
7. Store coordinates normalized to the background frame.
8. The browser uploads the latest scan's frames (8-bit, cropped to where lights were found, gzipped) and a `meta.json` with camera settings, timing samples and per-pass counts to `DATA_DIR/scan-debug/`; `node scripts/decode-scan.ts <dir> [options JSON]` re-runs the decoder on them. Only the latest scan is kept.

**Review screen**

- Drag any point to correct it. Drag across a run to create a named section.
- "Rescan from another spot" (built): a second scan from where the hidden lights show adds them to the map. The photo and every light already seen stay as they are. No image matching: lights decoded in both scans are the same lights, so they pair the views up (at least 8 needed). Each newly seen light is carried over along its strip: between the lights the map has on either side of it (both seen again from the new spot), the run's shape in the new view is moved, turned and scaled so those two land where the map has them. Past the map's last light on a strip, the few shared lights nearest the end are fitted instead; if the new scan missed one of the map's bracketing lights, the light stays estimated. Shared lights are picked along the strip, not by distance in the picture: the first real rescan showed why. The lights a first scan misses are mostly on edges running toward the camera (a porch roof's sides, 30 lights inside 25 px), and in the second picture those sit among lights at other depths; fitting the nearest lights in the picture (an affine to the 16 nearest, the first version) scattered them into clumps, and on that scan was worse than plain interpolation (hiding runs of 20 shared lights: p90 17 px and up to 270 px off, against 7 px and 40 px now). Stray readings are judged as runs: up to 3 lights in a row that are close to each other but far from the strip on both sides are dropped (the rescan read two neighbouring lights 180 px off). `mergeScan` in `packages/shared/src/scan.ts`.

## 9. Schedule and playlists

- A server tick (once a minute, and on any relevant event) computes the desired target: the highest-priority schedule rule whose dates match, else the fallback look.
- Sunset and sunrise come from `suncalc` using configured coordinates.
- **Morning lights** (optional): on at a set time, off at sunrise (plus an offset). A morning whose off time comes before the on time (sunrise before 6:00 in summer) has no window. The morning shows the rule for its own date. A late off time that runs into the morning window merges with it, with no off edge between.
- **Manual override:** picking a look by hand holds until the lights next turn off, then the schedule resumes. "Back to the schedule" clears it immediately.
- **On/off ownership** is a setting. Either the app turns lights on and off at its configured times, or Home Assistant does and the app only decides which look shows when they come on.
- **Playlists** are run by the server: a timer applies each step's look using WLED's transition time. A playlist is valid anywhere a look is (Tonight, schedule rules, Home Assistant list).
- Consequence: if the server is down, the lights stay on the last look. That is acceptable for v1. Exporting the current schedule into WLED presets as a fallback is a possible later feature.

## 10. Home Assistant

Use MQTT discovery in v1. It needs no custom Home Assistant code; a HACS integration can come later for people without a broker.

Entities published by the server:

| Entity | Type | Purpose |
| --- | --- | --- |
| House lights | light | On/off and brightness for everything |
| Upper roofline, Lower roofline | light | On/off per roofline |
| Look | select | Every look and playlist by name; choosing one is a manual override |
| Follow schedule | switch | Off while a manual pick is active; turning it on returns to the schedule |
| Current look | sensor | Name of what is showing, for dashboards |

- Renaming or adding a look must update the select's options without leaving stale entities.
- Schedule rules can be triggered from Home Assistant (for example "game day") by selecting a look from an automation.
- The family dashboard should use these entities, not the native WLED integration's, so that naming and behavior match the app.
- Ship an example dashboard card in YAML matching `HomeAssistant.dc.html`.

## 11. Development and deployment

**Run without hardware.** `packages/mock-wled` implements enough of the JSON API, the live stream and a DDP listener to develop every screen, and can render scan patterns into synthetic camera frames for decoder tests. `pnpm dev` should start mock controller, server and web app with sample looks and a sample map, so the UI is visible within minutes of cloning.

**Deploy on the dev server**

```yaml
# docker/compose.yaml (sketch)
services:
  roofline:
    build: ..
    ports: ["8080:8080"]
    volumes: ["./data:/data"]
    environment:
      WLED_HOST: 192.168.x.x        # the controller
      MQTT_URL: mqtt://192.168.x.x:1883
      TZ: <your time zone>
      LATITUDE: "<your latitude>"
      LONGITUDE: "<your longitude>"
```

- The container must reach the controller on HTTP (80) and UDP 4048 on the LAN. Host networking is the simple option if bridge networking blocks UDP.
- Put it behind the existing reverse proxy with a certificate, or use `tailscale serve`. HTTPS is required for the camera scan, and the proxy must pass WebSockets.
- Give the controller a static IP or DHCP reservation.
- Back up `/data` (SQLite file and photos).

## 12. WebAssembly effect previews (after v1)

- WLED is licensed EUPL-1.2. This project is released under EUPL-1.2 as well, so compiling WLED's effect code into a module shipped with the app is permitted, with source available.
- Prior art: `dolevbs/wledStudio` compiles a headless WLED build to WebAssembly with Emscripten and a mock hardware layer. Study it first. Check its license before copying code; otherwise reproduce the approach.
- Pin WLED as a git submodule at the same release the controller runs. Rebuild when firmware is updated, so preview and roof match.
- Target module interface: `init(ledCount)`, `setState(json)` taking the same JSON the look compiler produces, `tick(ms)` returning an RGB byte array.
- Build inside the Emscripten Docker image so contributors need no local toolchain.
- Run a two-day spike early (in parallel with milestone 2) to learn how much shimming is required. Portability fixes found on the way are good first pull requests to WLED.
- The effect grid's small animated strips use the same module with a short virtual strip.

**As built (2026-11-28, `packages/fx-wasm`).** `dolevbs/wledStudio` no longer exists, so the approach was worked out from scratch:

- WLED v16.0.1 is a shallow submodule, compiled unmodified. WLED's real `wled.h` is used; missing platform headers are tiny stubs in `shim/`, and `shim/preinclude.h` (force-included) skips networking-only headers by pre-defining their include guards. Build flags mirror the firmware: `ARDUINO_ARCH_ESP32`, `ESP32` and WLED's common `WLED_PS_DONT_REPLACE_FX`.
- Compiled sources: `FX.cpp`, `FX_fcn.cpp`, `FX_2Dfcn.cpp`, `FXparticleSystem.cpp`, `colors.cpp`, `palettes.cpp`, `wled_math.cpp`, `util.cpp`, `fontmanager.cpp`, `fastled_slim`, TimeLib. `src/glue.cpp` defines the globals WLED expects, a capture `Bus` in place of the LED driver, an in-memory filesystem so WLED's own loader reads custom palettes, and the C API.
- Interface as planned: `createFxEngine(ledCount)`, `setState()` takes the look compiler's `/json/state` payload, `tick(ms)` returns RGB bytes, plus `effects()` (metadata from the compiled firmware) and `setCustomPalettes()`.
- Fidelity check: effect names and slider metadata match the controller's `/json/eff` and `/json/fxdata` exactly, except Image (needs WLED's GIF decoder) and Temperature (registered by a usermod). A test checks every effect produces light.
- Traps found on the way: WLED fills its gamma tables at boot (`calcGammaTable(2.8)`; without it `gamma8inv` is all zeros and some effects are black); a segment's RGB capability is cached and must be refreshed before `setColor()` accepts non-black secondary colors; `setPalette()` ignores a palette that does not exist yet, so segments must be re-sent after palettes load; `constrain()` must return by value (a `decltype` of the conditional returns a dangling reference); ESP32's `size_t` is `unsigned int`, so WLED mixes the two in `min()`/`max()`.
- WLED allows 32 segments, so the web app shares one strip between all previews on screen (`apps/web/src/lib/fxPreview.ts`) and pages the effect grids. Gamma correction is off in the preview: screens apply their own.
- Build: `pnpm build:fx` (local `emcc` or the Emscripten 7.0.1 image pinned by digest); about 250 KB of wasm, 110 KB gzipped. The mock controller animates with it too, when built.

## 13. Milestones

Each milestone ends in something the owner can see and use.

| # | Deliverable | Done when |
| --- | --- | --- |
| 0 | Repo scaffold, mock WLED, app shell with navigation and tokens | `pnpm dev` shows all screens as static shells against the mock |
| 1 | Controller setup, rooflines, look compiler, Tonight screen | Picking a look or a target on Tonight changes the real lights correctly every time, including after someone has changed things in WLED's UI |
| 2 | Looks and palettes: create, edit, name, delete | A new named palette and a look using it survive a controller reboot |
| 3 | Live preview on a schematic strip | Tonight shows the real pixel colors moving |
| 4 | Camera scan and map review | A scan from the street maps both rooflines; preview draws on the house photo |
| 5 | Schedule, on/off, manual override | Lights follow dates and times for a week without intervention |
| 6 | Home Assistant over MQTT | Dashboard card works; an automation turns lights on at sunset |
| 7 | Playlists | A playlist runs from Tonight, the schedule and Home Assistant |
| 8 | WebAssembly previews, Effects screen | Effects preview without touching the lights |
| 9 | Open-source release | README, contributor guide, license, screenshots, tagged release |
| 10 | Favorite effects | The owner's 10–20 favorite effects appear first in every effect picker (look editor, gallery), synced across devices |

Milestones 1 to 6 are v1. Order within v1 can change, but milestone 1 comes first because everything depends on the look compiler. Milestone 10 was requested by the owner (2026-11-28) to be done after everything else: of 200+ effects only 10–20 get used, so those belong at the top.

**Status (2026-11-28).** Milestones 0–8 and 10 are built and tested against the mock controller; 9 is done except the tagged release. Favorites are stored in settings (`favoriteEffects`), lead every effect list in the app, and are kept per browser in the public gallery. Per-section colors (a goal after v1) are in: a look can give any named section its own look, compiled as extra WLED segments within the roofline (falls back to whole rooflines if the controller's segment limit would be exceeded). Not yet verified on the real lights: the write checks in section 6, an evening test of milestone 1, a phone scan over HTTPS (4) and a real MQTT broker (6). The public effect gallery (`apps/web/gallery.html`) deploys to GitHub Pages from `main`.

**Look editor (2026-12-01).** At the owner's request the look editor became one full page (`/looks/new`, `/looks/:id`, `apps/web/src/screens/LookEditor.tsx`) and the separate Effects screen was removed (`/effects` redirects to a new look). The page keeps the preview on the house in view beside the controls, with a close-up of the first 40 lights of whatever is being edited. Upper and lower are "Same on both" or "Different for each" (tabs per roofline, plus a tab for any section with its own look). The effect grid pages six rows at a time (up to four columns, so up to 24 strips: WLED's 32-segment limit is shared with the house preview). Each effect shows where its colors come from (`effectColorKind` in `packages/shared/src/effects.ts`), and only the color slots it paints are shown (`visibleColorSlots`). WLED's `/json/fxdata` labels can't answer that (Chase labels all three slots, then fills its background from the palette and draws the dots in the foreground or third color), so `scripts/measure-effect-colors.ts` runs every effect in the WebAssembly build, changes one slot at a time with a palette and with "just my colors", and writes the result to `packages/shared/src/effect-colors.ts`. Re-run it when the pinned firmware changes; effects missing from the table fall back to a guess from the metadata. The palette picker shows the owner's palettes, starred WLED palettes (`favoritePalettes` in settings, synced like favorite effects) and "just my colors", creates a palette in place, and browses every built-in. Dragging the speed slider holds every preview on its last frame (`fxPreview.hold`): WLED works out an effect's position from time times speed, so a moving speed made the animation race.

## 14. Working rules for the builder

- Do not modify WLED or require a custom build of it.
- Keep `look -> WLED JSON` and the scan decoder as pure, unit-tested functions. Record real controller responses as test fixtures.
- Never hard-code two rooflines, LED counts, or one controller in data structures. The UI may assume two for now.
- Every write to WLED goes through one client module, which logs the payload at debug level.
- Brightness has a configurable cap. Scan patterns and tests must respect it; full-white on several hundred LEDs draws a lot of current.
- When something in section 6 turns out different on the real controller, update this document.
- Small commits, one concern each. Run tests before committing.

## 15. Licensing and community

- License: EUPL-1.2, matching WLED. Add a `NOTICE` crediting WLED and any reused code.
- Describe the project as "a companion app for WLED".
- Before the public release, introduce it on the WLED Discord and ask the maintainers whether a maintained browser build of the effects would be useful upstream.
- Package the Home Assistant side for HACS once the MQTT entities have settled.
