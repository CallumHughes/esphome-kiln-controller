# apps/web: kiln UI (package `web`)

The previous UI, kept for rollback: Pages publishes it under `svelte/`. New UI work goes to `apps/react-web`.

Svelte 5 (runes) + Vite SPA with `svelte-spa-router` (hash routes: `#/` schedules, `#/status`), sveltestrap and uPlot. Saved schedules live in `localStorage`. The device's API state comes from polling `GET kiln/state`, and logs from the ESPHome `/events` SSE stream (`src/kiln-app.svelte`).

## The build output is load-bearing

- ESPHome's `web_server` builds its own page and loads exactly **`index.js` and `index.css` from the root of `dist/`**, by URL (`css_url` / `js_url`). Don't change the `build` / `rollupOptions` / `assetsDir` / `base` settings in `vite.config.ts`, don't add code splitting, and don't switch to SvelteKit. CI checks that both files exist.
- API URLs are built from `import.meta.env.VITE_KILN_URL`:
  - In production it's `/` (same origin as the device). `.env.production` is committed on purpose.
  - In dev it's `/api/`, proxied by Vite to `KILN_DEVICE_URL`. `vite.config.ts` sets both for `vite dev`: `KILN_DEVICE_URL` defaults to the simulator (`apps/simulator`, port 3000), and `.env.local`, gitignored and not for reading, overrides it to point at a real kiln. Don't add a `.env.development`: Vite ranks it above `.env.local`.

  `README.md` explains the precedence rules.

## Checks

- `pnpm --filter web dev` / `build` / `check-types` (svelte-check).
- The Ultracite Svelte preset in `apps/web/biome.jsonc` enables Biome checks for scripts, markup and styles. The component overrides account for Svelte bindings and store reactivity.
- `pnpm --filter web test` runs Vitest and Svelte Testing Library in jsdom with mocked network calls and contract fixtures. CI includes it via `pnpm -r --if-present test`.
- `pnpm e2e:svelte` runs its Playwright suite.
- To check a change by hand, run root `pnpm dev:svelte` and use the simulator. `pnpm --filter web build && pnpm --filter web preview` checks the production build; without a kiln, its Status page should show "Could not reach the kiln".
