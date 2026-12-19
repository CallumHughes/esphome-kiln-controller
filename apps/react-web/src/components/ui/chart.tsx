import { cn } from "cn";
import * as React from "react";
import * as RechartsPrimitive from "recharts";

const INITIAL_DIMENSION = { width: 320, height: 200 } as const;

export type ChartConfig = Record<string, { label: string; color: string }>;

export function ChartContainer({
	id,
	className,
	children,
	config,
	initialDimension = INITIAL_DIMENSION,
	style,
	...props
}: React.ComponentProps<"div"> & {
	config: ChartConfig;
	children: React.ComponentProps<
		typeof RechartsPrimitive.ResponsiveContainer
	>["children"];
	initialDimension?: {
		width: number;
		height: number;
	};
}) {
	const uniqueId = React.useId();
	const chartId = `chart-${id ?? uniqueId.replace(/:/gu, "")}`;

	return (
		<div
			className={cn(
				"[&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border/50 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-polar-grid_[stroke='#ccc']]:stroke-border [&_.recharts-radial-bar-background-sector]:fill-muted [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border flex aspect-video justify-center text-xs [&_.recharts-dot[stroke='#fff']]:stroke-transparent [&_.recharts-layer]:outline-hidden [&_.recharts-sector]:outline-hidden [&_.recharts-sector[stroke='#fff']]:stroke-transparent [&_.recharts-surface]:outline-hidden",
				className
			)}
			data-chart={chartId}
			data-slot="chart"
			style={{
				...Object.fromEntries(
					Object.entries(config).map(([key, item]) => [
						`--color-${key}`,
						item.color,
					])
				),
				...style,
			}}
			{...props}
		>
			<RechartsPrimitive.ResponsiveContainer
				initialDimension={initialDimension}
			>
				{children}
			</RechartsPrimitive.ResponsiveContainer>
		</div>
	);
}
