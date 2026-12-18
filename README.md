# 🔥 esphome-kiln-controller

Control a kiln and run firing schedules from an ESP board running ESPHome, with
a web UI served from the device's own page.

| Path                                 | What                                                                                            |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| [`firmware`](firmware)               | ESPHome `kiln_api` external component (C++): the `/kiln/*` HTTP API and the firing control loop |
| [`apps/web`](apps/web)               | Svelte 5 + Vite UI, loaded by the device from GitHub Pages (`index.js` / `index.css`)           |
| [`apps/simulator`](apps/simulator)   | Hono app, to become a kiln simulator for hardware-free development (placeholder for now)        |
| [`packages/config`](packages/config) | Shared TypeScript config                                                                        |

Start with the [firmware README](firmware/README.md) to flash a device, and the
[UI README](apps/web/README.md) for local UI development and how the UI is deployed.

## Development

Requires Node 26 (`.nvmrc`) and pnpm 12.

```bash
pnpm install
pnpm dev                # UI dev server; set apps/web/.env.local to proxy to your kiln
pnpm build              # build every package
pnpm check-types        # type-check every package
pnpm check              # check formatting and lint with Ultracite (Biome)
pnpm fix                # apply automatic fixes
pnpm firmware:compile   # esphome compile firmware/devices/example_kiln_api.yml (needs ESPHome >= 2026.7)
```

Firmware changes are ESPHome C++ and are not covered by Biome or the TypeScript checks.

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
