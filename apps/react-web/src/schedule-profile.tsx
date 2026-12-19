import type { KeyboardEvent, PointerEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import type { MeasuredPoint, Sample } from "@/lib/measured-trace";
import { isolatedSamples } from "@/lib/measured-trace";
import type { Endpoint, schedulePlot } from "@/lib/schedule-plot";
import {
	clockPrecision,
	elapsedTick,
	formatDuration,
	nearestEndpoint,
	timeTicks,
} from "@/lib/schedule-plot";

const config = {
	temperature: { label: "Temperature (°C)", color: "var(--primary)" },
	measured: { label: "Measured", color: "var(--chart-measured)" },
};
function localTimeFormatter(startedAt: number, duration: number) {
	const start = new Date(startedAt * 1000);
	const finish = new Date((startedAt + duration) * 1000);
	const overnight = start.toDateString() !== finish.toDateString();
	const precision = clockPrecision(duration);
	const options: Intl.DateTimeFormatOptions = {
		hour: "2-digit",
		minute: "2-digit",
		second: precision <= 1 ? "2-digit" : undefined,
		fractionalSecondDigits: precision < 1 ? 2 : undefined,
	};
	const time = new Intl.DateTimeFormat(undefined, options);
	const dated = overnight
		? new Intl.DateTimeFormat(undefined, {
				...options,
				day: "numeric",
				month: "short",
			})
		: time;
	const at = (seconds: number) => (startedAt + seconds) * 1000;
	return {
		/** A full time, with the date on firings that cross midnight. */
		full: (seconds: number) => dated.format(at(seconds)),
		/** An axis label: the date only where the day changes. */
		tick: (seconds: number, previous?: number) =>
			previous === undefined ||
			new Date(at(previous)).toDateString() !==
				new Date(at(seconds)).toDateString()
				? dated.format(at(seconds))
				: time.format(at(seconds)),
	};
}

const axisWidth = 38;
const margin = { top: 12, right: 12, left: 0, bottom: 0 };
// Recharts' 12 px tick labels, with room between them.
const CHARACTER_WIDTH = 7;
const LABEL_GAP = 24;

/** The element's width, kept up to date as the layout changes. */
function useWidth() {
	const ref = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const element = ref.current;
		if (!element) {
			return;
		}
		setWidth(element.getBoundingClientRect().width);
		const observer = new ResizeObserver(([entry]) => {
			if (entry) {
				setWidth(entry.contentRect.width);
			}
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return [ref, width] as const;
}

interface Stop {
	measured: boolean;
	phase: string;
	seconds: number;
	step: number;
	temperature: number;
}

function Swatch({ color }: { color: string }) {
	return (
		<span
			aria-hidden
			className="inline-block h-0.5 w-4 rounded-full"
			style={{ background: color }}
		/>
	);
}

export function ScheduleProfile({
	points,
	durationSeconds,
	startedAt,
	measured,
	latest,
}: ReturnType<typeof schedulePlot> & {
	startedAt?: number;
	/** Measured temperatures on the plan's time axis, with nulls at gaps. */
	measured?: readonly MeasuredPoint[];
	/** The newest reading, while it is current. */
	latest?: Sample;
}) {
	// An overdue firing runs past the plan, so the axis follows the readings.
	const end = Math.max(durationSeconds, measured?.at(-1)?.seconds ?? 0);
	const localTime = useMemo(
		() =>
			startedAt === undefined ? undefined : localTimeFormatter(startedAt, end),
		[startedAt, end]
	);
	const [container, width] = useWidth();
	// As many round-step ticks as fit the plot's width at the widest label.
	const ticks = useMemo(() => {
		const label = localTime ? localTime.full(end) : elapsedTick(end);
		const limit = Math.floor(
			(width - axisWidth - margin.right) /
				(label.length * CHARACTER_WIDTH + LABEL_GAP)
		);
		return timeTicks(end, Math.max(2, limit), startedAt);
	}, [end, localTime, startedAt, width]);
	const tickLabel = useCallback(
		(seconds: number) => {
			if (!localTime) {
				return elapsedTick(seconds);
			}
			const position = ticks.indexOf(seconds);
			return localTime.tick(
				seconds,
				position > 0 ? ticks[position - 1] : undefined
			);
		},
		[localTime, ticks]
	);
	// The plan's endpoints and the latest reading, in time order. Selecting
	// by identity keeps the same stop as the reading moves past endpoints.
	const stops = useMemo(() => {
		const all: Stop[] = points.map((endpoint) => ({
			...endpoint,
			measured: false,
		}));
		if (latest) {
			all.push({
				measured: true,
				phase: "Measured",
				seconds: latest.seconds,
				step: 0,
				temperature: Number(latest.measured.toFixed(1)),
			});
		}
		return all.sort((a, b) => a.seconds - b.seconds);
	}, [points, latest]);
	// The latest reading, or a plan endpoint by its time.
	const [selected, setSelected] = useState<number | "measured">(0);
	const found = stops.findIndex((stop) =>
		selected === "measured"
			? stop.measured
			: !stop.measured && stop.seconds === selected
	);
	const index = Math.max(found, 0);
	const setIndex = useCallback(
		(next: number) => {
			const stop = stops[next];
			if (stop) {
				setSelected(stop.measured ? "measured" : stop.seconds);
			}
		},
		[stops]
	);
	const inspect = useCallback(
		(event: PointerEvent<HTMLDivElement>) => {
			const { left, width: box } = event.currentTarget.getBoundingClientRect();
			const fraction =
				(event.clientX - left - axisWidth) / (box - axisWidth - margin.right);
			setIndex(nearestEndpoint(stops, fraction * end));
		},
		[stops, end, setIndex]
	);
	const navigate = useCallback(
		(event: KeyboardEvent<HTMLDivElement>) => {
			const last = stops.length - 1;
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
		[index, stops.length, setIndex]
	);
	const point = stops[index];
	if (!point) {
		return null;
	}
	const phase = point.step
		? `Step ${point.step} · ${point.phase}`
		: point.phase;
	const format = localTime?.full ?? formatDuration;
	const reading = `${phase} · ${format(point.seconds)} · ${point.temperature} °C`;
	return (
		<div className="grid min-w-0 gap-2">
			<div className="text-muted-foreground flex justify-between text-xs">
				<span>{config.temperature.label}</span>
				<span>{localTime ? "Local time" : "Elapsed time"}</span>
			</div>
			<ChartContainer
				aria-label="Schedule endpoints"
				aria-valuemax={stops.length - 1}
				aria-valuemin={0}
				aria-valuenow={index}
				aria-valuetext={reading}
				className="aspect-auto h-44 w-full min-w-0 cursor-crosshair touch-pan-y rounded-sm focus-visible:outline-2 sm:h-56"
				config={config}
				onKeyDown={navigate}
				onPointerDown={inspect}
				onPointerMove={inspect}
				ref={container}
				role="slider"
				tabIndex={0}
			>
				<LineChart accessibilityLayer={false} margin={margin}>
					<CartesianGrid vertical={false} />
					<XAxis
						axisLine={false}
						dataKey="seconds"
						domain={[0, end]}
						interval="preserveStartEnd"
						minTickGap={8}
						tickFormatter={tickLabel}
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
						data={points as Endpoint[]}
						dataKey="temperature"
						dot={{ r: 3, fill: "var(--background)" }}
						isAnimationActive={false}
						stroke="var(--color-temperature)"
						strokeWidth={2}
						type="linear"
					/>
					{measured ? (
						<Line
							connectNulls={false}
							data={measured as MeasuredPoint[]}
							dataKey="measured"
							dot={false}
							isAnimationActive={false}
							stroke="var(--color-measured)"
							strokeWidth={2.5}
							type="linear"
						/>
					) : null}
					{isolatedSamples(measured ?? []).map((sample) =>
						sample.seconds === latest?.seconds ? null : (
							<ReferenceDot
								fill="var(--color-measured)"
								key={sample.seconds}
								r={3}
								stroke="none"
								x={sample.seconds}
								y={sample.measured}
							/>
						)
					)}
					<ReferenceLine
						stroke="var(--muted-foreground)"
						strokeDasharray="3 3"
						x={point.seconds}
					/>
					{latest ? (
						<ReferenceDot
							fill="var(--color-measured)"
							ifOverflow="extendDomain"
							r={5}
							stroke="var(--background)"
							strokeWidth={2}
							x={latest.seconds}
							y={latest.measured}
						/>
					) : null}
					<ReferenceDot
						fill={point.measured ? "var(--color-measured)" : "var(--primary)"}
						r={point.measured ? 7 : 5}
						stroke={point.measured ? "var(--primary)" : "var(--background)"}
						strokeWidth={2}
						x={point.seconds}
						y={point.temperature}
					/>
				</LineChart>
			</ChartContainer>
			<p className="bg-muted rounded-md px-3 py-2 text-center text-sm tabular-nums">
				{reading}
			</p>
			{measured ? (
				<div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
					<span className="flex items-center gap-1.5">
						<Swatch color="var(--primary)" />
						Planned
					</span>
					<span className="flex items-center gap-1.5">
						<Swatch color="var(--chart-measured)" />
						Measured
					</span>
					<span className="basis-full">
						Leaving or reloading this page clears the measured line.
					</span>
				</div>
			) : null}
		</div>
	);
}
