import { useLayoutEffect, useMemo, useState } from "react";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { formatDuration, schedulePlot } from "@/lib/schedule-plot";
import type { DraftErrors, DraftStep } from "@/lib/step-draft";
import { toSchedule } from "@/lib/step-draft";
import { MarkedScheduleProfile } from "./marked-schedule-profile";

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
	const startTemperature = reading ?? ASSUMED_START_TEMPERATURE;
	// The same plot until the steps change, so typing the name draws nothing.
	const schedule = useMemo(
		() => toSchedule(invalid < 0 ? steps : steps.slice(0, invalid)),
		[invalid, steps]
	);
	const plot = useMemo(
		() => schedulePlot(schedule, startTemperature),
		[schedule, startTemperature]
	);
	// Kept here because clearing a field can take the chart away for a moment.
	const [detailsOpen, setDetailsOpen] = useState(false);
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
						<MarkedScheduleProfile
							{...plot}
							detailsOpen={detailsOpen}
							onDetailsOpenChange={setDetailsOpen}
							profileKey={JSON.stringify([startTemperature, schedule])}
						/>
					) : (
						<p>Already at the target temperature with no hold.</p>
					)}
				</CardContent>
			) : null}
		</Card>
	);
}
