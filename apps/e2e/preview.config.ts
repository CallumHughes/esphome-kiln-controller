// The E2E build pins VITE_KILN_URL=/ so an exported device URL can't bypass
// this proxy. Each Playwright project sets KILN_URL for /kiln/* and /events.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const target = process.env.KILN_URL;
if (!target) {
	throw new Error("Set KILN_URL to the kiln the preview should proxy to");
}

export default defineConfig({
	// Serve the selected production build with same-origin device endpoints.
	root: fileURLToPath(
		new URL(
			process.env.REACT_PREVIEW ? "../react-web" : "../web",
			import.meta.url
		)
	),
	preview: {
		host: "127.0.0.1",
		strictPort: true,
		proxy: { "/kiln": target, "/events": target },
	},
});
