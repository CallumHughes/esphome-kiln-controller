# 🔥 esphome-kiln-controller

Control a kiln and run firing schedules from an ESP board running ESPHome, with
a web UI served from the device's own page.

| Path                                 | What                                                                                            |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| [`firmware`](firmware)               | ESPHome `kiln_api` external component (C++): the `/kiln/*` HTTP API and the firing control loop |
| [`apps/web`](apps/web)               | React and shadcn/ui UI, loaded by the device from GitHub Pages (`index.js` / `index.css`)       |
| [`apps/simulator`](apps/simulator)   | Hono kiln simulator for hardware-free development                                               |
| [`packages/config`](packages/config) | Shared TypeScript config                                                                        |

Start with the [firmware README](firmware/README.md) to flash a device, and the
[web UI section](#web-ui) below for how the UI is built and deployed.

## Safety

**This software controls mains-powered heating equipment. A fault can cause
fire, electric shock, serious injury or death.** It's a hobby project, not a
certified safety device. It comes with no warranty, and you use it at your own
risk. You're responsible for making sure your installation is safe and meets
local regulations.

These precautions aren't a complete list, and following them doesn't guarantee
safety:

- Fit an over-temperature cut-off that works independently of this controller
  and disconnects the heater power. SSRs can fail closed, and then software
  can't turn the heater off.
- The firmware and the example config's failsafe are only designed to stop a
  firing when the temperature reading is lost. They won't catch a reading that is
  wrong but plausible, such as from a thermocouple that has slipped out of the
  kiln.
- Don't leave a firing unattended, and don't rely on the web UI or Home
  Assistant to warn you or to stop the kiln.
- Have mains wiring done or checked by a qualified electrician.
- Test with the heater disconnected first, then with a short supervised firing.
  Repeat after changing the hardware, config or firmware.

## Browser support

The web UI works in Chrome, Edge, Firefox and Safari if you've updated to a
version released in the last two and a half years. We don't support devices
that can't run a recent browser, such as iPads stuck on iPadOS 16 or 17.0.

## Development

Requires Node 26 (`.nvmrc`) and pnpm 12.

```bash
pnpm install
pnpm dev                # UI and simulator; set apps/web/.env.local to proxy to your kiln
pnpm dev:web            # UI alone, when the simulator is already running
pnpm e2e                # production build in desktop and mobile Chromium
pnpm build              # build every package
pnpm check-types        # type-check every package
pnpm check              # check formatting and lint with Ultracite (Biome)
pnpm fix                # apply automatic fixes
pnpm firmware:compile   # esphome compile firmware/devices/example_kiln_api.yml (needs ESPHome >= 2026.12)
```

Firmware changes are ESPHome C++ and are not covered by Biome or the TypeScript checks.

### Web UI

Run `pnpm dev` and open [Status](http://localhost:5174/#/status).
The UI polls the simulator every five seconds while Status is open.
To monitor a device instead, set `KILN_DEVICE_URL` in `apps/web/.env.local`
and restart the dev server. The Schedules page stores schedules on the kiln.

Status shows the [last firing and opening guidance](firmware/README.md#last-firing-and-opening-status)
for 24 hours. A hot kiln continues to show Cooling after the summary expires.
Use `SIM_SPEED=3600 pnpm dev` to watch a simulated firing cool faster.

Run `pnpm --filter web test` for component tests. Before the first
browser test, run `pnpm --filter e2e exec playwright install chromium`.
`pnpm --filter web build` produces the device assets in
`apps/web/dist`.

#### How the build is served

The device serves the page itself and loads the UI from the `css_url` / `js_url`
in its ESPHome config. `.github/workflows/pages.yml` builds the UI for changes to
`apps/web/`, `packages/`, the pnpm lockfile or workspace file, and the Pages
workflows. Pull requests only build, as part of CI. Matching pushes to `main`
automatically publish the build to GitHub Pages, at the site root and under
`react/`, after the build succeeds. To redeploy manually, choose Actions →
Deploy to GitHub Pages → Run workflow on `main`.

- Whatever is deployed runs on the device's own page, with full access to its
  API. Devices pick up the new UI on page load once caches refresh. Deploying
  the UI does not flash the device.
- Pages caches files for about 10 minutes, so a new deploy can take that long to
  reach the device's page (a hard refresh skips the browser's copy).
- The browser opening the device needs internet access to fetch the UI. The API
  calls themselves still go straight to the device.
- `raw.githubusercontent.com` URLs won't work: GitHub serves them as
  `text/plain` with `nosniff`, so browsers refuse to run them.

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
history of both is kept in this repository (`git log -- firmware`, and for the
original Svelte UI, `git log -- apps/web` up to its retirement in #52; `apps/web` now holds the React UI).
See [NOTICE](NOTICE).

Also inspired by:

- [esphome/esphome](https://www.esphome.io/)
- [jbruce12000/kiln-controller](https://github.com/jbruce12000/kiln-controller)
- [libretiny-eu/esphome-kickstart](https://github.com/libretiny-eu/esphome-kickstart)
- [ssieb/custom_components](https://github.com/ssieb/custom_components)

Scaffolded with [Better-T-Stack](https://better-t-stack.dev) (`bts.jsonc`).
