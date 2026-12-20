import { afterEach, expect, test } from "vitest";
import { ensureViewport } from "./viewport";

afterEach(() => {
	document.head.innerHTML = "";
});

test("adds a device-width viewport when the host page has none", () => {
	ensureViewport();
	const metas = document.head.querySelectorAll('meta[name="viewport"]');
	expect(metas).toHaveLength(1);
	expect(metas[0]?.getAttribute("content")).toBe(
		"width=device-width, initial-scale=1"
	);
});

test("keeps a viewport the host page already set", () => {
	document.head.innerHTML = '<meta name="viewport" content="width=500">';
	ensureViewport();
	const metas = document.head.querySelectorAll('meta[name="viewport"]');
	expect(metas).toHaveLength(1);
	expect(metas[0]?.getAttribute("content")).toBe("width=500");
});
