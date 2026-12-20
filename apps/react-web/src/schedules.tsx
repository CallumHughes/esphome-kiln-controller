import {
	CalendarDays,
	ChevronRight,
	Copy,
	EllipsisVertical,
	Pencil,
	Plus,
	Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useArrival } from "@/lib/arrival";
import type { ScheduleSummary } from "@/lib/schedule-library";
import { LIBRARY_LIMITS, useScheduleLibrary } from "@/lib/schedule-library";
import type { ScheduleAction } from "./schedule-dialogs";
import {
	LoadError,
	ScheduleActionDialogs,
	touch,
	useActionHandler,
} from "./schedule-dialogs";

export function stepCount(count: number) {
	return count === 1 ? "1 step" : `${count} steps`;
}

function ActionItem({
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
		<DropdownMenuItem
			className="min-h-11 sm:min-h-8"
			disabled={disabled}
			onClick={useActionHandler(action, onSelect)}
			variant={action === "delete" ? "destructive" : "default"}
		>
			{children}
		</DropdownMenuItem>
	);
}

function ScheduleItem({
	full,
	onDeleted,
	schedule,
}: {
	full: boolean;
	onDeleted: () => void;
	schedule: ScheduleSummary;
}) {
	const [action, setAction] = useState<ScheduleAction | null>(null);
	const close = useCallback(() => setAction(null), []);
	return (
		<li className="bg-card has-[a:focus-visible]:ring-ring/50 flex items-center rounded-xl border has-[a:focus-visible]:ring-3">
			<Link
				className="hover:bg-muted/50 flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-l-xl px-4 py-3 outline-none"
				to={`/schedules/${encodeURIComponent(schedule.id)}`}
			>
				<span className="grid min-w-0 flex-1 gap-0.5">
					<span className="font-medium wrap-anywhere">{schedule.name}</span>
					<span className="text-muted-foreground text-sm">
						{stepCount(schedule.step_count)}
					</span>
				</span>
				<ChevronRight aria-hidden className="text-muted-foreground shrink-0" />
			</Link>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							aria-label={`More actions for ${schedule.name}`}
							className="mr-2 size-11 sm:size-9"
							size="icon"
							variant="ghost"
						/>
					}
				>
					<EllipsisVertical aria-hidden />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="min-w-40">
					<ActionItem action="rename" onSelect={setAction}>
						<Pencil aria-hidden />
						Rename
					</ActionItem>
					<ActionItem action="duplicate" disabled={full} onSelect={setAction}>
						<Copy aria-hidden />
						Duplicate
					</ActionItem>
					<ActionItem action="delete" onSelect={setAction}>
						<Trash2 aria-hidden />
						Delete
					</ActionItem>
				</DropdownMenuContent>
			</DropdownMenu>
			{action ? (
				<ScheduleActionDialogs
					action={action}
					onClose={close}
					onDeleted={onDeleted}
					schedule={schedule}
				/>
			) : null}
		</li>
	);
}

function Loading() {
	return (
		<div
			aria-busy="true"
			aria-label="Loading schedules"
			className="grid gap-3"
			role="status"
		>
			{[0, 1, 2].map((index) => (
				<Skeleton className="h-16 rounded-xl" key={index} />
			))}
		</div>
	);
}

export function Schedules() {
	const { data, error, isError, isFetching, isPending, refetch } =
		useScheduleLibrary();
	const full = (data?.length ?? 0) >= LIBRARY_LIMITS.schedules;
	// A deleted schedule's row or page had focus, so focus the heading.
	const heading = useRef<HTMLHeadingElement>(null);
	const focusHeading = useCallback(() => heading.current?.focus(), []);
	const deleted = useArrival("deleted");
	useEffect(() => {
		if (deleted) {
			focusHeading();
		}
	}, [deleted, focusHeading]);
	// The empty state has its own Create button.
	const empty = data?.length === 0;
	// A link can't be disabled, so show a disabled button instead while the
	// list loads or the library is full.
	const createButton =
		isPending || full ? (
			<Button className={touch} disabled>
				<Plus aria-hidden data-icon="inline-start" />
				Create schedule
			</Button>
		) : (
			<Link className={buttonVariants({ className: touch })} to="/new">
				<Plus aria-hidden data-icon="inline-start" />
				Create schedule
			</Link>
		);
	const headerButton = empty ? null : createButton;
	let content: ReactNode = isError ? null : <Loading />;
	if (data?.length === 0) {
		content = (
			<Empty className="border py-12 sm:py-20">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<CalendarDays aria-hidden />
					</EmptyMedia>
					<EmptyTitle>
						<h2>No saved schedules</h2>
					</EmptyTitle>
					<EmptyDescription>
						Schedules are saved on the kiln, so every browser and device sees
						the same ones.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>{createButton}</EmptyContent>
			</Empty>
		);
	} else if (data) {
		content = (
			<ul aria-label="Saved schedules" className="grid gap-3">
				{data.map((schedule) => (
					<ScheduleItem
						full={full}
						key={schedule.id}
						onDeleted={focusHeading}
						schedule={schedule}
					/>
				))}
			</ul>
		);
	}
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<h1
					className="text-3xl font-semibold tracking-tight outline-none"
					ref={heading}
					tabIndex={-1}
				>
					Schedules
				</h1>
				{headerButton}
			</div>
			{isError ? (
				<LoadError
					error={error}
					pending={isFetching}
					retry={refetch}
					stale={data ? "Showing the last list loaded." : undefined}
					title="Could not load saved schedules."
				/>
			) : null}
			{full ? (
				<Alert role="note">
					<AlertTitle>
						The library is full ({LIBRARY_LIMITS.schedules} of{" "}
						{LIBRARY_LIMITS.schedules}).
					</AlertTitle>
					<AlertDescription>
						Delete a schedule to create or duplicate another.
					</AlertDescription>
				</Alert>
			) : null}
			{content}
		</>
	);
}
