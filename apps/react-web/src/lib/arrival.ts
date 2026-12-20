import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";

/**
 * Router state for a page opened by an action on the page before: a
 * schedule just created or duplicated, the list after deleting one, or
 * Status after starting a firing. The control that was used is gone, so
 * the page takes focus.
 */
export type Arrival = "deleted" | "saved" | "started";

export const arrival = (kind: Arrival) => ({ arrival: kind });

function arrivalOf(state: unknown) {
	return typeof state === "object" && state !== null && "arrival" in state
		? state.arrival
		: undefined;
}

/**
 * Whether this page opened with `arrival(kind)`. The state is then cleared,
 * so going back to the page later doesn't repeat it.
 */
export function useArrival(kind: Arrival) {
	const state: unknown = useLocation().state;
	const navigate = useNavigate();
	const [arrived] = useState(() => arrivalOf(state) === kind);
	useEffect(() => {
		if (arrived) {
			navigate(".", { replace: true, state: null });
		}
	}, [arrived, navigate]);
	return arrived;
}
