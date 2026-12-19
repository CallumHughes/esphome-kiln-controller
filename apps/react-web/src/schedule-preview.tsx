import type { KeyboardEvent, PointerEvent } from "react";
import { useCallback, useLayoutEffect, useState } from "react";
import {
	CartesianGrid,
	Line,
	LineChart,
	ReferenceDot,
	ReferenceLine,
	XAxis,
	YAxis,
} from "recharts";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { ChartContainer } from "@/components/ui/chart";
import {
	formatDuration,
	nearestEndpoint,
	schedulePlot,
} from "@/lib/schedule-plot";
import type { DraftErrors, DraftStep } from "@/lib/step-draft";
import { toSchedule } from "@/lib/step-draft";

const config = {
	temperature: { label: "Temperature (°C)", color: "var(--primary)" },
};
// Recharts chooses fractional ticks. Keep them distinct even on very short ramps.
function timeTick(seconds: number) {
	if (seconds < 300) {
		return `${Number(seconds.toFixed(2))}s`;
	}
	return formatDuration(seconds);
}

const axisWidth = 38;
const margin = { top: 8, right: 10, left: 0, bottom: 0 };

function Profile({ points, durationSeconds }: ReturnType<typeof schedulePlot>) {
	const [index, setIndex] = useState(0);
	const inspect = useCallback(
		(event: PointerEvent<HTMLDivElement>) => {
			const { left, width } = event.currentTarget.getBoundingClientRect();
			const fraction =
				(event.clientX - left - axisWidth) / (width - axisWidth - margin.right);
			setIndex(nearestEndpoint(points, fraction * durationSeconds));
		},
		[points, durationSeconds]
	);
	const navigate = useCallback(
		(event: KeyboardEvent<HTMLDivElement>) => {
			const last = points.length - 1;
			const keys: Record<string, number> = {
				ArrowLeft: Math.max(0, index - 1),
				ArrowDown: Math.max(0, index - 1),
				ArrowUp: Math.min(last, index + 1),
				ArrowRight: Math.min(last, index + 1),
				Home: 0,
				End: last,
			};
			const next = keys[event.key];
			if (typeof next === "number") {
				event.preventDefault();
				setIndex(next);
			}
		},
		[index, points.length]
	);
	const point = points[index];
	if (!point) {
		return null;
	}
	const phase = point.step
		? `Step ${point.step} · ${point.phase}`
		: point.phase;
	const reading = `${phase} · ${formatDuration(point.seconds)} · ${point.temperature} °C`;
	return (
		<div className="grid min-w-0 gap-2">
			<div className="text-muted-foreground flex justify-between text-xs">
				<span>{config.temperature.label}</span>
				<span>Elapsed time</span>
			</div>
			<ChartContainer
				aria-label="Schedule endpoints"
				aria-valuemax={points.length - 1}
				aria-valuemin={0}
				aria-valuenow={index}
				aria-valuetext={reading}
				className="aspect-auto h-44 w-full min-w-0 cursor-crosshair touch-pan-y rounded-sm focus-visible:outline-2 sm:h-56"
				config={config}
				onKeyDown={navigate}
				onPointerDown={inspect}
				onPointerMove={inspect}
				role="slider"
				tabIndex={0}
			>
				<LineChart accessibilityLayer={false} data={points} margin={margin}>
					<CartesianGrid vertical={false} />
					<XAxis
						axisLine={false}
						dataKey="seconds"
						domain={[0, durationSeconds]}
						minTickGap={16}
						tickFormatter={timeTick}
						tickLine={false}
						type="number"
					/>
					<YAxis
						allowDecimals={false}
						axisLine={false}
						tickLine={false}
						width={axisWidth}
					/>
					<Line
						dataKey="temperature"
						dot={{ r: 3, fill: "var(--background)" }}
						isAnimationActive={false}
						stroke="var(--color-temperature)"
						strokeWidth={2}
						type="linear"
					/>
					<ReferenceLine
						stroke="var(--muted-foreground)"
						strokeDasharray="3 3"
						x={point.seconds}
					/>
					<ReferenceDot
						fill="var(--primary)"
						r={5}
						stroke="var(--background)"
						x={point.seconds}
						y={point.temperature}
					/>
				</LineChart>
			</ChartContainer>
			<p className="bg-muted rounded-md px-3 py-2 text-center text-sm tabular-nums">
				{reading}
			</p>
		</div>
	);
}

// Room temperature, used when the kiln gives no usable reading.
const ASSUMED_START_TEMPERATURE = 20;

export function SchedulePreview({
	steps,
	errors,
	startTemperature: reading,
}: {
	steps: readonly DraftStep[];
	errors: DraftErrors["steps"];
	startTemperature: number | null;
}) {
	const invalid = steps.findIndex(
		(step) => Object.keys(errors[step.key] ?? {}).length > 0
	);
	const valid = invalid < 0 ? steps : steps.slice(0, invalid);
	const schedule = toSchedule(valid);
	const startTemperature = reading ?? ASSUMED_START_TEMPERATURE;
	const plot = schedulePlot(schedule, startTemperature);
	const expanded = plot.durationSeconds > 0;
	// Completing or clearing the first step changes the height above the keypad.
	useLayoutEffect(() => {
		const input = document.activeElement;
		if (input instanceof HTMLInputElement && input.type === "number") {
			input.scrollIntoView?.({ block: expanded ? "center" : "nearest" });
		}
	}, [expanded]);
	const range = valid.length === 1 ? "Step 1" : `Steps 1–${valid.length}`;
	const label = invalid < 0 ? "Estimated duration" : `Subtotal · ${range}`;
	return (
		<Card className="min-w-0">
			<CardHeader>
				<CardTitle>
					<h2>Schedule preview</h2>
				</CardTitle>
				<CardDescription>
					{valid.length ? (
						<span className="flex flex-wrap justify-between gap-x-3">
							<span>
								{label} · {formatDuration(plot.durationSeconds)}
							</span>
							<span>
								{reading === null
									? `Assuming ${startTemperature} °C`
									: `Starting at ${startTemperature} °C`}
							</span>
						</span>
					) : (
						"Complete the first step to preview the schedule."
					)}
				</CardDescription>
			</CardHeader>
			{valid.length ? (
				<CardContent className="min-w-0">
					{expanded ? (
						<Profile
							key={JSON.stringify([startTemperature, schedule])}
							{...plot}
						/>
					) : (
						<p>Already at the target temperature with no hold.</p>
					)}
				</CardContent>
			) : null}
		</Card>
	);
}
