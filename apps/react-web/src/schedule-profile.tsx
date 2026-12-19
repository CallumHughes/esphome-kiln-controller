import type { KeyboardEvent, PointerEvent } from "react";
import { useCallback, useMemo, useState } from "react";
import {
	CartesianGrid,
	Line,
	LineChart,
	ReferenceDot,
	ReferenceLine,
	XAxis,
	YAxis,
} from "recharts";
import { ChartContainer } from "@/components/ui/chart";
import type { schedulePlot } from "@/lib/schedule-plot";
import {
	formatDuration,
	localTimeTicks,
	nearestEndpoint,
} from "@/lib/schedule-plot";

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

function localTimeFormatter(startedAt: number, duration: number) {
	const start = new Date(startedAt * 1000);
	const finish = new Date((startedAt + duration) * 1000);
	const overnight = start.toDateString() !== finish.toDateString();
	const clock = new Intl.DateTimeFormat(undefined, {
		day: overnight ? "numeric" : undefined,
		month: overnight ? "short" : undefined,
		hour: "2-digit",
		minute: "2-digit",
		second: duration < 300 ? "2-digit" : undefined,
		fractionalSecondDigits: duration < 5 ? 2 : undefined,
	});
	return (seconds: number) => clock.format((startedAt + seconds) * 1000);
}

const axisWidth = 38;
const margin = { top: 12, right: 12, left: 0, bottom: 0 };

export function ScheduleProfile({
	points,
	durationSeconds,
	startedAt,
}: ReturnType<typeof schedulePlot> & {
	startedAt?: number;
}) {
	const localTime = useMemo(
		() =>
			startedAt === undefined
				? undefined
				: localTimeFormatter(startedAt, durationSeconds),
		[startedAt, durationSeconds]
	);
	const ticks = useMemo(
		() =>
			startedAt === undefined
				? undefined
				: localTimeTicks(startedAt, durationSeconds),
		[startedAt, durationSeconds]
	);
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
	const time = localTime
		? localTime(point.seconds)
		: formatDuration(point.seconds);
	const reading = `${phase} · ${time} · ${point.temperature} °C`;
	return (
		<div className="grid min-w-0 gap-2">
			<div className="text-muted-foreground flex justify-between text-xs">
				<span>{config.temperature.label}</span>
				<span>{localTime ? "Local time" : "Elapsed time"}</span>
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
						interval={ticks ? "equidistantPreserveStart" : "preserveStartEnd"}
						minTickGap={16}
						tickFormatter={localTime ?? timeTick}
						tickLine={false}
						ticks={ticks}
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
