# apps/web: kiln UI (package `web`)

Svelte 5 (runes) + Vite SPA with `svelte-spa-router` (hash routes: `#/` schedules, `#/status`), sveltestrap and uPlot. Saved schedules live in `localStorage`. The device's API state comes from polling `GET kiln/state`, and logs from the ESPHome `/events` SSE stream (`src/App.svelte`).

## The build output is load-bearing

- ESPHome's `web_server` builds its own page and loads exactly **`index.js` and `index.css` from the root of `dist/`**, by URL (`css_url` / `js_url`). Don't change the `build` / `rollupOptions` / `assetsDir` / `base` settings in `vite.config.ts`, don't add code splitting, and don't switch to SvelteKit. CI checks that both files exist.
- API URLs are built from `import.meta.env.VITE_KILN_URL`:
  - In production it's `/` (same origin as the device). `.env.production` is committed on purpose.
  - In dev it's `/api/`, proxied by Vite to `KILN_DEVICE_URL`. `vite.config.ts` sets both for `vite dev`: `KILN_DEVICE_URL` defaults to the simulator (`apps/simulator`, port 3000), and `.env.local`, gitignored and not for reading, overrides it to point at a real kiln. Don't add a `.env.development`: Vite ranks it above `.env.local`.

  `README.md` explains the precedence rules.

## Checks

- `pnpm --filter web dev` / `build` / `check-types` (svelte-check).
- `check-types` has 11 errors that predate the merge, so CI skips `web` until issue #7 fixes them. Don't add new ones.
- Biome only sees the `<script>` part of `.svelte` files. The `biome.json` override turns off rules that give false positives for markup-only usage and for `$store = $store` reactivity assignments.
- There are no tests yet (issues #9 and #10). To check a change by hand, run root `pnpm dev` and use the simulator. `pnpm --filter web build && pnpm --filter web preview` checks the production build; without a kiln, its Status page should show "Could not reach the kiln".
