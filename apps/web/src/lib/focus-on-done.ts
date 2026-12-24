import type { RefObject } from "react";
import { useCallback, useRef } from "react";

/**
 * Moves focus to `target` when a confirmed action closes the dialog, since the
 * action removes the button focus would return to. The dialog's own close does
 * it: focusing earlier, while the modal is still open, loses to its focus
 * handling. Other closes return focus as usual.
 */
export function useFocusOnDone(target?: RefObject<HTMLElement | null>) {
	const done = useRef<boolean>(false);
	const finalFocus = useCallback(
		() => (done.current && target ? target.current : true),
		[target]
	);
	const markDone = useCallback(() => {
		done.current = true;
	}, []);
	return { finalFocus, markDone };
}
