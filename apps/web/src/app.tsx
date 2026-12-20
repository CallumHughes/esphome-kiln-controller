import { Activity, Flame, ListOrdered } from "lucide-react";
import type { RouteObject } from "react-router";
import { Link, Outlet, useLocation } from "react-router";
import { buttonVariants } from "@/components/ui/button";
import { useKilnState } from "@/lib/kiln-state";
import { ScheduleDetail } from "./schedule-detail";
import { touch } from "./schedule-dialogs";
import { NewSchedule } from "./schedule-editor";
import { Schedules } from "./schedules";
import { Status } from "./status";
import { usePageBlocker } from "./unsaved-changes";

const links = [
	{ to: "/", label: "Schedules", icon: ListOrdered },
	{ to: "/status", label: "Status", icon: Activity },
];

function navigationClass(isActive: boolean) {
	return buttonVariants({
		variant: isActive ? "default" : "ghost",
		size: "lg",
		className: "h-11 flex-1 sm:h-9",
	});
}

function Navigation() {
	const { pathname } = useLocation();
	return (
		<nav
			aria-label="Main"
			className="bg-background fixed inset-x-0 bottom-0 z-10 flex gap-1 border-t p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:static sm:border-0 sm:p-0"
		>
			{links.map(({ to, label, icon: Icon }) => {
				const isActive = pathname === to;
				return (
					<Link
						aria-current={isActive ? "page" : undefined}
						className={navigationClass(isActive)}
						key={to}
						to={to}
					>
						<Icon aria-hidden data-icon="inline-start" />
						{label}
					</Link>
				);
			})}
		</nav>
	);
}

export function App() {
	// Keep Status mounted for a pending Stop. Schedule pages install their
	// own blocker, shared with the editor's unsaved changes prompt.
	usePageBlocker();
	// Poll on every page with the navigation, not only on Status, so a return
	// to Status finds a live reading. It reads no result, so it never
	// re-renders the shell. Like any poll, it pauses while the tab is hidden.
	useKilnState();
	return (
		<>
			<header className="border-b">
				<div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4 sm:px-8">
					<div className="flex items-center gap-3 text-lg font-semibold tracking-tight">
						<Flame aria-hidden />
						Kiln Controller
					</div>
					<Navigation />
				</div>
			</header>
			<main className="mx-auto grid max-w-5xl gap-6 px-5 pt-8 pb-32 sm:px-8 sm:py-12">
				<Outlet />
			</main>
		</>
	);
}

/**
 * A schedule's own pages fill the screen: no header or navigation, just the
 * page's back link and, while editing, its Save bar at the bottom.
 */
function SchedulePage() {
	return (
		<main className="mx-auto flex min-h-dvh max-w-5xl flex-col gap-6 px-5 pt-[max(1rem,env(safe-area-inset-top))] sm:grid sm:min-h-0 sm:px-8 sm:py-12">
			<Outlet />
		</main>
	);
}

function NotFound() {
	return (
		<>
			<h1 className="text-3xl font-semibold">Page not found</h1>
			<Link
				className={buttonVariants({
					variant: "link",
					className: `${touch} justify-self-start`,
				})}
				to="/"
			>
				Back to schedules
			</Link>
		</>
	);
}

// A data router, so the editor can use useBlocker for unsaved edits.
export const routes: RouteObject[] = [
	{
		element: <App />,
		children: [
			{ path: "/", element: <Schedules /> },
			{ path: "/status", element: <Status /> },
			{ path: "*", element: <NotFound /> },
		],
	},
	{
		element: <SchedulePage />,
		children: [
			// Not /schedules/new: a saved schedule's id could be "new".
			{ path: "/new", element: <NewSchedule /> },
			{ path: "/schedules/:id", element: <ScheduleDetail /> },
		],
	},
];
