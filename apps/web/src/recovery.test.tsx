import type { Recovery, ScheduleStep } from "@esphome-kiln-controller/contract";
import {
	ERROR_REASONS,
	KilnState,
	RECOVERY_REASONS,
} from "@esphome-kiln-controller/contract";
import {
	act,
	cleanup,
	fireEvent,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import damaged from "../../../packages/contract/fixtures/state/recovery-checkpoint-damaged.json";
import eligible from "../../../packages/contract/fixtures/state/recovery-eligible-hold.json";
import ineligible from "../../../packages/contract/fixtures/state/recovery-ineligible.json";
import { describeRecoveryReason } from "./lib/recovery";
import type { FakeKiln } from "./test-kiln";
import { error, fakeKiln, renderApp } from "./test-kiln";

// Interrupted firings (#55): the Status card, resume, discard, and starting
// from a schedule's page while one awaits review.

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

function recoveryOf(fixture: unknown) {
	const { recovery } = KilnState.parse(fixture);
	if (!recovery) {
		throw new Error("The fixture has no interrupted firing");
	}
	return recovery;
}

const held = recoveryOf(eligible);
const refused = recoveryOf(ineligible);
const lost = recoveryOf(damaged);

const bisque: { name: string; schedule: ScheduleStep[] } = {
	name: "Bisque",
	schedule: [[100, 600, 0]],
};

const posts = (kiln: FakeKiln, path: string) =>
	kiln.requests.filter((request) => request === `POST /kiln/${path}`);
const dialog = () => screen.getByRole("alertdialog");
const dialogButton = (name: string) =>
	within(dialog()).getByRole("button", { name }) as HTMLButtonElement;
const button = (name: string) =>
	screen.getByRole("button", { name }) as HTMLButtonElement;
const detail = (term: string) =>
	screen.getByText(term, { selector: "dt" }).nextElementSibling?.textContent;

async function showInterrupted(recovery: Recovery, temperature = 985.5) {
	const kiln = fakeKiln();
	kiln.recovery = recovery;
	kiln.temperature = temperature;
	const rendered = renderApp("/status");
	await screen.findByRole("heading", { name: "Interrupted firing" });
	return { kiln, ...rendered };
}

const statusHeading = () =>
	screen.getByRole("heading", { name: "Status", level: 1 });

test("shows an interrupted firing that can be resumed", async () => {
	await showInterrupted(held);
	expect(screen.queryByText("No schedule running")).toBeNull();
	expect(screen.getByRole("heading", { name: "bisque" })).toBeDefined();
	expect(screen.getByText("Heater off")).toBeDefined();
	expect(detail("Stopped at")).toBe("Step 2 of 3, holding with 9m left");
	expect(detail("Temperature at the checkpoint")).toBe("1000.3 °C");
	expect(detail("Temperature now")).toBe("985.5 °C");
	expect(detail("Offline for")).toBe("5m");
	expect(detail("Why it stopped")).toBe("The power was cut or switched off.");
	const steps = screen.getByRole("list", { name: "Schedule steps" });
	expect(
		within(steps).getByRole("listitem", { current: "step" }).textContent
	).toContain("Step 2");
	expect(button("Resume firing").disabled).toBe(false);
	expect(button("Discard").disabled).toBe(false);
	expect(screen.queryByText("This firing can't be resumed now.")).toBeNull();
});

test.each(RECOVERY_REASONS.filter((reason) => reason !== "checkpoint_damaged"))(
	"explains why %s stops a resume",
	async (reason) => {
		await showInterrupted({
			...held,
			eligible: false,
			reasons: [reason],
			offline_seconds: reason === "time_unavailable" ? null : 300,
		});
		const resume = button("Resume firing");
		expect(resume.disabled).toBe(true);
		const reasons = document.querySelector(
			`[id="${resume.getAttribute("aria-describedby")}"]`
		);
		expect(reasons?.textContent).toContain("This firing can't be resumed now.");
		expect(reasons?.textContent).toContain(describeRecoveryReason(reason));
		expect(button("Discard").disabled).toBe(false);
	}
);

test("says the clock isn't synced and the outage is unknown without a clock", async () => {
	await showInterrupted(refused, 412.75);
	expect(detail("Offline for")).toBe("Unknown");
	expect(
		screen.getByText(
			"The kiln's clock isn't synced, so it can't tell how long it was off. This may clear once the clock syncs."
		)
	).toBeDefined();
	expect(
		screen.getByText("The kiln has cooled", { exact: false })
	).toBeDefined();
	expect(
		screen.getByText("already been resumed", { exact: false })
	).toBeDefined();
	expect(detail("Why it stopped")).toBe(
		"The controller crashed (a software panic)."
	);
	expect(detail("Stopped at")).toBe("Step 1 of 3, ramping");
});

test("a damaged checkpoint can only be discarded", async () => {
	const kiln = fakeKiln();
	kiln.recovery = lost;
	kiln.temperature = null;
	renderApp("/status");
	await screen.findByRole("heading", { name: "Interrupted firing" });
	expect(detail("Stopped at")).toBe("Unknown");
	expect(detail("Temperature at the checkpoint")).toBe("Unknown");
	expect(detail("Temperature now")).toBe("Sensor not ready");
	expect(screen.queryByRole("listitem", { current: "step" })).toBeNull();
	expect(
		screen.getByText("None of this firing's saved progress survived", {
			exact: false,
		})
	).toBeDefined();
	expect(
		screen.getByText(describeRecoveryReason("sensor_not_ready"))
	).toBeDefined();
	expect(button("Resume firing").disabled).toBe(true);
	expect(button("Discard").disabled).toBe(false);
});

test("shows reasons this UI doesn't know as the kiln sent them", async () => {
	await showInterrupted({
		...held,
		eligible: false,
		reasons: ["door_open"],
		reset_reason: "cosmic_ray",
	} as unknown as Recovery);
	expect(
		screen.getByText("The kiln gave another reason: “door_open”.")
	).toBeDefined();
	expect(detail("Why it stopped")).toBe(
		"The kiln reported the reset as “cosmic_ray”."
	);
});

test("reads firmware without recovery as no interrupted firing", async () => {
	const kiln = fakeKiln();
	const {
		recovery: _,
		opening: _opening,
		last_firing: _last,
		...old
	} = eligible;
	kiln.fetch.mockResolvedValue(Response.json(old));
	renderApp("/status");
	expect(await screen.findByText("No schedule running")).toBeDefined();
});

test("rejects a malformed interrupted firing rather than hiding it", async () => {
	const kiln = fakeKiln();
	kiln.fetch.mockResolvedValue(
		Response.json({ ...eligible, recovery: { ...held, checkpoint: "hold" } })
	);
	renderApp("/status");
	expect(await screen.findByText("Disconnected")).toBeDefined();
	expect(screen.queryByText("No schedule running")).toBeNull();
});

test("resumes the reviewed firing after confirmation and focuses the heading", async () => {
	const { kiln } = await showInterrupted(held);
	fireEvent.click(button("Resume firing"));
	await screen.findByRole("alertdialog", { name: "Resume “bisque”?" });
	expect(
		within(dialog()).getByText(
			"The firing resumes at step 2 of 3 and the heater switches on."
		)
	).toBeDefined();
	expect(
		within(dialog()).getByText("holds for the 9m that were left", {
			exact: false,
		}).textContent
	).toContain("Time the kiln was off doesn't count towards the hold.");

	fireEvent.click(dialogButton("Don't resume"));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(posts(kiln, "recovery/resume")).toEqual([]);

	fireEvent.click(button("Resume firing"));
	await screen.findByRole("alertdialog");
	fireEvent.click(dialogButton("Resume firing"));
	expect(await screen.findByText("Step 1 of 3")).toBeDefined();
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	const [, init] =
		kiln.fetch.mock.calls.find(([url]) => url === "/kiln/recovery/resume") ??
		[];
	expect(JSON.parse(String(init?.body))).toEqual({ id: held.id });
	expect(posts(kiln, "recovery/resume")).toHaveLength(1);
	await waitFor(() => expect(document.activeElement).toBe(statusHeading()));
});

test("an acknowledged resume leaves Stop available even if every later poll fails", async () => {
	const { kiln, router } = await showInterrupted(held);
	fireEvent.click(button("Resume firing"));
	await screen.findByRole("alertdialog");
	kiln.fetch.mockImplementationOnce(() => {
		kiln.recovery = null;
		kiln.running = true;
		kiln.down = true;
		return Promise.resolve(Response.json({ status: "ok" }));
	});
	fireEvent.click(dialogButton("Resume firing"));
	expect(await screen.findByText("Firing status unknown")).toBeDefined();
	await screen.findByText("Disconnected");
	await act(() => router.navigate("/"));
	await act(() => router.navigate("/status"));
	await screen.findByText("Disconnected");
	expect(screen.queryByText("Heater off")).toBeNull();
	expect(
		screen.queryByRole("heading", { name: "Interrupted firing" })
	).toBeNull();
	fireEvent.click(button("Stop firing"));
	await screen.findByRole("alertdialog");
	kiln.down = false;
	fireEvent.click(dialogButton("Stop firing"));
	expect(await screen.findByText("No schedule running")).toBeDefined();
	expect(kiln.running).toBe(false);
});

test("explains that a ramp restarts from the current temperature", async () => {
	await showInterrupted({ ...refused, eligible: true, reasons: [] });
	fireEvent.click(button("Resume firing"));
	expect(
		await within(await screen.findByRole("alertdialog")).findByText(
			"The ramp restarts from the kiln's current temperature, at the step's rate."
		)
	).toBeDefined();
	expect(
		within(dialog()).getByText(
			"The firing resumes at step 1 of 3 and the heater switches on."
		)
	).toBeDefined();
});

test.each([
	[
		ERROR_REASONS.recoveryNone,
		"There's no interrupted firing to resume. It may have been resumed or discarded elsewhere. Check Status.",
	],
	[
		ERROR_REASONS.recoveryChanged,
		"The interrupted firing changed since you reviewed it. Nothing was resumed. Review it again.",
	],
	[
		ERROR_REASONS.recoveryUnavailable,
		"The kiln can no longer resume this firing. Nothing was resumed. Check the reasons on Status.",
	],
])(
	"reports a resume refused with %s and doesn't retry",
	async (reason, message) => {
		const { kiln } = await showInterrupted(held);
		fireEvent.click(button("Resume firing"));
		await screen.findByRole("alertdialog");
		kiln.fetch.mockResolvedValueOnce(error(409, reason));
		fireEvent.click(dialogButton("Resume firing"));
		expect(await within(dialog()).findByText(message)).toBeDefined();
		const sent = kiln.fetch.mock.calls.filter(
			([url]) => url === "/kiln/recovery/resume"
		);
		expect(sent).toHaveLength(1);
		expect(kiln.recovery).toEqual(held);
	}
);

test("a resume the kiln can no longer allow shows why and disables it", async () => {
	const { kiln } = await showInterrupted(held);
	fireEvent.click(button("Resume firing"));
	await screen.findByRole("alertdialog");
	kiln.recovery = { ...held, eligible: false, reasons: ["outage_too_long"] };
	fireEvent.click(dialogButton("Resume firing"));
	expect(
		await within(dialog()).findByText(
			"The kiln can no longer resume this firing.",
			{ exact: false }
		)
	).toBeDefined();
	await within(dialog()).findByText(describeRecoveryReason("outage_too_long"));
	expect(dialogButton("Resume firing").disabled).toBe(true);
});

test("an unconfirmed resume reports the uncertainty", async () => {
	const { kiln } = await showInterrupted(held);
	fireEvent.click(button("Resume firing"));
	await screen.findByRole("alertdialog");
	kiln.fetch.mockResolvedValueOnce(new Response("<html></html>"));
	fireEvent.click(dialogButton("Resume firing"));
	expect(
		await within(dialog()).findByText(
			"Could not confirm whether the firing resumed. Check Status before trying again."
		)
	).toBeDefined();
});

test.each([
	["a different firing", { ...held, id: held.id + 1 }],
	[
		"the same firing, interrupted again later",
		{
			...held,
			checkpoint: { ...held.checkpoint, saved_at: 1_797_640_000 },
		} as Recovery,
	],
])("invalidates Resume when %s takes its place", async (_, next) => {
	const { client, kiln } = await showInterrupted(held);
	fireEvent.click(button("Resume firing"));
	await screen.findByRole("alertdialog");
	kiln.recovery = next;
	await act(() => client.refetchQueries());
	await within(dialog()).findByText("The firing has changed");
	expect(
		within(dialog()).queryByRole("button", { name: "Resume firing" })
	).toBeNull();
	fireEvent.click(dialogButton("Close"));
	expect(posts(kiln, "recovery/resume")).toEqual([]);
});

test("Resume needs the kiln, but Discard stays available while disconnected", async () => {
	const { client, kiln } = await showInterrupted(held);
	kiln.down = true;
	await act(() => client.refetchQueries());
	await screen.findByText("Disconnected");
	expect(button("Resume firing").disabled).toBe(true);
	expect(button("Discard").disabled).toBe(false);
	fireEvent.click(button("Discard"));
	await screen.findByRole("alertdialog", { name: "Discard “bisque”?" });
	kiln.down = false;
	fireEvent.click(dialogButton("Discard firing"));
	expect(await screen.findByText("No schedule running")).toBeDefined();
});

test("discards the interrupted firing after confirmation and focuses the heading", async () => {
	const { kiln } = await showInterrupted(held);
	fireEvent.click(button("Discard"));
	await screen.findByRole("alertdialog", { name: "Discard “bisque”?" });
	expect(
		within(dialog()).getByText(
			"The kiln forgets this firing, so it can't be resumed. The heater stays off."
		)
	).toBeDefined();
	fireEvent.click(dialogButton("Keep for review"));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(posts(kiln, "schedule/cancel")).toEqual([]);

	fireEvent.click(button("Discard"));
	await screen.findByRole("alertdialog");
	fireEvent.click(dialogButton("Discard firing"));
	expect(await screen.findByText("No schedule running")).toBeDefined();
	expect(posts(kiln, "schedule/cancel")).toHaveLength(1);
	expect(kiln.recovery).toBeNull();
	await waitFor(() => expect(document.activeElement).toBe(statusHeading()));
});

test("an unconfirmed discard reports the uncertainty", async () => {
	const { kiln } = await showInterrupted(held);
	fireEvent.click(button("Discard"));
	await screen.findByRole("alertdialog");
	kiln.down = true;
	fireEvent.click(dialogButton("Discard firing"));
	expect(
		await within(dialog()).findByText(
			"Could not confirm the interrupted firing was discarded. Check Status before trying again."
		)
	).toBeDefined();
});

test("a schedule's page disables Start while a firing awaits review", async () => {
	const kiln = fakeKiln([bisque]);
	kiln.recovery = held;
	const { router } = renderApp("/schedules/1-1");
	const alert = await screen.findByText(
		"An interrupted firing is awaiting review."
	);
	const start = button("Start firing");
	expect(start.disabled).toBe(true);
	expect(start.getAttribute("aria-describedby")).toContain(
		alert.closest("[data-slot=alert]")?.id
	);
	fireEvent.click(screen.getByRole("link", { name: "Review it on Status" }));
	await screen.findByRole("heading", { name: "Interrupted firing" });
	expect(router.state.location.pathname).toBe("/status");
});

test("the start dialog sends nothing when a firing is interrupted after the page loaded", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp("/schedules/1-1");
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	await waitFor(() => expect(button("Start firing").disabled).toBe(false));
	kiln.recovery = held;
	fireEvent.click(button("Start firing"));
	expect(
		await screen.findByRole("alertdialog", {
			name: "An interrupted firing is awaiting review",
		})
	).toBeDefined();
	expect(
		within(dialog()).getByText("“bisque” was interrupted by a reset", {
			exact: false,
		})
	).toBeDefined();
	expect(
		within(dialog()).queryByRole("button", { name: "Start firing" })
	).toBeNull();
	fireEvent.click(
		within(dialog()).getByRole("link", { name: "Review on Status" })
	);
	await screen.findByRole("heading", { name: "Interrupted firing" });
	expect(posts(kiln, "schedule")).toEqual([]);
});

