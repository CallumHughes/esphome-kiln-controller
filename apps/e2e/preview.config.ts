// The production build calls /kiln/* on its own origin, as on the device.
// Each Playwright preview sets KILN_URL to the kiln it proxies to.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const target = process.env.KILN_URL;
if (!target) {
	throw new Error("Set KILN_URL to the kiln the preview should proxy to");
}

export default defineConfig({
	// Serve apps/web/dist with same-origin device endpoints.
	root: fileURLToPath(new URL("../web", import.meta.url)),
	preview: {
		host: "127.0.0.1",
		strictPort: true,
		proxy: { "/kiln": target },
	},
});
