import type { KilnState } from "@esphome-kiln-controller/contract";
import { Crosshair, Layers, Thermometer } from "lucide-react";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { useKilnState } from "@/lib/kiln-state";
import { cn } from "@/lib/utils";

function Temperature({
	value,
	target = false,
}: {
	value?: number | null;
	target?: boolean;
}) {
	const Icon = target ? Crosshair : Thermometer;
	return (
		<Card>
			<CardHeader>
				<h2 className="text-muted-foreground flex items-center gap-2 font-medium">
					<Icon aria-hidden size={20} />
					{target ? "Target temperature" : "Current temperature"}
				</h2>
			</CardHeader>
			<CardContent className="flex min-h-16 items-center gap-2 font-semibold tabular-nums">
				{typeof value === "number" ? (
					<>
						<span className="text-5xl tracking-tight sm:text-6xl">
							{value.toFixed(1)}
						</span>
						<span className="text-2xl">°C</span>
					</>
				) : (
					<span className="text-xl">
						{value === null ? "Sensor not ready" : "—"}
					</span>
				)}
			</CardContent>
		</Card>
	);
}

function Firing({ state }: { state?: KilnState }) {
	const count = state?.schedule.steps.length ?? 0;
	const finished = state?.running && state.step === count;
	return (
		<Card>
			<CardHeader>
				<h2 className="text-muted-foreground flex items-center gap-2 font-medium">
					<Layers aria-hidden size={20} />
					Firing schedule
				</h2>
			</CardHeader>
			<CardContent className="grid gap-4">
				{state?.running ? (
					<>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<h3 className="text-2xl font-semibold wrap-anywhere">
								{state.schedule.name || "Unnamed schedule"}
							</h3>
							<span className="bg-accent text-accent-foreground rounded-lg px-3 py-1 text-sm font-medium">
								{finished ? "Finished" : `Step ${state.step + 1} of ${count}`}
							</span>
						</div>
						<ol aria-label="Schedule steps" className="divide-y border-t">
							{state.schedule.steps.map(([ramp, target, hold], index) => (
								<li
									aria-current={index === state.step ? "step" : undefined}
									className="aria-[current=step]:text-active-step grid grid-cols-2 gap-2 py-4 text-sm tabular-nums aria-[current=step]:font-semibold sm:grid-cols-4"
									// biome-ignore lint/suspicious/noArrayIndexKey: The step number identifies a fixed position in a read-only firing.
									key={index}
								>
									<span>Step {index + 1}</span>
									<span>{ramp} °C/h</span>
									<span>Target {target} °C</span>
									<span>Hold {hold} min</span>
								</li>
							))}
						</ol>
					</>
				) : (
					<p className="text-xl font-semibold">
						{state ? "No schedule running" : "—"}
					</p>
				)}
			</CardContent>
		</Card>
	);
}

export function Status() {
	const { data, isError, isFetchedAfterMount } = useKilnState();
	const state = data?.state;
	// Cached readings and errors from an earlier visit say nothing about the
	// kiln now, so only a request made since this page mounted sets the status.
	const confirmed = isFetchedAfterMount;
	const disconnected = confirmed && isError;
	let connection = "Connected";
	if (!confirmed) {
		connection = state ? "Reconnecting…" : "Connecting…";
	} else if (isError) {
		connection = "Disconnected";
	}
	return (
		<>
			<div className="flex items-center justify-between gap-2">
				<h1 className="text-3xl font-semibold tracking-tight">Status</h1>
				<span
					className={cn(
						"flex items-center gap-2 text-sm font-medium",
						confirmed ? "text-success" : "text-muted-foreground",
						disconnected && "text-destructive"
					)}
					role="status"
				>
					<span className="size-2 rounded-full bg-current" />
					{connection}
				</span>
			</div>
			{!confirmed && state ? (
				<p className="bg-muted text-muted-foreground rounded-lg p-4">
					Showing the last known readings until the kiln responds.
				</p>
			) : null}
			{disconnected ? (
				<p
					className="bg-destructive-surface text-destructive rounded-lg p-4"
					role="alert"
				>
					Could not reach the kiln.{" "}
					{state ? "Showing the last known readings. " : null}Retrying
					automatically.
				</p>
			) : null}
			<div className="grid gap-4 sm:grid-cols-2 sm:gap-6">
				<Temperature value={state?.temperature} />
				<Temperature
					target
					value={state?.running ? state.target_temperature : undefined}
				/>
			</div>
			<Firing state={state} />
		</>
	);
}
