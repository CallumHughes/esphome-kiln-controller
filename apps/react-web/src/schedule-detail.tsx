import type { SavedSchedule } from "@esphome-kiln-controller/contract";
import { ArrowLeft, Copy, Pencil, SearchX, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Empty,
	EmptyContent,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import {
	LIBRARY_LIMITS,
	LibraryError,
	useSavedSchedule,
	useScheduleLibrary,
} from "@/lib/schedule-library";
import type { ScheduleAction } from "./schedule-dialogs";
import {
	LoadError,
	ScheduleActionDialogs,
	touch,
	useActionHandler,
} from "./schedule-dialogs";
import { stepCount } from "./schedules";

function BackLink() {
	return (
		<Link
			className={buttonVariants({
				variant: "ghost",
				className: `${touch} -ml-2.5 justify-self-start`,
			})}
			to="/"
		>
			<ArrowLeft aria-hidden data-icon="inline-start" />
			All schedules
		</Link>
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

function Steps({ schedule }: { schedule: SavedSchedule["schedule"] }) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<h2>{stepCount(schedule.length)}</h2>
				</CardTitle>
			</CardHeader>
			<CardContent>
				<ol aria-label="Schedule steps" className="divide-y border-t">
					{schedule.map(([ramp, target, hold], index) => (
						<li
							className="grid grid-cols-2 gap-2 py-3 tabular-nums sm:grid-cols-4"
							// biome-ignore lint/suspicious/noArrayIndexKey: Steps are read-only here and identified by position.
							key={index}
						>
							<span className="font-medium">Step {index + 1}</span>
							<span>{ramp} °C/h</span>
							<span>Target {target} °C</span>
							<span>Hold {hold} min</span>
						</li>
					))}
				</ol>
			</CardContent>
		</Card>
	);
}

export function ScheduleDetail() {
	const id = useParams().id ?? "";
	return <SchedulePage id={id} key={id} />;
}

function SchedulePage({ id }: { id: string }) {
	const navigate = useNavigate();
	const { data, error, isError, isFetching, refetch } = useSavedSchedule(id);
	const full =
		(useScheduleLibrary().data?.length ?? 0) >= LIBRARY_LIMITS.schedules;
	const [action, setAction] = useState<ScheduleAction | null>(null);
	const close = useCallback(() => setAction(null), []);
	const leave = useCallback(() => navigate("/", { replace: true }), [navigate]);
	const openCopy = useCallback(
		(copy: string) => navigate(`/schedules/${encodeURIComponent(copy)}`),
		[navigate]
	);

	if (!data && error instanceof LibraryError && error.status === 404) {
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
	return (
		<>
			<BackLink />
			{data ? (
				<h1 className="text-3xl font-semibold tracking-tight wrap-anywhere">
					{data.name}
				</h1>
			) : (
				<Skeleton aria-hidden className="h-9 w-2/3" />
			)}
			{isError ? (
				<LoadError
					error={error}
					pending={isFetching}
					retry={refetch}
					stale={data ? "Showing the last version loaded." : undefined}
					title="Could not load this schedule."
				/>
			) : null}
			{data ? (
				<>
					<div className="grid grid-cols-3 gap-2 sm:flex">
						<ActionButton action="rename" onSelect={setAction}>
							<Pencil aria-hidden data-icon="inline-start" />
							Rename
						</ActionButton>
						<ActionButton
							action="duplicate"
							disabled={full}
							onSelect={setAction}
						>
							<Copy aria-hidden data-icon="inline-start" />
							Duplicate
						</ActionButton>
						<ActionButton action="delete" onSelect={setAction}>
							<Trash2 aria-hidden data-icon="inline-start" />
							Delete
						</ActionButton>
					</div>
					<Steps schedule={data.schedule} />
					{action ? (
						<ScheduleActionDialogs
							action={action}
							onClose={close}
							onDeleted={leave}
							onDuplicated={openCopy}
							schedule={{
								id: data.id,
								revision: data.revision,
								name: data.name,
								step_count: data.schedule.length,
							}}
						/>
					) : null}
				</>
			) : null}
			{data || isError ? null : (
				<Skeleton
					aria-label="Loading schedule"
					className="h-48 rounded-xl"
					role="status"
				/>
			)}
		</>
	);
}
