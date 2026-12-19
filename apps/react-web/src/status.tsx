import type { KilnState } from "@esphome-kiln-controller/contract";
import { Crosshair, Info, Layers, Thermometer, WifiOff } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useKilnState } from "@/lib/kiln-state";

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
				<CardTitle>
					<h2 className="flex items-center gap-2">
						<Icon aria-hidden size={20} />
						{target ? "Target temperature" : "Current temperature"}
					</h2>
				</CardTitle>
			</CardHeader>
			<CardContent>
				<div className="flex min-h-16 items-center gap-2 font-semibold tabular-nums">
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
				</div>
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
				<CardTitle>
					<h2 className="flex items-center gap-2">
						<Layers aria-hidden size={20} />
						Firing schedule
					</h2>
				</CardTitle>
			</CardHeader>
			<CardContent className="grid gap-4">
				{state?.running ? (
					<>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<h3 className="text-2xl font-semibold wrap-anywhere">
								{state.schedule.name || "Unnamed schedule"}
							</h3>
							<Badge variant="secondary">
								{finished ? "Finished" : `Step ${state.step + 1} of ${count}`}
							</Badge>
						</div>
						<ol aria-label="Schedule steps" className="divide-y border-t">
							{state.schedule.steps.map(([ramp, target, hold], index) => (
								<li
									aria-current={index === state.step ? "step" : undefined}
									className="aria-[current=step]:bg-muted grid grid-cols-2 gap-2 p-3 tabular-nums aria-[current=step]:font-semibold sm:grid-cols-4"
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
				<Badge
					role="status"
					variant={disconnected ? "destructive" : "secondary"}
				>
					{connection}
				</Badge>
			</div>
			{!confirmed && state ? (
				<Alert role="note">
					<Info aria-hidden />
					<AlertTitle>
						Showing the last known readings until the kiln responds.
					</AlertTitle>
				</Alert>
			) : null}
			{disconnected ? (
				<Alert variant="destructive">
					<WifiOff aria-hidden />
					<AlertTitle>Could not reach the kiln.</AlertTitle>
					<AlertDescription>
						{state ? "Showing the last known readings. " : null}Retrying
						automatically.
					</AlertDescription>
				</Alert>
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
