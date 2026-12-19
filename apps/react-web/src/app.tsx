import {
	Activity,
	ArrowRight,
	CalendarDays,
	Flame,
	ListOrdered,
} from "lucide-react";
import type { NavLinkRenderProps } from "react-router";
import { Link, NavLink, Route, Routes } from "react-router";
import { buttonVariants } from "@/components/ui/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import { Status } from "./status";

const links = [
	{ to: "/", label: "Schedules", icon: ListOrdered },
	{ to: "/status", label: "Status", icon: Activity },
];

function navigationClass({ isActive }: NavLinkRenderProps) {
	return buttonVariants({
		variant: isActive ? "default" : "ghost",
		size: "lg",
		className: "flex-1",
	});
}

function Navigation() {
	return (
		<nav
			aria-label="Main"
			className="bg-background fixed inset-x-0 bottom-0 z-10 flex gap-1 border-t p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:static sm:border-0 sm:p-0"
		>
			{links.map(({ to, label, icon: Icon }) => (
				<NavLink className={navigationClass} end key={to} to={to}>
					<Icon aria-hidden data-icon="inline-start" />
					{label}
				</NavLink>
			))}
		</nav>
	);
}

function Schedules() {
	return (
		<>
			<h1 className="text-3xl font-semibold tracking-tight">Schedules</h1>
			<Empty className="border py-12 sm:py-20">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<CalendarDays aria-hidden />
					</EmptyMedia>
					<EmptyTitle>
						<h2>Schedule library coming soon</h2>
					</EmptyTitle>
					<EmptyDescription>
						Use the existing controller to manage firing schedules. You can
						monitor your kiln here.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Link className={buttonVariants()} to="/status">
						View kiln status <ArrowRight aria-hidden data-icon="inline-end" />
					</Link>
				</EmptyContent>
			</Empty>
		</>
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
