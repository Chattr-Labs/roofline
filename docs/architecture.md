# How Roofline works

The design decisions behind Roofline and how its parts fit together. For running it, see the
[README](../README.md); for contributing, [CONTRIBUTING.md](../CONTRIBUTING.md); for the WLED API
details and what has been verified on a real controller, [wled.md](wled.md).

## Why it works this way

Roofline started from one house: permanent holiday lights on two rooflines, driven by one WLED
controller (a QuinLED Dig-Quad). WLED's own UI kept causing four problems:

1. Switching effects changes the selected colors (effect defaults, palettes overriding color slots).
2. Custom palettes cannot be named and sit below dozens of built-ins.
3. Upper and lower rooflines sometimes split and sometimes don't, because UI edits apply to whichever
   segments are selected and presets capture that selection.
4. Presets and playlists are snapshots of live state and are awkward to manage.

The fix is architectural, not cosmetic: **Roofline is the source of truth, and every apply sends the
full state for every segment.** WLED presets and playlists are not used.

**Not in scope:** a WLED firmware fork or usermod, music sequencing (that is xLights' job), and any
cloud service or accounts. Multiple controllers and other people's houses are possible later, which
is why data structures never hard-code two rooflines, LED counts or one controller (the UI may
assume two for now).

## Architecture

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

TypeScript throughout, in a pnpm workspace. The server is Node 24 (type stripping, no build step)
with Fastify, better-sqlite3, `ws`, `mqtt` and `suncalc`; the web app is React and Vite with plain
CSS variables, and Canvas 2D for the house preview. Tests are Vitest, and a mock WLED controller
(`packages/mock-wled`) lets every screen and test run without hardware. One Docker image serves
both. One language keeps the contributor barrier low and lets the scan's image processing run in
the browser. The README's Development section has the repo layout.

## Data model

SQLite, one file in `DATA_DIR`. Nested config is stored as JSON columns.

| Table | Holds |
| --- | --- |
| `controller` | host, WLED version, LED count, RGB or RGBW, last seen |
| `roofline` | name ("Upper", "Lower"), first LED index, LED count, order |
| `section` | roofline, name ("Front peak"), first LED, last LED |
| `map_point` | LED index, x, y (0 to 1 relative to the photo), estimated flag |
| `photo` | file path, width, height, taken at |
| `palette` | name, color stops, device slot (which WLED custom palette it is synced to), synced flag |
| `look` | name; per roofline: effect, sliders and options, palette or colors, grouping / spacing / offset (`segments`); which rooflines copy another (`same_as`); sections with their own look (`sections`) |
| `playlist` | name, steps (look, duration), order mode, transition, end behavior |
| `schedule_rule` | priority, target (look or playlist), date range or recurrence, or Home Assistant trigger |
| `kv` | `settings` (on/off times, location, who owns on/off, favorite effects and palettes...) and `runtime` (power, brightness, current target, manual override), each merged over defaults on read |

Rooflines are contiguous LED ranges defined in the app. The app writes them to WLED as segments on
every apply; it never trusts the segments it finds there.

## Password (optional)

Off unless `ROOFLINE_PASSWORD` (or `ROOFLINE_PASSWORD_FILE`) is set (`apps/server/src/auth.ts`).
Then everything under `/api`, including the WebSocket, needs a session cookie, except
`/api/health`, `/api/auth`, `/api/login` and `/api/logout`. The web app's files stay public: they
hold no data, and the app shows a sign-in page until `/api/auth` says the browser is signed in.

- The cookie is `v1.<expiry>.<HMAC>`, HttpOnly and SameSite=Lax (Secure over HTTPS), valid for a
  year. The HMAC key comes from a random per-install secret (`authSecret` in `kv`, so sessions
  survive restarts) and the password, so changing the password signs every device out.
- Sessions are stateless: "Sign out" clears that browser's cookie only.
- Ten wrong passwords from one address in 15 minutes lock that address out for the rest of the
  window. Behind a reverse proxy every visitor shares the proxy's address, so set `TRUST_PROXY`
  (Fastify's `trustProxy`: a hop count or the proxies' addresses, never `true`) to count visitors
  separately; otherwise ten wrong tries from anyone lock everyone out for that window.
- Addresses can be faked or rotated, so past 50 wrong passwords in the window from anywhere,
  sign-in slows to one attempt per second overall (attempts in between get 429 without being
  checked). A correct password still gets in. At most 10,000 addresses are tracked.
- Home Assistant uses MQTT, so it is unaffected.

## House preview

- Canvas 2D over the house photo. Each LED is a small radial glow drawn with additive blending at its
  `map_point`. Before a scan exists, each roofline is drawn as a straight row.
- Two sources feed the same renderer (an array of RGB values per frame): WLED's live stream (what
  the lights are doing now) and the WebAssembly build of WLED's effects (what a look would do,
  without touching the lights).
