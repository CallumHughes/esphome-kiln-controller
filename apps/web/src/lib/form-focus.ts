import type { KeyboardEvent, WheelEvent } from "react";

/** Focuses the element with `id`, which may come from useId. */
export function focusById(id: string) {
	document.querySelector<HTMLElement>(`#${CSS.escape(id)}`)?.focus();
}

/**
 * Enter moves to the next input marked `data-advance`, as a phone keyboard's
 * Next key promises. On the last one, Enter submits the form as usual.
 */
export function advanceOnEnter(event: KeyboardEvent<HTMLInputElement>) {
	const { altKey, ctrlKey, currentTarget, key, metaKey, shiftKey } = event;
	const { form } = currentTarget;
	if (
		key !== "Enter" ||
		event.nativeEvent.isComposing ||
		shiftKey ||
		altKey ||
		ctrlKey ||
		metaKey ||
		!form
	) {
		return;
	}
	const inputs = [
		...form.querySelectorAll<HTMLInputElement>("input[data-advance]"),
	];
	const next = inputs[inputs.indexOf(currentTarget) + 1];
	if (next) {
		event.preventDefault();
		next.focus();
	}
}

/**
 * Scrolling over a focused number input changes its value in some browsers.
 * Blur it instead, so the page scrolls and the value stays as typed. React's
 * wheel listeners are passive, so preventDefault can't be used here.
 */
export function stopWheelStepping(event: WheelEvent<HTMLInputElement>) {
	const input = event.currentTarget;
	if (document.activeElement === input) {
		input.blur();
	}
}
