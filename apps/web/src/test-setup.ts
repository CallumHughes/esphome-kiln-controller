// jsdom has no layout, so it leaves out ResizeObserver. A no-op is enough:
// measured sizes are always zero there anyway.
const ignore = () => undefined;

globalThis.ResizeObserver ??= class {
	disconnect = ignore;
	observe = ignore;
	unobserve = ignore;
};