- "Try on the real lights" applies a look temporarily and puts the previous one back after 20
  seconds.

## Looks and the look editor

A look says exactly what each roofline does: effect, every slider, palette or colors, grouping,
spacing and offset. A roofline can copy another ("Same on both"), and a named section can get its
own look, compiled as extra WLED segments within the roofline (falling back to whole rooflines if
the controller's segment limit would be exceeded). Looks store every slider so WLED's effect
defaults never leak in.

The look editor (`/looks/new`, `/looks/:id`, `apps/web/src/screens/LookEditor.tsx`) is one page:
the house preview beside the controls, with a close-up of the first 40 lights of whatever is being
edited. The effect grid pages six rows at a time, up to four columns, so at most 24 strips: WLED's
32-segment limit is shared between every preview on screen (`apps/web/src/lib/fxPreview.ts`).
Dragging the speed slider holds every preview on its last frame, because WLED works out an
effect's position from time × speed and a moving speed made the animation race.

**Which colors an effect uses.** Each effect shows where its colors come from (palette, palette
plus colors, your colors, or its own: `effectColorKind` in `packages/shared/src/effects.ts`), and
the editor shows only the color slots it really paints (`visibleColorSlots`). WLED's `/json/fxdata`
labels can't answer that, so `scripts/measure-effect-colors.ts` runs every effect in the
WebAssembly build, changes one slot at a time with a palette and with "just my colors", and
writes the result to `packages/shared/src/effect-colors.ts`. Re-run it when the pinned firmware
changes; effects missing from the table fall back to a guess from the metadata.

**Palettes.** The owner's named palettes are uploaded to WLED's custom palette slots. WLED's
built-in palettes stay hidden unless starred (`favoritePalettes` in settings, synced across
devices like favorite effects). Favorite effects lead every effect list in the app; the public
gallery keeps them per browser.

**Shared with the gallery.** The editor's panels (effect grid, colors and palette, motion and
pixel pattern, close-up) live in `apps/web/src/components/LookControls.tsx` and take favorites and
palettes as props, so the public gallery (`apps/web/src/gallery/Gallery.tsx`) uses the same ones
without a server: one look on both rooflines of a sample house, WLED's built-in palettes from the
pinned fixtures, a few named palettes standing in for the owner's, stars kept per browser, and the
whole look in the URL. Keep LookControls free of the store so the gallery bundle stays static.

## Camera scan

A phone on a tripod maps every pixel's position. The rooflines have many peaks and valleys, so
manual tracing was never an option.

**Constraints**

- `getUserMedia` only works over HTTPS (or localhost).
- Phones auto-adjust exposure. Decode from differences between frames, never from absolute
  brightness.

**Flow**

1. **Set up** (step 1 of 3): phone on a tripod or other fixed surface after dark, whole house in
   frame. Capture a background frame with lights off; this becomes the preview photo.
2. **Scan** (step 2 of 3): the browser first times the camera: it blinks a quarter of the lights
   twice and watches when each change shows up (phone video arrives late, more so in the dark; the
   first real scan read frames that still showed the previous pattern after a fixed 300 ms). Then it
   drives a step-locked loop: ask the server for pattern *k*, wait the measured delay plus 150 ms
   (at least 300 ms) after the server confirms, grab a frame (average two), repeat. Not free-running
   video. If no blink is seen, the scan stops and says the camera cannot see the lights.
3. **Review** (step 3 of 3): show results on the map review screen; the user fixes points, names
   sections, saves.

**Patterns**

- Drive pixels with DDP realtime frames at low brightness (to limit bloom), re-sent about once a
  second so WLED does not time out.
- Encode each LED's index in Gray code, one frame per bit plus its inverse, plus all-on and all-off.
- Neighboring LEDs blur together from across the street. Scan in 4 interleaved passes (LEDs where
  `index mod 4 == pass`), so lit LEDs are always separated.
- Three check bits (parity of all, even, and bits 0-1 of every four Gray bits) reject misreads: one
  parity bit let half of all misread codes through, each landing at a random index. 829 LEDs in 4
  passes is 96 frames.
