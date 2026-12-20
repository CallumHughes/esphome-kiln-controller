import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

const apiPrefix = /^\/api/u;

// Ship the notices with the two-file device bundle.
function licenseBanner() {
	const notice = readFileSync(new URL("../../NOTICE", import.meta.url), "utf8");
	const fontLicense = readFileSync(
		new URL(import.meta.resolve("@fontsource-variable/geist/LICENSE")),
		"utf8"
	);
	return `/*!\n${notice}\n${fontLicense}\n*/`;
}

export default defineConfig(({ command, mode, isPreview }) => {
	const dev = command === "serve" && !isPreview && mode !== "test";
	const target =
		dev && loadEnv(mode, process.cwd(), "KILN_DEVICE_URL").KILN_DEVICE_URL;
	return {
		plugins: [react(), tailwindcss()],
		resolve: {
			alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
		},
		base: "./",
		// Production assets run on the device's origin regardless of their Pages URL.
		define: {
			"import.meta.env.VITE_KILN_URL": JSON.stringify(dev ? "/api/" : "/"),
		},
		server: {
			port: 5174,
			strictPort: true,
			proxy: {
				"/api": {
					target: target || "http://localhost:3000/",
					changeOrigin: true,
					rewrite: (path) => path.replace(apiPrefix, ""),
					configure(proxy) {
						proxy.on("proxyReq", (request) =>
							request.removeHeader("if-none-match")
						);
					},
				},
			},
		},
		build: {
			// ESPHome only loads index.js and index.css. Keep Geist in the stylesheet.
			assetsInlineLimit: (path) => path.endsWith(".woff2") || undefined,
			sourcemap: true,
			assetsDir: "",
			cssCodeSplit: false,
			rolldownOptions: {
				output: {
					banner: licenseBanner,
					comments: { legal: true },
					codeSplitting: false,
					entryFileNames: "index.js",
					assetFileNames: "index[extname]",
				},
			},
		},
		test: {
			environment: "jsdom",
			setupFiles: ["src/test-setup.ts"],
			unstubGlobals: true,
		},
	};
});
