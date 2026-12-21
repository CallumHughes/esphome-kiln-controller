import { useCallback, useState } from "react";

/** Whether this browser shows the firing markers. Anything but "off" is on. */
export const MARKERS_KEY = "firing-markers";

// The choice since the page loaded, while the browser won't store it.
let unsaved: boolean | undefined;

function readChoice() {
	if (unsaved !== undefined) {
		return unsaved;
	}
	try {
		return localStorage.getItem(MARKERS_KEY) !== "off";
	} catch {
		return true;
	}
}

export function useMarkersShown() {
	const [shown, setShown] = useState(readChoice);
	const choose = useCallback((next: boolean) => {
		setShown(next);
		try {
			localStorage.setItem(MARKERS_KEY, next ? "on" : "off");
			unsaved = undefined;
		} catch {
			unsaved = next;
		}
	}, []);
	return [shown, choose] as const;
}