- The server sends each new pattern again 40 and 120 ms later: a dropped UDP packet would otherwise
  leave part of the strip on the old pattern until the once-a-second resend.

**Decode** (pure functions in `packages/shared/src/scan.ts`, run in the browser, tested against
synthetic frames)

0. Line every frame up with the reference frame taken with the photo (`Aligner`): a coarse-to-fine
   search over edge images for the overall shift, then a 5x5 grid of tiles matched to sub-pixel
   precision and an affine fit (drift, turning, zoom). Tiles and shifts that are no better than
   their neighbors (sky, or a scene of nothing but lights) are ignored, so the mock's camera is
   left alone. The second real scan (iPhone, Safari) moved up to 38 px within one pass, with lights
   about 8 px apart: without this, 0 of 829 decoded; with it, 458 from the same frames. Runs while
   waiting for the next pattern, so it costs no time. Points end up in the photo's coordinates.
1. Lit spots per pass: peaks of the blurred (all-on minus all-off) image above a threshold set from
   the frame's own noise (6 sigma, from the median absolute difference), that stand clear of a ring
   4 px out (a point of light, not a window brightening with exposure). Peaks, not connected
   regions: two blooming neighbors merge into one region, which decoded to nothing (0 of 420 in the
   synthetic test). Intensity-weighted centroid within 2 px.
2. Every frame's sum over the spot is taken against the median of a ring just outside it, so
   exposure changes cancel locally.
3. For each spot and each bit: sign of (pattern minus inverse). Reject the spot if any bit's
   |pattern - inverse| is under 0.3 of (on - off), or if pattern + inverse differs from on + off by
   more than 0.6 of (on - off) on average (a real light is lit in exactly one of each pair; flicker
   and noise are not).
4. Gray-decode to an LED index; discard check-bit failures; on duplicates keep the brightest.
   Missing lights are interpolated, misplaced ones are drawn in the wrong spot, so the thresholds
   favor dropping.
5. Sanity check: consecutive indices should be near each other. Up to 3 lights in a row far from the
   strip on both sides are outliers, dropped and re-estimated (two misreads next to each other are
   close to each other, so they are judged as a run).
6. LEDs never seen are interpolated along the strip between seen neighbors and marked `estimated`.
7. Coordinates are stored normalized to the background frame.
8. The browser uploads the latest scan's frames (8-bit, cropped to where lights were found,
   gzipped) and a `meta.json` with camera settings, timing samples and per-pass counts to
   `DATA_DIR/scan-debug/`; `node scripts/decode-scan.ts <dir> [options JSON]` re-runs the decoder on
   them. Only the latest scan is kept.

**Review screen**

- Drag any point to correct it. Drag across a run to create a named section.
- **Rescan from another spot**: a second scan from where the hidden lights show adds them to the
  map. The photo and every light already seen stay as they are. No image matching: lights decoded
  in both scans are the same lights, so they pair the views up (at least 8 needed). Each newly seen
  light is carried over along its strip: between the lights the map has on either side of it (both
  seen again from the new spot), the run's shape in the new view is moved, turned and scaled so
  those two land where the map has them. Past the map's last light on a strip, the few shared
  lights nearest the end are fitted instead; if the new scan missed one of the map's bracketing
  lights, the light stays estimated.
- Shared lights are picked along the strip, not by distance in the picture. The lights a first scan
  misses are mostly on edges running toward the camera (a porch roof's sides, 30 lights inside
  25 px), and in the second picture those sit among lights at other depths; fitting the nearest
  lights in the picture (an affine to the 16 nearest, the first version) scattered them into
  clumps, and on the first real rescan was worse than plain interpolation (hiding runs of 20 shared
  lights: p90 17 px and up to 270 px off, against 7 px and 40 px now). Stray readings are judged as
  runs: up to 3 lights in a row that are close to each other but far from the strip on both sides
  are dropped (the rescan read two neighbouring lights 180 px off). `mergeScan` in
  `packages/shared/src/scan.ts`.

## Schedule and playlists

- A server tick (once a minute, and on any relevant event) computes the desired target: the
  highest-priority schedule rule whose dates match, else the fallback look.
- Sunset and sunrise come from `suncalc` using configured coordinates.
- **Morning lights** (optional): on at a set time, off at sunrise (plus an offset). A morning whose
  off time comes before the on time (sunrise before 6:00 in summer) has no window. The morning shows
  the rule for its own date. A late off time that runs into the morning window merges with it, with
  no off edge between.
- **Manual override:** picking a look by hand holds until the lights next turn off, then the
  schedule resumes. "Back to the schedule" clears it immediately.
