import { svelte } from "@sveltejs/vite-plugin-svelte";
import { svelteTesting } from "@testing-library/svelte/vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [svelte(), svelteTesting()],
	envDir: false,
	test: {
		environment: "jsdom",
		// Start the hash router on Status before App imports it.
		environmentOptions: { jsdom: { url: "http://localhost/#/status" } },
		env: { VITE_KILN_URL: "/" },
		unstubGlobals: true,
	},
});
