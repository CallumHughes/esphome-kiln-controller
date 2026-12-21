import type { ChangeEvent, ComponentProps, SyntheticEvent } from "react";
import { memo, useCallback, useMemo } from "react";
import { Label } from "@/components/ui/label";
import type { Inversion, NearestCone } from "@/lib/firing-markers";
import {
	CHART_MARGIN,
	CONE_GUIDANCE_URL,
	CONE_RATES,
	CONE_SOURCE,
	CONES,
	INVERSIONS,
	inversionsInRange,
	nearestCone,
} from "@/lib/firing-markers";
import { formatRate } from "@/lib/format-rate";
import { useMarkersShown } from "@/lib/marker-preference";
import type { FiringMarker } from "./schedule-profile";
import { ScheduleProfile } from "./schedule-profile";

const INVERSION_NAMES = { cristobalite: "Cristobalite", quartz: "Quartz" };

const INVERSION_NOTES = {
	quartz:
		"Most clay contains quartz, which changes size suddenly at this temperature: it grows as the kiln heats and shrinks as it cools. If one part of a pot passes it well before another, the pot can crack, so go slowly here both ways.",
	cristobalite:
		"Cristobalite is another form of silica. It shrinks suddenly at about this temperature, so it matters mostly as the kiln cools: opening the kiln too early can crack a pot. It only applies to clay bodies that contain cristobalite. Many don't.",
};

const SOURCES = [
	...INVERSIONS.map(({ name, source }) => ({ title: name, url: source })),
	{ title: "Orton: cones and holding at the peak", url: CONE_GUIDANCE_URL },
	{ title: `${CONE_SOURCE.title} (PDF)`, url: CONE_SOURCE.url },
];

const degrees = ({ approximate, temperature }: Inversion) =>
	`${approximate ? "~" : ""}${temperature} °C`;

/** Which inversions the plan crosses, in words. */
function crossedInversions(inversions: readonly Inversion[]) {
	const [first, second] = inversions;
	if (!first) {
		return "This plan crosses neither the cristobalite nor the quartz inversion, so it has no inversion line.";
	}
	return second
		? "This plan crosses both the cristobalite and quartz inversions."
		: `This plan crosses only the ${first.id} inversion.`;
}

function markerLines(
	inversions: readonly Inversion[],
	cone: NearestCone | null
): FiringMarker[] {
	const lines: FiringMarker[] = inversions.map((inversion) => ({
		kind: inversion.id,
		label: `${INVERSION_NAMES[inversion.id]} ${degrees(inversion)}`,
		temperature: inversion.temperature,
	}));
	if (cone) {
		lines.push({
			kind: "cone",
			label: `Cone ${cone.cone} · ${cone.temperature} °C`,
			temperature: cone.temperature,
		});
	}
	return lines;
}

function ConeNotes({ cone }: { cone: NearestCone | null }) {
	return (
		<section className="grid gap-2">
			<h3 className="font-medium">Nearest cone</h3>
			<p>
				A cone is a small pointed piece of ceramic that softens and bends in the
				kiln. It responds to heat work, which is temperature and time together.
				So the same cone bends at a lower temperature when the kiln climbs
				slowly. Potters name firings and glazes by cone number: 06 is cooler
				than 6.
			</p>
			{cone ? (
				<>
					<p>
						Cone {cone.cone} is nearest this plan's peak of {cone.peak} °C.
						Orton's chart gives it as {cone.temperature} °C in the{" "}
						{cone.columnRate} °C/h column. That's the column closest to this
						plan's rate over its last 100 °C:{" "}
						{formatRate(cone.finalRate, cone.columnRate)}, including any pauses.
					</p>
					<p>
						{cone.holdsAtPeak ? "This plan holds at its peak. " : null}A hold
						adds heat work compared with the same climb without one. This marker
						leaves out any hold at the peak, except to pick the hotter of two
						equally near cones, and it doesn't tell you whether a cone bent. As
						a rough guide from Orton, allow about 1 to 2 cones for a one-hour
						hold, or 2 to 3 for two hours.
					</p>
				</>
			) : (
				<p>
					No cone line for this plan. Either it doesn't climb 100 °C to its
					peak, or its peak is outside the range of Orton's chart for this
					plan's climb rate. Peaks up to {CHART_MARGIN} °C beyond that range are
					still matched.
				</p>
			)}
		</section>
	);
}

