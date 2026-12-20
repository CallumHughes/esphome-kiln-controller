import type {
	SavedSchedule,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Copy, Flame, SearchX, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
	Empty,
	EmptyContent,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { arrival, useArrival } from "@/lib/arrival";
import { kilnStateKey, usePageReading } from "@/lib/kiln-state";
import {
	LIBRARY_LIMITS,
	LIBRARY_REASONS,
	LibraryError,
	useSavedSchedule,
	useScheduleLibrary,
	useUpdateSchedule,
} from "@/lib/schedule-library";
import { fromSchedule } from "@/lib/step-draft";
import { StartFiringDialog } from "./firing-dialogs";
import type { ScheduleAction } from "./schedule-dialogs";
import {
	LoadError,
	ScheduleActionDialogs,
	touch,
	useActionHandler,
} from "./schedule-dialogs";
import { BackLink, ScheduleEditor } from "./schedule-editor";
import { useUnsavedChanges } from "./unsaved-changes";

function ScheduleNotFound() {
	return (
		<>
			<BackLink />
			<Empty className="border py-12">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<SearchX aria-hidden />
					</EmptyMedia>
					<EmptyTitle>
						<h1>Schedule not found</h1>
					</EmptyTitle>
				</EmptyHeader>
				<EmptyContent>
					It may have been deleted in another browser.
				</EmptyContent>
			</Empty>
		</>
	);
}

function ActionButton({
	action,
	children,
	disabled,
	onSelect,
}: {
	action: ScheduleAction;
	children: ReactNode;
	disabled?: boolean;
	onSelect: (action: ScheduleAction) => void;
}) {
	return (
		<Button
			className={touch}
			disabled={disabled}
			onClick={useActionHandler(action, onSelect)}
			variant={action === "delete" ? "destructive" : "outline"}
		>
			{children}
		</Button>
	);
}

function isStale(error: unknown) {
	return (
		error instanceof LibraryError && error.reason === LIBRARY_REASONS.stale
	);
}

function StaleAlert({
	loading,
	onLoad,
}: {
	loading: boolean;
	onLoad: () => void;
}) {
	return (
		<Alert variant="destructive">
			<CircleAlert aria-hidden />
			<AlertTitle>This schedule was changed in another browser.</AlertTitle>
			<AlertDescription>
				Your edits are still here but can't be saved over the newer version.
				Load the latest version to edit it, which discards your edits.
			</AlertDescription>
			<Button
				className={`${touch} col-start-2 mt-2 justify-self-start`}
				disabled={loading}
				onClick={onLoad}
				size="sm"
				type="button"
				variant="outline"
			>
				{loading ? "Loading latest…" : "Discard my edits and load latest"}
			</Button>
		</Alert>
	);
}

const START_HINT = "start-firing-hint";
const INTERRUPTED_HINT = "interrupted-firing-hint";

/**
 * Starts the saved revision, never the draft, so saving and starting stay
 * separate. Each press snapshots the revision the user is looking at.
 */
function StartFiring({
	dirty,
	interrupted,
	pending,
	schedule,
}: {
	dirty: boolean;
	interrupted: boolean;
	pending: boolean;
	schedule: SavedSchedule;
}) {
	const navigate = useNavigate();
	const [firing, setFiring] = useState<SavedSchedule | null>(null);
	const client = useQueryClient();
	const open = useCallback(() => {
		// Ensure the dialog's mount refetch can't join an earlier state request.
		void client.cancelQueries({ queryKey: kilnStateKey });
		setFiring(schedule);
	}, [client, schedule]);
	const close = useCallback(() => setFiring(null), []);
	const showStatus = useCallback(
		() => navigate("/status", { state: arrival("started") }),
		[navigate]
	);
	return (
		<>
			<Button
				aria-describedby={
					[dirty && START_HINT, interrupted && INTERRUPTED_HINT]
						.filter(Boolean)
						.join(" ") || undefined
				}
				className={`${touch} col-span-2`}
				disabled={dirty || interrupted || pending}
				onClick={open}
			>
				<Flame aria-hidden data-icon="inline-start" />
				Start firing
			</Button>
			{firing ? (
				<StartFiringDialog
					onClose={close}
					onStarted={showStatus}
					schedule={{ name: firing.name, schedule: firing.schedule }}
				/>
			) : null}
		</>
	);
}

function StartHint({
	dirty,
	interrupted,
}: {
	dirty: boolean;
	interrupted: boolean;
}) {
	return (
		<>
			{interrupted ? (
				<Alert id={INTERRUPTED_HINT}>
					<CircleAlert aria-hidden />
					<AlertTitle>An interrupted firing is awaiting review.</AlertTitle>
					<AlertDescription>
						<p>
							Resume or discard it before starting another firing.{" "}
							<Link className="underline underline-offset-3" to="/status">
								Review it on Status
							</Link>
						</p>
					</AlertDescription>
				</Alert>
			) : null}
			{dirty ? (
				<p className="text-muted-foreground -mt-4 text-sm" id={START_HINT}>
					Save or discard your changes to start this schedule.
				</p>
			) : null}
		</>
	);
}

export function ScheduleDetail() {
	const id = useParams().id ?? "";
	return <SchedulePage id={id} key={id} />;
}

/** A saved schedule, shown as the form that edits it. */
function SchedulePage({ id }: { id: string }) {
	// An interrupted firing must be resumed or discarded before another starts.
	const { interrupted, previewTemperature: startTemperature } =
		usePageReading();
	const navigate = useNavigate();
	const arrivedSaved = useArrival("saved");
	const { data, error, isError, isFetching, refetch } = useSavedSchedule(id);
	const full =
		(useScheduleLibrary().data?.length ?? 0) >= LIBRARY_LIMITS.schedules;
	const update = useUpdateSchedule();
	const { mutate, reset } = update;
	const [dirty, setDirty] = useState(false);
	const [saved, setSaved] = useState(arrivedSaved);
	const [loadingLatest, setLoadingLatest] = useState(false);
	const pending = update.isPending || loadingLatest;
	const { allowLeave, dialog } = useUnsavedChanges(dirty, update.isPending);
	const heading = useRef<HTMLHeadingElement>(null);
	// Counts saves, so focus moves to the heading after each one.
	const [savedCount, setSavedCount] = useState(Number(arrivedSaved));

	// The revision in the form. A refetch replaces it only while there are
	// no edits, so it never throws away what the user typed.
	const [base, setBase] = useState<SavedSchedule | undefined>(data);
	if (data && !dirty && !pending && (!base || data.revision > base.revision)) {
		setBase(data);
		setSaved(false);
	}

	useEffect(() => {
		if (savedCount > 0) {
			heading.current?.focus();
		}
	}, [savedCount]);
	useEffect(() => {
		if (dirty) {
			setSaved(false);
		}
	}, [dirty]);
	// Discarding or undoing the last edit ends the failed draft.
	useEffect(() => {
		if (!dirty && update.isError) {
			reset();
		}
	}, [dirty, reset, update.isError]);

	const [action, setAction] = useState<ScheduleAction | null>(null);
	const close = useCallback(() => setAction(null), []);
	const leave = useCallback(() => {
		allowLeave();
		navigate("/", { replace: true, state: arrival("deleted") });
	}, [allowLeave, navigate]);
	const openCopy = useCallback(
		(copy: string) =>
			navigate(`/schedules/${encodeURIComponent(copy)}`, {
				state: arrival("saved"),
			}),
		[navigate]
	);

	const save = useCallback(
		(input: { name: string; schedule: ScheduleStep[] }) => {
			if (!base) {
				return;
			}
			mutate(
				{ id: base.id, revision: base.revision, ...input },
				{
					onSuccess: (latest) => {
						// The new revision remounts the form, which then has no edits.
						setBase(latest);
						setSavedCount((count) => count + 1);
						setSaved(true);
					},
				}
			);
		},
		[base, mutate]
	);

	const loadLatest = useCallback(async () => {
		setLoadingLatest(true);
		try {
			const result = await refetch();
			if (result.isSuccess) {
				reset();
				setBase(result.data);
			}
		} finally {
			setLoadingLatest(false);
		}
	}, [refetch, reset]);

	const savedSteps = useCallback(
		() => fromSchedule(base?.schedule ?? []),
		[base]
	);

	if (!base && error instanceof LibraryError && error.status === 404) {
		return <ScheduleNotFound />;
	}
	return (
		<>
			<BackLink />
			{base ? (
				<h1
					className="text-3xl font-semibold tracking-tight wrap-anywhere outline-none"
					ref={heading}
					tabIndex={-1}
				>
					{base.name}
				</h1>
			) : (
				<Skeleton aria-hidden className="h-9 w-2/3" />
			)}
			{isError ? (
				<LoadError
					error={error}
					pending={isFetching}
					retry={refetch}
					stale={base ? "Showing the last version loaded." : undefined}
					title="Could not load this schedule."
				/>
			) : null}
			<p
				className="text-muted-foreground -mt-4 text-sm empty:hidden"
				role="status"
			>
				{saved ? "Saved to the kiln." : null}
			</p>
			{base ? (
				<>
					<div className="grid grid-cols-2 gap-2 sm:flex">
						<StartFiring
							dirty={dirty}
							interrupted={interrupted}
							pending={pending}
							schedule={base}
						/>
						<div className="col-span-2 grid grid-cols-2 gap-2 sm:ml-auto sm:flex">
							<ActionButton
								action="duplicate"
								disabled={full || dirty || pending}
								onSelect={setAction}
							>
								<Copy aria-hidden data-icon="inline-start" />
								Duplicate
							</ActionButton>
							<ActionButton
								action="delete"
								disabled={pending}
								onSelect={setAction}
							>
								<Trash2 aria-hidden data-icon="inline-start" />
								Delete
							</ActionButton>
						</div>
					</div>
					<StartHint dirty={dirty} interrupted={interrupted} />
					<ScheduleEditor
						alert={
							isStale(update.error) ? (
								<StaleAlert loading={loadingLatest} onLoad={loadLatest} />
							) : undefined
						}
						initialName={base.name}
						initialSteps={savedSteps}
						key={base.revision}
						loadingLatest={loadingLatest}
						mode="edit"
						mutation={update}
						onDirtyChange={setDirty}
						onSave={save}
						ownId={base.id}
						startTemperature={startTemperature}
						submitLabel="Save changes"
					/>
					{action ? (
						<ScheduleActionDialogs
							action={action}
							onClose={close}
							onDeleted={leave}
							onDuplicated={openCopy}
							schedule={{
								id: base.id,
								revision: base.revision,
								name: base.name,
								step_count: base.schedule.length,
							}}
						/>
					) : null}
				</>
			) : null}
			{base || isError ? null : (
				<Skeleton
					aria-label="Loading schedule"
					className="h-48 rounded-xl"
					role="status"
				/>
			)}
			{dialog}
		</>
	);
}
