import { svelte } from "@sveltejs/vite-plugin-svelte";
import { defineConfig, loadEnv } from "vite";

const API_PREFIX = /^\/api/u;

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
	const env = loadEnv(mode, process.cwd(), "");
	// In dev the UI always calls /api/, which the proxy below forwards to
	// KILN_DEVICE_URL: the kiln simulator (apps/simulator, port 3000) unless
	// .env.local names a real kiln. These defaults live here, not in
	// .env.development, because Vite ranks .env.[mode] above .env.local and
	// would silently override the user's device address.
	if (command === "serve") {
		env.KILN_DEVICE_URL ||= "http://localhost:3000/";
		// Vite reads the env files after this runs, and process.env outranks
		// them, so this beats the "/" in the committed .env (meant for builds).
		process.env.VITE_KILN_URL ||= "/api/";
	}
	return {
		plugins: [svelte()],
		server: {
			proxy: env.KILN_DEVICE_URL
				? {
						"/api": {
							target: env.KILN_DEVICE_URL,
							changeOrigin: true,
							rewrite: (path) => path.replace(API_PREFIX, ""),
							configure: (proxy) => {
								proxy.on("proxyReq", (proxyReq) => {
									proxyReq.removeHeader("if-none-match");
								});
							},
						},
					}
				: undefined,
		},
		// Relative, so dist/index.html finds index.js/index.css wherever it is
		// served: the GitHub Pages demo lives under /kiln-ui/, not the domain root.
		// The device loads the two files by full URL, so this doesn't affect it.
		base: "./",
		build: {
			sourcemap: true,
			// Emit at the output root, not assets/, so the files line up with the
			// css_url / js_url the device is configured with (http://<host>/index.css
			// and /index.js). ESPHome builds its own page and loads those two by URL.
			assetsDir: "",
			// https://github.com/vitejs/vite/issues/378#issuecomment-768816653
			rollupOptions: {
				output: {
					entryFileNames: "[name].js",
					chunkFileNames: "[name].js",
					assetFileNames: "[name].[ext]",
				},
			},
		},
	};
});
