// Ports and URLs for the servers playwright.config.ts starts. They're off the
// defaults (simulator 3000, vite 5173/4173) so `pnpm dev` can keep running.
export const SIMULATOR_URL = "http://127.0.0.1:3100";
// The production UI, proxied to the simulator.
export const UI_PORT = 4180;
// The production UI, proxied to a port nothing listens on: the kiln is down.
export const UNREACHABLE_UI_PORT = 4181;
// The React production UI, proxied to the same dead port.
export const UNREACHABLE_REACT_UI_PORT = 4183;
export const UNREACHABLE_KILN_URL = "http://127.0.0.1:3199";
// Simulated seconds per real second. At 600 a 100 minute hold takes 10 s.
export const SIM_SPEED = 600;
