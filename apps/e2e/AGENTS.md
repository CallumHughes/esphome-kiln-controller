# apps/e2e: Playwright end-to-end tests (package `e2e`)

Drives the **production** UI builds (what the device loads) against the simulator. Root `pnpm e2e` builds `react-web` and runs the React suite headless (see "React" below). `pnpm e2e:svelte` builds `web` and runs the Svelte suite described first. `pnpm --filter e2e e2e:ui` opens Playwright's UI for the React suite. First time locally: `pnpm --filter e2e exec playwright install chromium`.

## How it's wired

- `playwright.config.ts` starts everything per project, on ports from `servers.ts` (off the `pnpm dev` defaults, so both can run):
  - `simulator`: the simulator (`SIM_SPEED` 600) plus `vite preview` of `apps/web/dist`.
  - `kiln-unreachable`: a second preview proxied to a port nothing listens on. Only `kiln-unreachable.spec.ts` runs there.
- `preview.config.ts` serves `../web/dist` and proxies `/kiln` and `/events` to `KILN_URL`. The production build calls those on its own origin, as on the device. Leave `apps/web/vite.config.ts` alone (see `apps/web/AGENTS.md`).
- One simulator is shared, so tests run one at a time. The auto `resetKiln` fixture cancels any schedule before and after each test.

## Conventions

These follow the `playwright-e2e-conventions` skill from `CallumHughes/drop-watch`:

- Specs live in `tests/specs/` and import `test` and `expect` from `tests/fixtures.ts`, never from `@playwright/test`.
- Fixtures provide helper functions (`scheduleEditor`, `statusPage`) for workflows that take several steps. The suite is small, so there are no page-object classes. Keep `expect` in the specs.
- Use role, label or placeholder locators. If an element has no accessible name, add one in `apps/web` (an `aria-label`); don't fall back to CSS selectors.
- No `waitForTimeout`. Status polls every 5 s, so give assertions that wait on kiln state a longer timeout.
- Take error strings from `packages/contract` (`ERROR_REASONS`), not copies.

## React

`pnpm e2e` builds the React app and runs `tests/react` with
`playwright.react.config.ts` on desktop and mobile Chromium. The preview uses
port 4182. A second React preview on port 4183 proxies to a port nothing
listens on, and only `tests/react/kiln-unreachable.spec.ts` runs there (project
`kiln-unreachable`). Run the Svelte and React suites sequentially as both start a
simulator on port 3100. React uses `simulatorUrl: null` to skip automatic
cancel requests. Tests that fire the kiln use `tests/react/reset-kiln.ts`
before and after each test. It cancels and waits for a library POST with no
body to reach validation, so writes are ready even when there was nothing
to delete. The firing spec also empties the library. Keep the separate
device-page test loading only the compiled JS and CSS from a second origin.
