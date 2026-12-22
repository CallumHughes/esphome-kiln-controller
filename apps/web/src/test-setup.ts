import { configure } from "@testing-library/react";

// How long findBy and waitFor wait. The default 1 s is too short on a busy CI
// runner, where one render or role query can take hundreds of milliseconds. Less
// than the 5 s state poll, so a poll can't cover for a missing refetch.
configure({ asyncUtilTimeout: 4000 });

// jsdom has no layout, so it leaves out ResizeObserver. A no-op is enough:
// measured sizes are always zero there anyway.
const ignore = () => undefined;

globalThis.ResizeObserver ??= class {
	disconnect = ignore;
	observe = ignore;
	unobserve = ignore;
};
