# Contributing to Roofline

Thanks for helping. Roofline is a companion app for WLED: WLED stays unmodified on the
controller, Roofline sends it complete state. [docs/architecture.md](docs/architecture.md)
explains why and how the parts fit together; [docs/wled.md](docs/wled.md) has the WLED API details
and what has been verified on a real controller.

## Getting set up

You need Node 24 and pnpm 12 (`mise install` picks up both from `mise.toml`), and Docker
or Emscripten for the effect previews.

```sh
git clone --recurse-submodules <repo>
cd roofline
pnpm install
pnpm build:fx     # WLED's effects -> WebAssembly (packages/fx-wasm)
pnpm dev          # server + mock controller + web app at http://localhost:5173
```

No hardware is needed: `packages/mock-wled` behaves like a WLED 16.0.1 controller, including
the live LED stream, palette uploads, DDP realtime frames and a simulated camera for the scan.

## Before you open a pull request

```sh
pnpm typecheck
pnpm test
pnpm build
```

All three run in CI. Keep commits small, one concern each.

## Ground rules

These are what keep Roofline reliable:

- **Do not modify WLED** or require a custom build of it. `packages/fx-wasm` compiles WLED's
  sources unmodified; fixes there belong in shims (`packages/fx-wasm/shim`) or upstream.
- **Every write to WLED goes through `apps/server/src/wled-client.ts`**, which logs payloads
  at debug level (`LOG_LEVEL=debug`).
- **Every apply sends the full state for every roofline.** Never send preset ids, never rely
  on "selected" segments, never let WLED effect defaults leak in.
- **Keep the look compiler and the scan decoder pure** (`packages/shared`) and add tests for
  any change. Record real controller responses as fixtures in `packages/mock-wled/fixtures`
  (scrub MAC addresses, device ids and IPs).
- **Never hard-code two rooflines**, LED counts or a single controller in data structures.
  The UI may assume two for now.
- **Respect the brightness cap.** Scan patterns and tests must stay under it.
- When something about WLED's API turns out different on a real controller, update
  [docs/wled.md](docs/wled.md).

## Code layout and conventions

| Path | What lives there |
| --- | --- |
| `packages/shared` | Types, look compiler, schedule and playlist logic, scan encoder/decoder, effect simulator |
| `packages/mock-wled` | Fake controller for development and tests |
| `packages/fx-wasm` | WLED's effect engine compiled to WebAssembly, plus a typed wrapper |
| `apps/server` | Fastify API and WebSocket, engine, scheduler, palette sync, MQTT bridge |
| `apps/web` | React app; `gallery.html` is the public effect gallery |

- Server, shared and mock code run directly on Node's TypeScript type stripping: use `.ts`
  extensions in imports, `import type` for types, no enums or parameter properties.
- UI copy is plain and specific ("Turn lights off", not "Toggle power state"). Touch targets
  are at least 44 px. Colors and radii come from the tokens in `apps/web/src/styles.css`.
- Testing against a real controller: `node scripts/verify-wled.ts <host>` is read-only;
  `--write` keeps the lights off and restores the previous state.

## Updating WLED

The submodule is pinned to the firmware release the controller runs, so previews match:

```sh
cd packages/fx-wasm/wled && git fetch --depth 1 origin tag vX.Y.Z && git checkout vX.Y.Z
cd ../../.. && pnpm build:fx && pnpm vitest run --project fx-wasm
```

Then record new fixtures from a controller on that release and update `WLED_VERSION` in
`apps/web/src/gallery/Gallery.tsx`.

## License

By contributing you agree that your contribution is licensed under the
[EUPL-1.2](LICENSE), the same license as WLED.
