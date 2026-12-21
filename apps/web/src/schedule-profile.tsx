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
import { localTimeFormatter } from "@/lib/local-time";
import type { MeasuredPoint, Sample } from "@/lib/measured-trace";
import { isolatedSamples, splitCooling } from "@/lib/measured-trace";
import type { Endpoint, schedulePlot } from "@/lib/schedule-plot";
import {
	elapsedTick,
	formatDuration,
	nearestEndpoint,
	timeTicks,
} from "@/lib/schedule-plot";

const config = {
	temperature: { label: "Temperature (°C)", color: "var(--primary)" },
	measured: { label: "Measured", color: "var(--chart-measured)" },
	cooling: { label: "Cooling", color: "var(--chart-cooling)" },
};

const MEASURED_COLOR = "var(--color-measured)";
const COOLING_COLOR = "var(--color-cooling)";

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

export interface FiringMarker {
	kind: "cone" | "cristobalite" | "quartz";
	label: string;
	/** °C */
	temperature: number;
}

// Dashes other than the selection line's "3 3". The label is at the end where
// the plan usually isn't: above the cone, which can be close above quartz, and
// above cristobalite, clear of the end of the cooling.
const MARKER_STYLES = {
	cone: { dashes: "10 3 2 3", position: "insideBottomLeft" },
	cristobalite: { dashes: "8 5", position: "insideBottomRight" },
	quartz: { dashes: "8 5", position: "insideTopRight" },
} as const;

const MARKER_HALO = {
	stroke: "var(--card)",
	strokeLinejoin: "round",
	strokeWidth: 3,
} as const;

function markerLine({ kind, label, temperature }: FiringMarker) {
	const { dashes, position } = MARKER_STYLES[kind];
	return (
		<ReferenceLine
			ifOverflow="extendDomain"
			key={kind}
			label={{
				fill: "var(--foreground)",
				fontSize: 11,
				halo: MARKER_HALO,
				offset: 3,
				position,
				value: label,
			}}
			stroke="var(--muted-foreground)"
			strokeDasharray={dashes}
			y={temperature}
		/>
	);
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

function sampleColor({ seconds }: Sample, coolingFrom?: number) {
	return coolingFrom !== undefined && seconds >= coolingFrom
		? COOLING_COLOR
		: MEASURED_COLOR;
}

function measuredLine(points: readonly MeasuredPoint[], color: string) {
	return (
		<Line
			connectNulls={false}
			data={points as MeasuredPoint[]}
			dataKey="measured"
			dot={false}
			isAnimationActive={false}
			stroke={color}
			strokeWidth={2.5}
			type="linear"
		/>
	);
}

function Legend({
	cooling,
	recorded,
}: {
	cooling: boolean;
	recorded: boolean;
}) {
	return (
		<div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
			<span className="flex items-center gap-1.5">
				<Swatch color="var(--primary)" />
				Planned
			</span>
			<span className="flex items-center gap-1.5">
				<Swatch color="var(--chart-measured)" />
				Measured
			</span>
			{cooling ? (
				<span className="flex items-center gap-1.5">
					<Swatch color="var(--chart-cooling)" />
					Cooling
				</span>
			) : null}
			{recorded ? null : (
				<span className="basis-full">
					Leaving or reloading this page clears the measured line.
				</span>
			)}
		</div>
	);
}

export function ScheduleProfile({
	points,
	durationSeconds,
	startedAt,
	recorded,
	coolingFrom,
	markers,
	measured,
	latest,
}: ReturnType<typeof schedulePlot> & {
	startedAt?: number;
	/**
	 * Temperatures the kiln recorded, on the plan's time axis, with nulls at
	 * gaps. Keep the array between renders: it can be long.
	 */
	recorded?: readonly MeasuredPoint[];
	/**
	 * Seconds at which the firing ended and its cooling starts. Leave out while
	 * it runs. With it, everything in `measured` is cooling.
	 */
	coolingFrom?: number;
	/** Reference lines. Keep the array between renders, like `recorded`. */
	markers?: readonly FiringMarker[];
	/** Temperatures measured while viewing, after any recorded ones. */
	measured?: readonly MeasuredPoint[];
	/** The newest reading. */
	latest?: Sample;
}) {
	// An overdue firing and its cooling run past the plan, so the axis follows
	// the readings.
	const end = Math.max(
		durationSeconds,
		recorded?.at(-1)?.seconds ?? 0,
		measured?.at(-1)?.seconds ?? 0
	);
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
	const liveColor = coolingFrom === undefined ? MEASURED_COLOR : COOLING_COLOR;
	const latestColor =
		latest && !measured ? sampleColor(latest, coolingFrom) : liveColor;
	const latestCooling = latest !== undefined && latestColor === COOLING_COLOR;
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
				phase: latestCooling ? "Cooling" : "Measured",
				seconds: latest.seconds,
				step: 0,
				temperature: Number(latest.measured.toFixed(1)),
			});
		}
		return all.sort((a, b) => a.seconds - b.seconds);
	}, [points, latest, latestCooling]);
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
	// The same elements each render, so a poll doesn't draw the record again.
	const [firingLine, coolingLine] = useMemo(() => {
		const { firing, cooling } = splitCooling(recorded ?? [], coolingFrom);
		return [
			firing.length ? measuredLine(firing, MEASURED_COLOR) : null,
			// Recharts puts a dot on a line of one point. The firing's line already
			// reaches that sample, or it's among the isolated ones below.
			cooling.length > 1 ? measuredLine(cooling, COOLING_COLOR) : null,
		];
	}, [recorded, coolingFrom]);
	const markerLines = useMemo(() => markers?.map(markerLine), [markers]);
	// Found in the whole line, so splitting it isolates nothing.
	const isolated = useMemo(
		() =>
			isolatedSamples(recorded ?? []).map((sample) => ({
				...sample,
				color: sampleColor(sample, coolingFrom),
			})),
		[recorded, coolingFrom]
	);
	const dots = [
		// The live line carries on from the last recorded sample.
		...isolated.filter(({ seconds }) => seconds !== measured?.[0]?.seconds),
		...isolatedSamples(measured ?? []).map((sample) => ({
			...sample,
			color: liveColor,
		})),
	];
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
					{markerLines}
					<Line
						data={points as Endpoint[]}
						dataKey="temperature"
						dot={{ r: 3, fill: "var(--background)" }}
						isAnimationActive={false}
						stroke="var(--color-temperature)"
						strokeWidth={2}
						type="linear"
					/>
					{firingLine}
					{coolingLine}
					{measured ? measuredLine(measured, liveColor) : null}
					{dots.map(({ color, measured: value, seconds }) =>
						seconds === latest?.seconds ? null : (
							<ReferenceDot
								fill={color}
								key={seconds}
								r={3}
								stroke="none"
								x={seconds}
								y={value}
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
							fill={latestColor}
							ifOverflow="extendDomain"
							r={5}
							stroke="var(--background)"
							strokeWidth={2}
							x={latest.seconds}
							y={latest.measured}
						/>
					) : null}
					<ReferenceDot
						fill={point.measured ? latestColor : "var(--primary)"}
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
			{recorded || measured ? (
				<Legend cooling={latestCooling} recorded={recorded !== undefined} />
			) : null}
		</div>
	);
}
