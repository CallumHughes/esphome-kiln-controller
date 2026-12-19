import {
	Activity,
	ArrowRight,
	CalendarDays,
	Flame,
	ListOrdered,
} from "lucide-react";
import { Link, NavLink, Route, Routes } from "react-router";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Status } from "./status";

const links = [
	{ to: "/", label: "Schedules", icon: ListOrdered },
	{ to: "/status", label: "Status", icon: Activity },
];

function Navigation() {
	return (
		<nav
			aria-label="Main"
			className="bg-navigation fixed inset-x-0 bottom-0 z-10 flex gap-1 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:static sm:p-0"
		>
			{links.map(({ to, label, icon: Icon }) => (
				<NavLink
					className={buttonVariants({ variant: "navigation" })}
					end
					key={to}
					to={to}
				>
					<Icon aria-hidden size={19} />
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
			<Card>
				<CardContent className="flex flex-col items-center gap-4 py-12 text-center sm:py-20">
					<div className="bg-accent text-accent-foreground rounded-2xl p-4">
						<CalendarDays aria-hidden size={30} />
					</div>
					<div>
						<h2 className="text-xl font-semibold tracking-tight">
							Schedule library coming soon
						</h2>
						<p className="text-muted-foreground mt-2 max-w-sm text-sm">
							Use the existing controller to manage firing schedules. You can
							monitor your kiln here.
						</p>
					</div>
					<Link className={buttonVariants({ className: "mt-2" })} to="/status">
						View kiln status <ArrowRight aria-hidden size={16} />
					</Link>
				</CardContent>
			</Card>
		</>
	);
}

export function App() {
	return (
		<>
			<header className="bg-navigation text-navigation-foreground">
				<div className="mx-auto flex max-w-5xl items-center justify-between px-5 py-4 sm:px-8">
					<div className="flex items-center gap-3 text-lg font-semibold tracking-tight">
						<span className="bg-accent text-accent-foreground rounded-xl p-2">
							<Flame aria-hidden size={22} />
						</span>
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
