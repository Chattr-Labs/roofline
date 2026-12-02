# Talking to WLED

How Roofline reads from and writes to the controller, and what has been checked on a real one.
WLED's API has changed between 0.14, 0.15 and 16.0, so when something here turns out different on
a real controller, update this page.

## Read

- `GET /json/info` for version, LED count, RGBW.
- `GET /json/eff`, `/json/pal`, `/json/fxdata` for effect names, palette names and per-effect slider
  metadata. Cached per firmware version.
- `GET /json/state` to detect changes made outside Roofline.

## Apply a look

One `POST /json/state` containing everything:

- `on`, `bri`, `transition`.
- `seg`: one entry per roofline with explicit `id`, `start`, `stop`, `grp`, `spc`, `of`, `fx`, `sx`,
  `ix`, custom sliders, options, `pal`, all three `col` slots, `on`, `bri`, `sel`.
- Grouping (`grp`: lights that act as one pixel), spacing (`spc`: dark lights after each group) and
  offset (`of`: shift in LEDs) come from the look. WLED stores `of` wrapped into 0..len−1 and
  reports it that way, so the compiler sends it already wrapped and change detection compares like
  for like. When sections split a roofline, each piece showing the roofline's look gets its offset
  adjusted by its distance from the roofline's start (modulo group + gap), so an every-third-bulb
  look lights the same bulbs on both sides of a section.
- Any WLED segment with a higher id than Roofline uses is sent with `stop: 0` so it is removed.
- Never send a preset id. Never rely on "selected" segments.

The compiler (`look + rooflines -> WLED JSON`, `packages/shared/src/compile.ts`) is a pure function
and the most heavily tested part of the app. Every write goes through
`apps/server/src/wled-client.ts`.

**External changes.** If WLED's state differs from what Roofline last sent (someone used the WLED
app or Home Assistant's own WLED integration), the app shows "Changed outside Roofline" with a
one-tap re-apply. It never fights the change in a loop.

## Verified on a real controller

WLED 16.0.1 on a QuinLED Dig-Quad, 2026-11-28. Read-only checks, recorded as fixtures in
`packages/mock-wled/fixtures/wled-16.0.1`; rerun with `node scripts/verify-wled.ts <host>`.

- 829 RGB LEDs on two outputs: 0..441 (442 LEDs, segment "Bottom") and 442..828 (387, "Top").
  `maxseg` 32.
- Custom palettes: `paletteN.json` is palette id **200 − N** (palette0 = 200, palette3 = 197);
  `cpalmax` 129. The owner already had palette0..3 in use by presets, so Roofline appends from the
  first free slot and never overwrites slots it did not create. WLED stops loading at the first
  missing file, so slots stay contiguous.
- Built-in "colors only" palettes: 2 `* Color 1`, 3 `* Colors 1&2`, 4 `* Color Gradient`,
  5 `* Colors Only`. Looks of plain colors use 5, which builds its palette from all three color
  slots.
- `/json/fxdata` format: `sliders;colors;palette;flags;defaults`, e.g. Palette (65) has defaults
  `ix=112,c1=0,o1=1,o2=0,o3=1`. The color labels don't say which slots an effect really paints with
  a palette picked (Chase labels all three, then fills its background from the palette and draws
  its dots in the foreground or third color), so Roofline measures that instead (see
  [architecture.md](architecture.md#looks-and-the-look-editor)).
- Live stream on `/ws` after `{"lv":true}`: binary `'L', 1, then RGB triples`
  (2 + 3 × 829 = 2489 bytes), about 13–15 fps. The same socket pushes the full state JSON on every
  change, which Roofline uses for change detection.
- Realtime timeout (`if.live.timeout`) is 25 (2.5 s); scan frames are re-sent every second.

## Still to confirm on a real controller

The write test (`node scripts/verify-wled.ts <host> --write`; lights stay off and state is
restored) checks three things that pass against the mock, which models WLED's documented
behavior, but haven't been run on real hardware:

- setting `fx` over the API leaves explicit sliders alone (no `fxdef`);
- `stop: 0` removes extra segments;
- an uploaded palette loads without a reboot.
