# 🔥 esphome-kiln-controller

Control a kiln and run firing schedules from an ESP board running ESPHome, with
a web UI served from the device's own page.

| Path                                 | What                                                                                            |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| [`firmware`](firmware)               | ESPHome `kiln_api` external component (C++): the `/kiln/*` HTTP API and the firing control loop |
| [`apps/react-web`](apps/react-web)   | React and shadcn/ui UI, loaded by the device from GitHub Pages (`index.js` / `index.css`)       |
| [`apps/web`](apps/web)               | Previous Svelte 5 UI, still published under `svelte/` for rollback                              |
| [`apps/simulator`](apps/simulator)   | Hono kiln simulator for hardware-free development                                               |
| [`packages/config`](packages/config) | Shared TypeScript config                                                                        |

Start with the [firmware README](firmware/README.md) to flash a device, and the
[UI README](apps/web/README.md) for how the UI is deployed.

## Browser support

Both web UIs work in Chrome, Edge, Firefox and Safari if you've updated to a
version released in the last two and a half years. We don't support devices
that can't run a recent browser, such as iPads stuck on iPadOS 16 or 17.0.

## Development

Requires Node 26 (`.nvmrc`) and pnpm 12.

```bash
pnpm install
pnpm dev                # React UI and simulator; set apps/react-web/.env.local to proxy to your kiln
pnpm dev:react-web      # React alone, when the simulator is already running
pnpm dev:svelte         # Svelte UI and simulator
pnpm e2e                # React production build in desktop and mobile Chromium
pnpm e2e:svelte         # Svelte production build in desktop Chromium
pnpm build              # build every package
pnpm check-types        # type-check every package
pnpm check              # check formatting and lint with Ultracite (Biome)
pnpm fix                # apply automatic fixes
pnpm firmware:compile   # esphome compile firmware/devices/example_kiln_api.yml (needs ESPHome >= 2026.7)
```

Firmware changes are ESPHome C++ and are not covered by Biome or the TypeScript checks.

### React UI

Run `pnpm dev` and open [Status](http://localhost:5174/#/status).
The React app polls the simulator every five seconds while Status is open.
To monitor a device instead, set `KILN_DEVICE_URL` in `apps/react-web/.env.local`
and restart the dev server. The Schedules page stores schedules on the kiln.

Run `pnpm --filter react-web test` for component tests. Before the first
browser test, run `pnpm --filter e2e exec playwright install chromium`.
`pnpm --filter react-web build` produces the device assets in
`apps/react-web/dist`.

GitHub Pages publishes three copies of the UI:

| Path       | UI                                                  |
| ---------- | --------------------------------------------------- |
| `/`        | React. The URLs in the example device config        |
| `/react/`  | React, for devices that opted in before the cutover |
| `/svelte/` | Svelte, for rollback                                |

#### Importing a schedule from CSV

Choose **Import CSV** at any time while creating a schedule.
Paste CSV into the text box or choose **Upload CSV file**
to fill it from a UTF-8 file. Edit the text as needed, then choose **Import steps**.
This replaces all current steps and preserves the schedule name.

Use one step per line, up to 40 steps.
The columns are ramp (1–9999 °C/h), target (1–1400 °C) and hold (0–43200 minutes).
Use whole numbers and enter `0` for no hold.

```csv
ramp,target,hold
100,600,15
150,950,30
100,1100,0
```

The header is optional. The same example without a header is

```csv
100,600,15
150,950,30
100,1100,0
```

Review the imported steps and correct any highlighted values before choosing
**Save schedule**. The browser reads the file locally. Importing and saving
never start a firing.

## Credits

This is a hard fork of the [kiln-controller](https://github.com/kiln-controller)
project by [Wilmar den Ouden (@wilmardo)](https://github.com/wilmardo), which was
split across [kiln-controller/esphome-kiln-api](https://github.com/kiln-controller/esphome-kiln-api)
and [kiln-controller/ui](https://github.com/kiln-controller/ui). The original
history of both is kept in this repository (`git log -- firmware`, `git log -- apps/web`).
See [NOTICE](NOTICE).

Also inspired by:

- [esphome/esphome](https://www.esphome.io/)
- [jbruce12000/kiln-controller](https://github.com/jbruce12000/kiln-controller)
- [libretiny-eu/esphome-kickstart](https://github.com/libretiny-eu/esphome-kickstart)
- [ssieb/custom_components](https://github.com/ssieb/custom_components)

Scaffolded with [Better-T-Stack](https://better-t-stack.dev) (`bts.jsonc`).