function ConeTable() {
	return (
		<table className="w-full text-left tabular-nums">
			<caption className="text-muted-foreground pb-2 text-left">
				Cone temperatures in °C, by the climb rate over the last 100 °C. Orton,{" "}
				{CONE_SOURCE.coneType}. A dash means the chart gives no value.
			</caption>
			<thead>
				<tr className="border-b">
					<th className="py-1 pr-2 font-medium" scope="col">
						Cone
					</th>
					{CONE_RATES.map((rate) => (
						<th
							className="py-1 pl-2 text-right font-medium"
							key={rate}
							scope="col"
						>
							{rate} °C/h
						</th>
					))}
				</tr>
			</thead>
			<tbody>
				{CONES.map((row) => (
					<tr className="border-b last:border-0" key={row.cone}>
						<th className="py-1 pr-2 font-medium" scope="row">
							{row.cone}
						</th>
						{CONE_RATES.map((rate) => (
							<td className="py-1 pl-2 text-right" key={rate}>
								{row[rate] ?? "–"}
							</td>
						))}
					</tr>
				))}
			</tbody>
		</table>
	);
}

/** What the lines mean, in words. Also what a screen reader gets of them. */
function MarkerDetails({
	cone,
	inversions,
	onOpenChange,
	open,
}: {
	cone: NearestCone | null;
	inversions: readonly Inversion[];
	onOpenChange?: (open: boolean) => void;
	open?: boolean;
}) {
	const handleToggle = useCallback(
		(event: SyntheticEvent<HTMLDetailsElement>) =>
			onOpenChange?.(event.currentTarget.open),
		[onOpenChange]
	);
	return (
		<details className="min-w-0 text-sm" onToggle={handleToggle} open={open}>
			<summary className="cursor-pointer rounded-sm py-3 font-medium focus-visible:outline-2 sm:py-2">
				About the firing markers
			</summary>
			<div className="grid min-w-0 gap-4 pt-1 wrap-anywhere">
				<p>
					These markers are for information only. They never change the firing.
				</p>
				<section className="grid gap-2">
					<h3 className="font-medium">Inversions</h3>
					<p>
						An inversion is a temperature where a mineral in the clay suddenly
						changes size.
					</p>
					<p>{crossedInversions(inversions)}</p>
					<dl className="grid gap-2">
						{INVERSIONS.map((inversion) => (
							<div key={inversion.id}>
								<dt className="font-medium">
									{inversion.name}, {inversion.approximate ? "about " : ""}
									{inversion.temperature} °C
								</dt>
								<dd>{INVERSION_NOTES[inversion.id]}</dd>
							</div>
						))}
					</dl>
				</section>
				<ConeNotes cone={cone} />
				<ConeTable />
				<section>
					<h3 className="font-medium">Sources (open in a new tab)</h3>
					<ul>
						{SOURCES.map(({ title, url }) => (
							<li key={url}>
								<a
									className="flex min-h-11 items-center underline underline-offset-4 sm:min-h-8"
									href={url}
									rel="noreferrer"
									target="_blank"
								>
									{title}
								</a>
							</li>
						))}
					</ul>
				</section>
			</div>
		</details>
	);
}

/**
 * A schedule's chart with its firing markers: the inversions the plan crosses
 * and the cone nearest its planned peak. They're worked out from the plan
 * only, never from readings. Keep `points` the same array between renders.
 * Memoised, so a Status poll that changes none of its props, as once the
 * record is final, doesn't draw the chart again.
 */
export const MarkedScheduleProfile = memo(function Profile({
	detailsOpen,
	onDetailsOpenChange,
	profileKey,
	...profile
}: Omit<ComponentProps<typeof ScheduleProfile>, "markers"> & {
	/** Only needed to keep the details open while this is unmounted. */
	detailsOpen?: boolean;
	onDetailsOpenChange?: (open: boolean) => void;
	/** Starts the chart again when it changes, but not the toggle or details. */
	profileKey?: string;
}) {
	const { points } = profile;
	const { cone, inversions, lines } = useMemo(() => {
		const crossed = inversionsInRange(points);
		const nearest = nearestCone(points);
		return {
			cone: nearest,
			inversions: crossed,
			lines: markerLines(crossed, nearest),
		};
	}, [points]);
	const [shown, setShown] = useMarkersShown();
	const handleShown = useCallback(
		(event: ChangeEvent<HTMLInputElement>) => setShown(event.target.checked),
		[setShown]
	);
	return (
		<div className="grid min-w-0 gap-2">
			<ScheduleProfile
				key={profileKey}
				{...profile}
				markers={shown ? lines : undefined}
			/>
			<div className="grid min-w-0">
				<Label className="min-h-11 justify-self-start sm:min-h-8">
					<input
						checked={shown}
						className="size-4"
						onChange={handleShown}
						type="checkbox"
					/>
					Show firing markers
				</Label>
				<MarkerDetails
					cone={cone}
					inversions={inversions}
					onOpenChange={onDetailsOpenChange}
					open={detailsOpen}
				/>
			</div>
		</div>
	);
});