test("a start refused because a firing awaits review says so", async () => {
	const kiln = fakeKiln([bisque]);
	renderApp("/schedules/1-1");
	await screen.findByRole("heading", { name: "Bisque", level: 1 });
	fireEvent.click(button("Start firing"));
	await screen.findByRole("alertdialog");
	await waitFor(() =>
		expect(dialogButton("Start firing").disabled).toBe(false)
	);
	kiln.beforeStart = () => {
		kiln.recovery = held;
	};
	fireEvent.click(dialogButton("Start firing"));
	await within(dialog()).findByText("The firing has changed");
	expect(
		await screen.findByText(
			"An interrupted firing is awaiting review. Resume or discard it on Status before starting another."
		)
	).toBeDefined();
	expect(posts(kiln, "schedule")).toHaveLength(1);
	expect(kiln.firing).toBeNull();
});

test("a discard the kiln couldn't record keeps the firing and can be retried", async () => {
	const { kiln } = await showInterrupted(held);
	kiln.endFailures = 1;
	fireEvent.click(button("Discard"));
	await screen.findByRole("alertdialog");
	fireEvent.click(dialogButton("Discard firing"));
	expect(
		await within(dialog()).findByText(
			"The kiln couldn't record the discard, so the firing is still awaiting review. Discard it again."
		)
	).toBeDefined();
	expect(kiln.recovery).toEqual(held);
	fireEvent.click(dialogButton("Discard firing"));
	expect(await screen.findByText("No schedule running")).toBeDefined();
	expect(posts(kiln, "schedule/cancel")).toHaveLength(2);
});

