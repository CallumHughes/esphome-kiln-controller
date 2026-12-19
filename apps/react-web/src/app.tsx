import { Activity, Flame, ListOrdered } from "lucide-react";
import { Link, Route, Routes, useLocation } from "react-router";
import { buttonVariants } from "@/components/ui/button";
import { ScheduleDetail } from "./schedule-detail";
import { Schedules } from "./schedules";
import { Status } from "./status";

// Schedules stays active on a schedule's own page.
const links = [
	{
		to: "/",
		label: "Schedules",
		icon: ListOrdered,
		active: ["/", "/schedules/"],
	},
	{ to: "/status", label: "Status", icon: Activity, active: ["/status"] },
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
			{links.map(({ to, label, icon: Icon, active }) => {
				const isActive = active.some((path) =>
					path.endsWith("/") && path !== "/"
						? pathname.startsWith(path)
						: pathname === path
				);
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
				<Routes>
					<Route element={<Schedules />} path="/" />
					<Route element={<ScheduleDetail />} path="/schedules/:id" />
					<Route element={<Status />} path="/status" />
					<Route
						element={
							<>
								<h1 className="text-3xl font-semibold">Page not found</h1>
								<Link
									className={buttonVariants({
										variant: "link",
										className: "justify-self-start",
									})}
									to="/"
								>
									Back to schedules
								</Link>
							</>
						}
						path="*"
					/>
				</Routes>
			</main>
		</>
	);
}
