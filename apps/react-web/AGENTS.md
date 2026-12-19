# apps/react-web

React 19 + Vite SPA in development alongside Svelte. See [epic #34](https://github.com/CallumHughes/esphome-kiln-controller/issues/34).
Svelte remains the deployed UI. Keep Pages pointed at `apps/web/dist` until cutover.

- Use React Router HashRouter for `#/` and `#/status`. Use Tailwind v4 and shadcn/ui with the `@/` alias. Keep components in kebab-case files.
- Use TanStack Query for device data and type-only imports from the shared contract. Poll while Status is mounted. Preserve readings, scroll and focus across refreshes. Keep firing controls separate from schedule storage.
- ESPHome supplies `<esp-app>` and loads `index.js` and `index.css` by URL. Keep both at the output root, use relative asset paths, and avoid chunks, external fonts or other runtime assets.
- Production API calls use the device origin. Development uses `/api/` and proxies to the simulator on port 3000 unless `KILN_DEVICE_URL` overrides it. Never read private env files.
- Run `pnpm dev:react` from the root, or `pnpm dev:react-web` if the simulator is already running. Check with `pnpm check`, `pnpm --filter react-web check-types`, `pnpm --filter react-web test` and `pnpm e2e:react`.
