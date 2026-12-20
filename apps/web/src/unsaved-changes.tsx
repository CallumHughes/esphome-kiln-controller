import { useIsMutating, useQueryClient } from "@tanstack/react-query";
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
import { firingMutationKey } from "@/lib/firing";
import { touch } from "./schedule-dialogs";

const firing = { mutationKey: firingMutationKey };

// React Router supports one blocker per page. Share it between the editor
// and firing controls so Back can't discard a pending request's outcome.
export function usePageBlocker(dirty = false, saving = false) {
	const client = useQueryClient();
	const firingPending = useIsMutating(firing) > 0;
	const guard = dirty || saving;
	const leaving = useRef(false);
	const shouldBlock = useCallback<BlockerFunction>(
		({ currentLocation, nextLocation }) =>
			// Read synchronously: success can navigate before React re-renders.
			client.isMutating(firing) > 0 ||
			(guard &&
				!leaving.current &&
				currentLocation.pathname !== nextLocation.pathname),
		[client, guard]
	);
	const blocker = useBlocker(shouldBlock);
	const allowLeave = useCallback(() => {
		leaving.current = true;
	}, []);

	useEffect(() => {
		if (!(guard || firingPending)) {
			return;
		}
		const warn = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};
		window.addEventListener("beforeunload", warn);
		return () => window.removeEventListener("beforeunload", warn);
	}, [guard, firingPending]);

	const { reset } = blocker;
	// A POST already sent to the kiln can't be discarded. Stay on the form
	// and drop the attempted navigation, even if the write later fails.
	const canDiscard = dirty && !saving && !firingPending;
	useEffect(() => {
		if (!canDiscard) {
			reset?.();
		}
	}, [canDiscard, reset]);
	return { allowLeave, blocker, canDiscard };
}

/** Ask before discarding edits. Call allowLeave before navigating after a save. */
export function useUnsavedChanges(dirty: boolean, saving: boolean) {
	const { allowLeave, blocker, canDiscard } = usePageBlocker(dirty, saving);
	const { proceed, reset } = blocker;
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
