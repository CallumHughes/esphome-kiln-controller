# apps/e2e: Playwright end-to-end tests (package `e2e`)

Drives the **production** UI build (what the device loads) against the simulator. Root `pnpm e2e` builds `web` and runs the suite headless on desktop and mobile Chromium. `pnpm --filter e2e e2e:ui` opens Playwright's UI. First time locally: `pnpm --filter e2e exec playwright install chromium`.

## How it's wired

- `playwright.config.ts` starts the simulator and two `vite preview`s of `apps/web/dist`, on ports from `servers.ts` (off the `pnpm dev` defaults, so both can run):
  - port 4182, proxied to the simulator on 3100, for the `desktop` and `mobile` projects;
  - port 4183, proxied to a port nothing listens on. Only `tests/kiln-unreachable.spec.ts` runs there (project `kiln-unreachable`).
- `preview.config.ts` serves `../web/dist` and proxies `/kiln` to `KILN_URL`. The production build calls `/kiln/*` on its own origin, as on the device.
- One simulator is shared, so tests run one at a time. Tests that fire the kiln call `tests/reset-kiln.ts` before and after each test. It cancels and waits for a library POST with no body to reach validation, so writes are ready even when there was nothing to delete. The firing spec also empties the library.
- `tests/power-cut.ts` calls the simulator's `POST /sim/power-cut`, which leaves a running firing awaiting review. `resetKiln`'s cancel discards it and checks nothing is left. The cut moves the simulator's clock ahead by `outage_seconds`, so specs pass 0. `recovery.spec.ts` covers review, resume, a second cut and discard.
- Keep the separate device-page test in `status.spec.ts`, which loads only the compiled JS and CSS from a second origin.

## Conventions

These follow the `playwright-e2e-conventions` skill from `CallumHughes/drop-watch`:

- Specs live in `tests/` and import `test` and `expect` from `tests/fixtures.ts`, never from `@playwright/test`.
- Fixtures provide helper functions (`scheduleLibrary`, `statusPage`) for workflows that take several steps. The suite is small, so there are no page-object classes. Keep `expect` in the specs.
- Use role, label or placeholder locators. If an element has no accessible name, add one in `apps/web` (an `aria-label`); don't fall back to CSS selectors.
- No `waitForTimeout`. Status polls every 5 s, so give assertions that wait on kiln state a longer timeout.
- Take error strings from `packages/contract` (`ERROR_REASONS`), not copies.