test("Stop is available while the first poll after resume is still pending", async () => {
	const { kiln } = await showInterrupted(held);
	fireEvent.click(button("Resume firing"));
	await screen.findByRole("alertdialog");
	const poll = Promise.withResolvers<Response>();
	kiln.fetch
		.mockResolvedValueOnce(Response.json({ status: "ok" }))
		.mockReturnValueOnce(poll.promise);
	fireEvent.click(dialogButton("Resume firing"));
	await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
	expect(kiln.fetch).toHaveBeenLastCalledWith("/kiln/state", expect.anything());
	expect(button("Stop firing").disabled).toBe(false);
	expect(screen.queryByText("Heater off")).toBeNull();
	poll.reject(new Error("offline"));
	await screen.findByText("Disconnected");
});

test("a second reset during the return ramp shows the scheduled hold target", async () => {
	await showInterrupted(
		recoveryOf({
			...eligible,
			recovery: {
				...held,
				checkpoint: { ...held.checkpoint, target_temperature: 900 },
			},
		})
	);
	fireEvent.click(button("Resume firing"));
	const review = await screen.findByRole("alertdialog");
	expect(review.textContent).toContain(
		"returns to the hold's target of 1000 °C"
	);
});

test("a failed discard cannot be retried against a new firing", async () => {
	const { client, kiln } = await showInterrupted(held);
	kiln.endFailures = 1;
	fireEvent.click(button("Discard"));
	await screen.findByRole("alertdialog");
	fireEvent.click(dialogButton("Discard firing"));
	await within(dialog()).findByText("Discard it again.", { exact: false });
	kiln.recovery = null;
	kiln.running = true;
	await act(() => client.refetchQueries());
	await within(dialog()).findByText("The firing has changed");
	expect(
		within(dialog()).queryByRole("button", { name: "Discard firing" })
	).toBeNull();
});

test.each([true, false])(
	"a start dialog that saw a recovery stays spent when running becomes %s",
	async (running) => {
		const kiln = fakeKiln([bisque]);
		const { client } = renderApp("/schedules/1-1");
		await screen.findByRole("heading", { name: "Bisque", level: 1 });
		kiln.recovery = held;
		fireEvent.click(button("Start firing"));
		await screen.findByRole("alertdialog", {
			name: "An interrupted firing is awaiting review",
		});
		kiln.recovery = null;
		kiln.running = running;
		await act(() => client.refetchQueries());
		await within(dialog()).findByText("The firing has changed");
		expect(dialogButton("Close").disabled).toBe(false);
	}
);
