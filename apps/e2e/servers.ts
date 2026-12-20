// Ports and URLs for the servers playwright.config.ts starts. They're off the
// defaults (simulator 3000, vite 5174/4173) so `pnpm dev` can keep running.
export const SIMULATOR_URL = "http://127.0.0.1:3100";
// The production UI, proxied to the simulator.
export const UI_PORT = 4182;
// The production UI, proxied to a port nothing listens on: the kiln is down.
export const UNREACHABLE_UI_PORT = 4183;
export const UNREACHABLE_KILN_URL = "http://127.0.0.1:3199";
