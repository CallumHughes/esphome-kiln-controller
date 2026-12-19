import { useCallback, useEffect, useRef } from "react";
import type { BlockerFunction } from "react-router";
import { useBlocker } from "react-router";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { touch } from "./schedule-dialogs";

/**
 * Asks before leaving with unsaved edits: in-app navigation (links, the back
 * button) through the router, and closing or reloading the tab through the
 * browser's own prompt. Returns the confirmation dialog to render, and
 * `allowLeave` to call before navigating away after a successful save.
 */
export function useUnsavedChanges(dirty: boolean, saving: boolean) {
	const guard = dirty || saving;
	const leaving = useRef(false);
	const shouldBlock = useCallback<BlockerFunction>(
		({ currentLocation, nextLocation }) =>
			guard &&
			!leaving.current &&
			currentLocation.pathname !== nextLocation.pathname,
		[guard]
	);
	const blocker = useBlocker(shouldBlock);
	const allowLeave = useCallback(() => {
		leaving.current = true;
	}, []);

	useEffect(() => {
		if (!guard) {
			return;
		}
		const warn = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [guard]);

	const { proceed, reset } = blocker;
	// A POST already sent to the kiln can't be discarded. Stay on the form
	// and drop the attempted navigation, even if the write later fails.
	const canDiscard = dirty && !saving;
	useEffect(() => {
		if (!canDiscard) {
			reset?.();
		}
	}, [canDiscard, reset]);
	const onOpenChange = useCallback(
		(open: boolean) => {
			if (!open) {
				reset?.();
			}
		},
		[reset]
	);
	const discard = useCallback(() => proceed?.(), [proceed]);
	const dialog = (
		<AlertDialog
			onOpenChange={onOpenChange}
			open={canDiscard && blocker.state === "blocked"}
		>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
					<AlertDialogDescription>
						Your edits to this schedule haven't been saved to the kiln.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel className={touch}>Keep editing</AlertDialogCancel>
					<Button className={touch} onClick={discard} variant="destructive">
						Discard changes
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
	return { allowLeave, dialog };
}
