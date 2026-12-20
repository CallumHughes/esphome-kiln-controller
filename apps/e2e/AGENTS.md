# apps/e2e: Playwright end-to-end tests (package `e2e`)

Drives the **production** UI build (what the device loads) against the simulator. Root `pnpm e2e` builds `web` and runs the suite headless on desktop and mobile Chromium. `pnpm --filter e2e e2e:ui` opens Playwright's UI. First time locally: `pnpm --filter e2e exec playwright install chromium`.

## How it's wired

- There are no `webServer`s. Tests run in parallel (`fullyParallel`; 4 workers in CI, Playwright's default locally), and each worker starts its own servers in `tests/fixtures.ts`, using `servers.ts`:
  - a simulator (`startSimulator` from `simulator/server`) on a free port, in memory, at real-time speed;
  - a `vite preview` of `apps/web/dist` on a free port, which proxies `/kiln` and `/sim` to that simulator. The production build calls `/kiln/*` on its own origin, as on the device. The `baseURL` fixture is this preview, so `page`, `request` and the API helpers all reach the worker's own kiln. Use relative URLs.
- The `kiln-unreachable` project sets the `kiln: "unreachable"` option: its workers start no simulator, and the preview proxies to a port nothing listens on. Only `tests/kiln-unreachable.spec.ts` runs there.
- Workers don't share a kiln, but tests within one worker run one after another on the same kiln. Tests that fire the kiln call `tests/reset-kiln.ts` before and after each test. It cancels and waits for a library POST with no body to reach validation, so writes are ready even when there was nothing to delete. The firing spec also empties the library. Don't rely on what an earlier test left behind: which tests share a worker changes from run to run.
- `tests/power-cut.ts` calls the simulator's `POST /sim/power-cut`, which leaves a running firing awaiting review. `resetKiln`'s cancel discards it and checks nothing is left. The cut moves the simulator's clock ahead by `outage_seconds`, so specs pass 0. `recovery.spec.ts` covers review, resume, a second cut and discard.
- Keep the separate device-page test in `status.spec.ts`, which loads only the compiled JS and CSS from a second origin.

## Conventions

These follow the `playwright-e2e-conventions` skill from `CallumHughes/drop-watch`:

- Specs live in `tests/` and import `test` and `expect` from `tests/fixtures.ts`, never from `@playwright/test`.
- Fixtures provide helper functions (`scheduleLibrary`, `statusPage`) for workflows that take several steps. The suite is small, so there are no page-object classes. Keep `expect` in the specs.
- Use role, label or placeholder locators. If an element has no accessible name, add one in `apps/web` (an `aria-label`); don't fall back to CSS selectors.
- No `waitForTimeout`, and don't wait out a 5 s poll. Take the `polls` fixture, which installs `page.clock` before the page loads: `polls.next()` brings the next poll forward and waits for a reading from a new request, never one that joined a request already in flight, and `polls.until((expectSoon) => …)` keeps moving it until the assertion passes, for kiln state that may change a moment after the test asks. Each poll it brings forward leaves the page's clock at the real time, because Status compares it with the simulator's.
- Take error strings from `packages/contract` (`ERROR_REASONS`), not copies.
