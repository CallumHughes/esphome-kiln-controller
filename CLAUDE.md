# esphome-kiln-controller

pnpm workspace scaffolded with Better-T-Stack (no Nx/Turborepo). Node 24, pnpm 11.

- `firmware/`: ESPHome external component `kiln_api` (C++, `components/kiln_api/`). It serves `/kiln/state`, `/kiln/schedule` and `/kiln/schedule/cancel`, and runs the ramp/hold control loop in `KilnApi::update()`. Its `package.json` only wraps the ESPHome CLI.
- `apps/web/`: Svelte 5 + Vite SPA (not SvelteKit). Package name `web`.
- `apps/simulator/`: Hono placeholder. Package name `simulator`.
- `packages/config/`: shared tsconfig.

## Commands

- `pnpm dev`: UI dev server. Put the kiln's address in `apps/web/.env.local` (`KILN_DEVICE_URL`, `VITE_KILN_URL=/api/`).
- `pnpm build`, `pnpm check-types`, `pnpm check` (Biome; `pnpm biome ci .` in CI).
- `pnpm firmware:compile`: compiles `firmware/example_kiln_api.yml`. That config pulls `kiln_api` from GitHub `main`, not your working tree.

## Constraints that are easy to break

- **The UI build must emit exactly `index.js` + `index.css` at the root of `apps/web/dist`.** ESPHome's `web_server` loads those two files by URL (`css_url`/`js_url`). Don't change the `build` section of `apps/web/vite.config.ts` or switch to SvelteKit.
- `apps/web/.env.production` (`VITE_KILN_URL=/`) is committed on purpose. See `apps/web/README.md`.
- GitHub Pages deploys are manual (`workflow_dispatch` on `main`). The deployed JS runs on the device's own page and can start firings and upload firmware.
- ESPHome `web_server_idf` only sends a fixed set of HTTP status codes and turns any other into 500: 200/404/409, plus 204/400/401/422 from 2026.7. No 304. See the comments in `firmware/components/kiln_api/kiln_api.cpp`.
- Request/response JSON is defined twice by hand: `KilnApi::get_state()` / `handle_schedule_request` in C++, and `apps/web/src/lib/stores.ts`. Keep them in step until the shared contract package exists (see the GitHub issues).
- Biome doesn't format `firmware/` and only sees the `<script>` part of `.svelte` files. `biome.json` has an override for the false positives.
- `apps/web` has 11 svelte-check errors that predate the merge, so CI leaves `web` out of `check-types` until they're fixed.
