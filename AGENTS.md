# esphome-kiln-controller

Kiln controller: an ESPHome C++ component that runs firing schedules, plus a web
UI the device loads from GitHub Pages. pnpm workspace scaffolded with
Better-T-Stack (no Nx/Turborepo). Node 26, pnpm 12.

Each area has its own `AGENTS.md`, which loads when you open a file there.
Only the essentials are kept here.

| Path                | What                                                                                      | Details                       |
| ------------------- | ----------------------------------------------------------------------------------------- | ----------------------------- |
| `firmware/`         | ESPHome `kiln_api` component: the `/kiln/*` HTTP API and the ramp/hold control loop (C++) | `firmware/AGENTS.md`          |
| `apps/react-web/`   | React + Vite SPA, package `react-web`: the deployed UI                                    | `apps/react-web/AGENTS.md`    |
| `apps/web/`         | Svelte 5 + Vite SPA (not SvelteKit), package `web`: previous UI, kept for rollback        | `apps/web/AGENTS.md`          |
| `apps/simulator/`   | Hono app, package `simulator`: a simulated kiln (API, logs, thermal model) for dev        | `apps/simulator/AGENTS.md`    |
| `apps/e2e/`         | Playwright tests of the production UI build against the simulator                         | `apps/e2e/AGENTS.md`          |
| `packages/contract` | zod schemas, fixtures and JSON Schema for the `/kiln/*` JSON API                          | `packages/contract/AGENTS.md` |
| `packages/config`   | Shared tsconfig                                                                           | none                          |

## Commands

- `pnpm dev`: React dev server plus the kiln simulator, which the UI talks to by default. Set `KILN_DEVICE_URL` in `apps/react-web/.env.local` to proxy to a real kiln instead. `SIM_SPEED=3600 pnpm dev` runs firings faster. `pnpm dev:svelte` does the same for Svelte.
- `pnpm e2e`: builds the React UI and runs the Playwright suite against the simulator (`apps/e2e/AGENTS.md`). `pnpm e2e:svelte` runs the Svelte suite.
- `pnpm build`, `pnpm check-types`, `pnpm test`. Run `pnpm check` for the same Ultracite checks as CI and `pnpm fix` to apply fixes.
- `pnpm firmware:compile`: ESPHome compile. See `firmware/AGENTS.md` first.

## Always true

- **This code controls a heater that reaches 1400 °C.** Changes to scheduling, ramp, hold or cancel behaviour need tests or a clear explanation, and a short test firing before release.
- The JSON API is defined in `packages/contract`, and both UIs take their types from there. The firmware C++ is written by hand against it: change the contract and `firmware/components/kiln_api/json_contract.cpp` together. The firmware tests (`firmware/test/contract`) check it against the contract's fixtures and JSON Schema, so a change made on only one side fails CI.
- **Browser support** follows Baseline Widely Available as of today. Both UIs may use features supported by all major browsers, including desktop browsers and Safari on iOS, for at least 30 months. Vite's default `build.target` handles syntax only. Check each browser API's Baseline status on MDN or [webstatus.dev](https://webstatus.dev/) before using it. Don't override `build.target`.
- Matching pushes to `main` automatically deploy the UI to GitHub Pages: React at the root and under `react/`, Svelte under `svelte/` for rollback. Keep all three paths. The deployed JS runs on the kiln's own page. Only trigger a manual redeploy when asked.
- Don't read or print gitignored env files (`.env`, `.env.local`, `*.local`). They can hold device addresses and secrets.
- Remaining work is tracked in GitHub issues on `CallumHughes/esphome-kiln-controller`.

## Agent skills

- `hono`, `ultracite`, `shadcn`, `vercel-react-best-practices` and `vercel-composition-patterns` are committed in `.agents/skills` and pinned in `skills-lock.json`. Add skills with `pnpm dlx skills add <source> -p -s <skill> -a universal claude-code`, and record them in `bts.jsonc`.
- `tsdown` and `varlock` skills come from their npm packages. They're approved under `permissions` in `pnpm-workspace.yaml`, and pnpm links them and gitignores the links. Review a package's skills before approving them.

# Ultracite Code Standards

- Use `pnpm exec ultracite doctor` to diagnose the installation.
- Root `biome.json` extends Ultracite's core and Vitest presets. `apps/web/biome.jsonc` adds Svelte. Keep project overrides after the presets.
- Use kebab-case filenames, including Svelte components. Use `test()` at the top level and `it()` inside `describe()`.
- Husky runs lint-staged on commit. The Codex hook formats files edited with `apply_patch` and leaves unused imports for the full check.
