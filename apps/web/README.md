# 🔥 Kiln UI (`apps/web`)

The previous UI for the ESPHome based kiln controller, replaced by
[`apps/react-web`](../react-web) and no longer deployed. The firmware lives in
this monorepo at [`firmware`](../../firmware); see its README to get started.

## Local development

No kiln is needed. From the repo root:

```
pnpm install
pnpm dev:svelte
```

This starts the UI on http://localhost:5173/ and the kiln simulator
([`apps/simulator`](../simulator)) on port 3000. The UI talks to the simulator
through the Vite proxy (the defaults are in `vite.config.ts`). By default a
simulated firing runs 60× faster than a real one; `SIM_SPEED=3600 pnpm dev:svelte`
runs an hour every second.

To connect to your device instead, create `apps/web/.env.local` with:

```
KILN_DEVICE_URL=http://<device-ip>/
```

`KILN_DEVICE_URL` sets the Vite proxy target. In dev the app always calls `/api/` and the proxy forwards it server-side (avoiding CORS), so `VITE_KILN_URL` doesn't need setting.

Then start the dev server from the repo root. `pnpm dev:web` starts the UI
without the simulator (`pnpm dev:svelte` works too; the simulator just sits unused):

```
pnpm dev:web
```

## Loading it on a device

GitHub Pages no longer publishes this build. To load it on a device, run
`pnpm --filter web build`, serve `dist/` yourself (any static host on your
network works), and point `css_url` / `js_url` at that.

Because the device serves the page, the API is same-origin and the build uses a
relative base. That comes from `.env.production` (`VITE_KILN_URL=/`), which is
committed on purpose: `.env.local` applies to production builds too and ranks
above `.env`, so without the pin a checkout set up for local development would
quietly produce a bundle calling the dev proxy base. Editing `.env.local` does
not change what `pnpm --filter web build` emits.

If you ever do need a cross-origin build — serving the UI from somewhere other
than the device — pass the base on the command line, which beats both files:

```
VITE_KILN_URL=http://<device-ip>/ pnpm --filter web build
```

That needs the device to answer CORS preflights, so it wants ESPHome >= 2026.7
on the device (earlier builds can't return a 204).
