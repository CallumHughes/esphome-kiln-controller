// The servers each Playwright worker starts for itself (see tests/fixtures.ts):
// a simulated kiln, and a `vite preview` of the production UI proxied to it.
import { fileURLToPath } from "node:url";
import { startSimulator } from "simulator/server";
import { preview } from "vite";

// The kiln-unreachable project's previews proxy here, where nothing listens.
// It's below the ephemeral range the OS picks the other servers' ports from.
export const UNREACHABLE_KILN_URL = "http://127.0.0.1:3199";

/** A kiln of the worker's own, so tests in other workers can't change it. */
export function startKiln() {
	return startSimulator({
		port: 0,
		hostname: "127.0.0.1",
		// Status compares the simulator's firing start time with the browser clock.
		speed: 1,
	});
}

/**
 * Serves apps/web/dist, which `pnpm e2e` builds first. The production build
 * calls /kiln/* on its own origin, as on the device, so the preview proxies
 * that to `kilnUrl`. /sim/* goes there too, for the simulator's power cut.
 */
export async function startPreview(kilnUrl: string) {
	const server = await previewOnFreePort(kilnUrl);
	const address = server.httpServer.address();
	if (!address || typeof address === "string") {
		throw new Error("vite preview isn't listening on a port");
	}
	return {
		url: `http://127.0.0.1:${address.port}`,
		close: () => server.close(),
	};
}

const PORT_TAKEN = /already in use/u;

/**
 * With port 0, Vite finds a free port, lets it go, then binds it again.
 * Another worker's server can take it in between, so try again with a new one.
 */
async function previewOnFreePort(kilnUrl: string, attempts = 5) {
	try {
		return await startVitePreview(kilnUrl);
	} catch (error) {
		if (
			attempts > 1 &&
			error instanceof Error &&
			PORT_TAKEN.test(error.message)
		) {
			return previewOnFreePort(kilnUrl, attempts - 1);
		}
		throw error;
	}
}

function startVitePreview(kilnUrl: string) {
	return preview({
		configFile: false,
		root: fileURLToPath(new URL("../web", import.meta.url)),
		// The kiln-unreachable project's proxy fails on purpose, every request.
		logLevel: kilnUrl === UNREACHABLE_KILN_URL ? "silent" : "warn",
		preview: {
			host: "127.0.0.1",
			port: 0,
			proxy: { "/kiln": kilnUrl, "/sim": kilnUrl },
		},
	});
}