- **On/off ownership** is a setting. Either the app turns lights on and off at its configured times,
  or Home Assistant does and the app only decides which look shows when they come on.
- **Playlists** are run by the server: a timer applies each step's look using WLED's transition
  time. A playlist is valid anywhere a look is (Tonight, schedule rules, Home Assistant list).
- If the server is down, the lights stay on the last look. Exporting the schedule into WLED presets
  as a fallback is a possible later feature.

## Home Assistant

MQTT discovery, so no custom Home Assistant code is needed. Entities published by the server:

| Entity | Type | Purpose |
| --- | --- | --- |
| House lights | light | On/off and brightness for everything |
| One per roofline | light | On/off per roofline |
| Look | select | Every look and playlist by name; choosing one is a manual override |
| Follow schedule | switch | Off while a manual pick is active; turning it on returns to the schedule |
| Current look | sensor | Name of what is showing, for dashboards |
| One per schedule trigger | switch | Turns a Home Assistant triggered rule ("game day") on and off |

Renaming or adding a look updates the select's options without leaving stale entities. The family
dashboard should use these entities, not the native WLED integration's, so naming and behavior
match the app. `homeassistant/` has an example dashboard card and automations.

## WebAssembly effect previews

WLED is EUPL-1.2 and so is Roofline, so compiling WLED's effect code into a module shipped with the
app is permitted, with source available. `packages/fx-wasm` pins WLED as a submodule at the release
the controller runs (16.0.1); rebuild when the firmware is updated, so preview and roof match.

- WLED is compiled unmodified. WLED's real `wled.h` is used; missing platform headers are tiny stubs
  in `shim/`, and `shim/preinclude.h` (force-included) skips networking-only headers by
  pre-defining their include guards. Build flags mirror the firmware: `ARDUINO_ARCH_ESP32`, `ESP32`
  and WLED's common `WLED_PS_DONT_REPLACE_FX`.
- Compiled sources: `FX.cpp`, `FX_fcn.cpp`, `FX_2Dfcn.cpp`, `FXparticleSystem.cpp`, `colors.cpp`,
  `palettes.cpp`, `wled_math.cpp`, `util.cpp`, `fontmanager.cpp`, `fastled_slim`, TimeLib.
  `src/glue.cpp` defines the globals WLED expects, a capture `Bus` in place of the LED driver, an
  in-memory filesystem so WLED's own loader reads custom palettes, and the C API.
- Interface: `createFxEngine(ledCount)`, `setState()` takes the look compiler's `/json/state`
  payload, `tick(ms)` returns RGB bytes, plus `effects()` (metadata from the compiled firmware) and
  `setCustomPalettes()`.
- Fidelity check: effect names and slider metadata match the controller's `/json/eff` and
  `/json/fxdata` exactly, except Image (needs WLED's GIF decoder) and Temperature (registered by a
  usermod). A test checks every effect produces light.
- Traps found on the way: WLED fills its gamma tables at boot (`calcGammaTable(2.8)`; without it
  `gamma8inv` is all zeros and some effects are black); a segment's RGB capability is cached and
  must be refreshed before `setColor()` accepts non-black secondary colors; `setPalette()` ignores a
  palette that does not exist yet, so segments must be re-sent after palettes load; `constrain()`
  must return by value (a `decltype` of the conditional returns a dangling reference); ESP32's
  `size_t` is `unsigned int`, so WLED mixes the two in `min()`/`max()`.
- Gamma correction is off in the preview: screens apply their own.
- Build: `pnpm build:fx` (local `emcc` or the Emscripten 7.0.1 image pinned by digest); about 250 KB
  of wasm, 110 KB gzipped. The mock controller animates with it too, when built. The public effect
  gallery (`apps/web/gallery.html`) uses it and deploys to GitHub Pages from `main`.

## Not yet tried on the real lights

Built and tested against the mock controller, but still to be checked on real hardware: the write
checks in [wled.md](wled.md#still-to-confirm-on-a-real-controller), an evening of Tonight changing
the real lights correctly (including after someone used WLED's own app), a phone scan over HTTPS,
and a real MQTT broker.

## Later

- Introduce the project on the WLED Discord and ask the maintainers whether a maintained browser
  build of the effects would be useful upstream. Portability fixes found while building
  `packages/fx-wasm` are good first pull requests to WLED.
- Package the Home Assistant side for HACS once the MQTT entities have settled, for people without
  a broker.
- A tagged release.
