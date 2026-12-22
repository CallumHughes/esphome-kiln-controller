# esphome-kiln-controller

Kiln controller: an ESPHome C++ component that runs firing schedules, plus a web
UI the device loads from GitHub Pages. pnpm workspace scaffolded with
Better-T-Stack (no Nx/Turborepo). Node 26, pnpm 12.

Each area has its own `AGENTS.md`, which loads when you open a file there.
Only the essentials are kept here.

| Path                | What                                                                                      | Details                       |
| ------------------- | ----------------------------------------------------------------------------------------- | ----------------------------- |
| `firmware/`         | ESPHome `kiln_api` component: the `/kiln/*` HTTP API and the ramp/hold control loop (C++) | `firmware/AGENTS.md`          |
| `apps/web/`         | React + Vite SPA, package `web`: the UI                                                   | `apps/web/AGENTS.md`          |
| `apps/simulator/`   | Hono app, package `simulator`: a simulated kiln (API and thermal model) for dev           | `apps/simulator/AGENTS.md`    |
| `apps/e2e/`         | Playwright tests of the production UI build against the simulator                         | `apps/e2e/AGENTS.md`          |
| `packages/contract` | zod schemas, fixtures and JSON Schema for the `/kiln/*` JSON API                          | `packages/contract/AGENTS.md` |
| `packages/config`   | Shared tsconfig                                                                           | none                          |

## Commands

- `pnpm dev`: the UI's dev server plus the kiln simulator, which the UI talks to by default. Set `KILN_DEVICE_URL` in `apps/web/.env.local` to proxy to a real kiln instead. `SIM_SPEED=3600 pnpm dev` runs firings faster.
- `pnpm e2e`: builds the UI and runs the Playwright suite against the simulator (`apps/e2e/AGENTS.md`).
- `pnpm build`, `pnpm check-types`, `pnpm test`. `pnpm test` runs one package at a time, because the C++ build and the web tests competing for CPU made tests time out. CI runs the firmware tests in their own job. `main` requires only the `check` job, which auto-merge waits for. It passes when every other `ci.yml` job passed or was skipped by the path filter, so add new jobs to its `needs` and its script. Run `pnpm check` for the same Ultracite checks as CI and `pnpm fix` to apply fixes.
- `pnpm firmware:compile`: ESPHome compile. See `firmware/AGENTS.md` first.

## Always true

- **This code controls a heater that reaches 1400 °C.** Changes to scheduling, ramp, hold or cancel behaviour need tests or a clear explanation, and a short test firing before release. Record tests on the real kiln, including that firing, in `docs/device-tests/` (copy `template.md`). Until it's logged, list the firing a merged change needs under "Owed before the next release" in that folder's `README.md`.
- The JSON API is defined in `packages/contract`, and the UI takes its types from there. The firmware C++ is written by hand against it: change the contract and `firmware/components/kiln_api/json_contract.cpp` together. The firmware tests (`firmware/test/contract`) check it against the contract's fixtures and JSON Schema, so a change made on only one side fails CI.
- **Browser support** follows Baseline Widely Available as of today. The UI may use features supported by all major browsers, including desktop browsers and Safari on iOS, for at least 30 months. Vite's default `build.target` handles syntax only. Check each browser API's Baseline status on MDN or [webstatus.dev](https://webstatus.dev/) before using it. Don't override `build.target`.
- Matching pushes to `main` automatically deploy the UI to GitHub Pages, at the root and under `react/`. Keep both paths. The deployed JS runs on the kiln's own page. Only trigger a manual redeploy when asked.
- Don't read or print gitignored env files (`.env`, `.env.local`, `*.local`). They can hold device addresses and secrets.
- Remaining work is tracked in GitHub issues on `CallumHughes/esphome-kiln-controller`.

## Dependency updates

- Renovate (the hosted Mend app) is configured in `.github/renovate.json`. It runs weekly and keeps a Dependency Dashboard issue. It covers npm and the `pnpm-workspace.yaml` catalog, GitHub Actions (pinned to commit digests), `.nvmrc`, `engines.node`, `packageManager`, and the `esphome==` pins in `firmware/package.json`, through a custom regex manager. Dependabot only sends security alerts.
- Only non-major updates to `@types/*` (except React's), lint/format tooling and test tooling automerge, and only once every check passes. Nothing else automerges: ESPHome, Node, pnpm, Actions, UI runtime deps, build tooling and majors all need review.
- `.github/workflows/renovate-claude.yml` has Claude verify each Renovate PR that won't automerge. It runs the checks and e2e, pushes minimal fixes to the branch and comments. It never edits `firmware/`. Add the `claude-verify` label to run it again. It needs the `CLAUDE_CODE_OAUTH_TOKEN` secret.
- Never automerge an ESPHome bump. Follow its PR notes: compile the firmware, run the firmware tests, check the ArduinoJson pin in `firmware/test/CMakeLists.txt`, and owe a test firing before release.

## Agent skills

- `hono`, `ultracite`, `shadcn`, `vercel-react-best-practices` and `vercel-composition-patterns` are committed in `.agents/skills` and pinned in `skills-lock.json`. Add skills with `pnpm dlx skills add <source> -p -s <skill> -a universal claude-code`, and record them in `bts.jsonc`.
- `tsdown` and `varlock` skills come from their npm packages. They're approved under `permissions` in `pnpm-workspace.yaml`, and pnpm links them and gitignores the links. Review a package's skills before approving them.

# Ultracite Code Standards

- Use `pnpm exec ultracite doctor` to diagnose the installation.
- Root `biome.json` extends Ultracite's core and Vitest presets. `apps/web/biome.jsonc` adds React. Keep project overrides after the presets.
- Use kebab-case filenames, including React components. Use `test()` at the top level and `it()` inside `describe()`.
- Husky runs lint-staged on commit. The Codex hook formats files edited with `apply_patch` and leaves unused imports for the full check.
