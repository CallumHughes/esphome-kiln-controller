# 🔥 Kiln UI (`apps/web`)

The previous UI for the ESPHome based kiln controller, replaced by
[`apps/react-web`](../react-web). GitHub Pages still publishes it under
`svelte/` for rollback. The firmware lives in this monorepo at [`firmware`](../../firmware); see its
README to get started.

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

## How the build is served

The device serves the page itself and loads the UI from the `css_url` / `js_url`
in its ESPHome config. `.github/workflows/pages.yml` builds the UI for changes to
`apps/web/`, `apps/react-web/`, `packages/`, the pnpm lockfile or workspace file,
and the workflow itself. Pull requests only build. Matching pushes to `main`
automatically publish to GitHub Pages after the build succeeds: the React build
at the root and under `react/`, and this Svelte build under `svelte/`. To redeploy manually,
choose Actions → Deploy to GitHub Pages → Run workflow on `main`.

Point the device at the published Svelte files with these settings.

```yaml
web_server:
  port: 80
  css_url: https://callumhughes.github.io/esphome-kiln-controller/svelte/index.css
  js_url: https://callumhughes.github.io/esphome-kiln-controller/svelte/index.js
```

No self-hosting is needed. Things to know:

- Whatever is deployed runs on the device's own page, with full access to its
  API. It can start firings and upload firmware. Devices using these URLs pick
  up the new UI on page load once caches refresh. Deploying the UI does not
  flash the device.
- To keep a known build fixed instead, run `pnpm --filter web build` and serve `dist/`
  yourself (any static host on your network works), then point `css_url` /
  `js_url` at that.
- Pages caches files for about 10 minutes, so a new deploy can take that long to
  reach the device's page (a hard refresh skips the browser's copy).
- The browser opening the device needs internet access to fetch the UI. The API
  calls themselves still go straight to the device.

`raw.githubusercontent.com` URLs won't work here: GitHub serves them as
`text/plain` with `nosniff`, so browsers refuse to run them.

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

## Demo

[https://callumhughes.github.io/esphome-kiln-controller/svelte/](https://callumhughes.github.io/esphome-kiln-controller/svelte/)

The status page will not work in the demo since there is no kiln connected. I might make a more functional demo at some point.
