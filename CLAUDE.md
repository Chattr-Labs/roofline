# Roofline

Read HANDOFF.md first: it is the spec (architecture, data model, WLED API notes, milestones,
working rules). design/*.dc.html are the UI mockups.

- Toolchain: `export PATH="$HOME/.local/share/mise/shims:$PATH"` (Node 24, pnpm 12 pinned in mise.toml).
- `pnpm dev` runs the server against the built-in mock controller plus Vite; `pnpm test`; `pnpm typecheck`.
- Server/shared/mock run on Node type stripping: use `.ts` import extensions, `import type`, no enums
  or parameter properties.
- Every write to WLED goes through apps/server/src/wled-client.ts. Keep the look compiler and scan
  decoder pure and tested (packages/shared).
- Do not write to the owner's real controller without asking; `scripts/verify-wled.ts` (read-only by
  default) is the way to check it.
