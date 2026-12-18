<script lang="ts" module>
	// A start request survives navigation away from the editor.
	let pending_upload = $state<string | null>(null);
</script>

<script lang="ts">
	import type { ScheduleRequest } from "@esphome-kiln-controller/contract";
	import {
		Button,
		Col,
		Icon,
		Input,
		Modal,
		Row,
		Table,
		Tooltip,
	} from "@sveltestrap/sveltestrap";
	import { type PlotData, schedulePlot } from "../lib/schedule-plot";
	import { current_state, stored_schedules } from "../lib/stores";
	import uPlot from "../lib/u-plot.svelte";

	let selected_schedule: string = $state("");

	// schedule modal
	let new_schedule_name: string = $state("");
	let schedule_name_modal_open: boolean = $state(false);
	let schedule_name_model_action = "";
	let schedule_name_input = $state<HTMLInputElement>();

	$effect(() => {
		if (schedule_name_modal_open) {
			setTimeout(() => {
				schedule_name_input?.focus();
			}, 0);
		}
	});

	function toggleScheduleNameModalOpen(action: string) {
		schedule_name_modal_open = !schedule_name_modal_open;
		schedule_name_model_action = action;
	}
	function scheduleNameModal(e: Event) {
		if (e instanceof KeyboardEvent && e.key !== "Enter") {
			return;
		}
		switch (schedule_name_model_action) {
			case "add": {
				addSchedule(new_schedule_name);
				break;
			}
			case "copy": {
				copySchedule(selected_schedule, new_schedule_name);
				break;
			}
			case "move": {
				moveSchedule(selected_schedule, new_schedule_name);
				break;
			}
			default:
				break;
		}
		toggleScheduleNameModalOpen("");
	}

	// Schedule CRUD
	function addSchedule(schedule: string) {
		$stored_schedules[schedule] = [[0, 0, 0]];
		selected_schedule = schedule;
		new_schedule_name = "";
	}
	function deleteSchedule(schedule: string) {
		delete $stored_schedules[schedule];
		$stored_schedules = $stored_schedules;
		selected_schedule = "";
	}
	function copySchedule(schedule: string, new_name: string) {
		// https://stackoverflow.com/a/61498717
		$stored_schedules[new_name] = JSON.parse(
			JSON.stringify($stored_schedules[schedule])
		);
		selected_schedule = new_name;
		new_schedule_name = "";
	}
	function moveSchedule(schedule: string, new_name: string) {
		copySchedule(schedule, new_name);
		deleteSchedule(schedule);
		selected_schedule = new_name;
	}

	// upload selected schedule to the Kiln
	let upload_modal_open = $state(false);
	let upload_error = $state("");
	function toggleUploadModalOpen() {
		if (pending_upload !== null) {
			return;
		}
		upload_error = "";
		upload_modal_open = !upload_modal_open;
	}
	async function uploadSchedule() {
		if (pending_upload !== null || !upload_modal_open || upload_error) {
			return;
		}
		pending_upload = selected_schedule;
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), 10_000);
		try {
			const response = await fetch(
				import.meta.env.VITE_KILN_URL + "kiln/schedule",
				{
					method: "POST",
					signal: controller.signal,
					body: JSON.stringify({
						name: selected_schedule,
						schedule: $stored_schedules[selected_schedule],
					} satisfies ScheduleRequest),
					headers: { "Content-Type": "application/json" },
				}
			);
			if (response.ok) {
				upload_modal_open = false;
				return;
			}
			const error = await response.json();
			upload_error =
				typeof error?.reason === "string" ? error.reason : "Schedule rejected";
		} catch {
			upload_error =
				"Could not confirm whether the schedule started. Check Status before retrying.";
		} finally {
			clearTimeout(timeout);
			pending_upload = null;
		}
	}

	// Step CRUD
	function addStep() {
		$stored_schedules[selected_schedule].push([0, 0, 0]);
		$stored_schedules = $stored_schedules;
	}
	function deleteStep(index: number) {
		$stored_schedules[selected_schedule].splice(index, 1);
		$stored_schedules = $stored_schedules;
	}

	// accessible names for a step's inputs, in step order
	const STEP_FIELDS = ["ramp", "target", "hold"];

	// uplot
	let data = $state<PlotData>();
	let total_time_label: string = $state("");

	function redraw() {
		if (selected_schedule) {
			// null until the sensor has a reading
			const temperature = $current_state.temperature ?? 0;
			const start_temp = temperature > 0 ? Math.round(temperature) : 0;
			const steps = $stored_schedules[selected_schedule].filter((step) =>
				step.some(Boolean)
			);
			const { data: points, durationSeconds: total_seconds } = schedulePlot(
				steps,
				Date.now() / 1000,
				start_temp
			);
			data = points;

			const hours = Math.floor(total_seconds / 3600);
			const minutes = Math.round((total_seconds % 3600) / 60);
			const time = hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
			total_time_label =
				start_temp > 0 ? `${time} (from current temperature)` : time;
		}
	}
	// Redraw graph when dependencies change
	$effect(redraw);
</script>

<div class="input-group mb-4 px-2">
	<Input name="scheduleSelect" type="select" bind:value={selected_schedule}>
		<option disabled hidden selected value="">Select a schedule</option>
		{#each Object.entries($stored_schedules) as [name, schedule]}
			<option value={name}>{name}</option>
		{/each}
	</Input>
	<Button
		aria-label="Create schedule"
		color="success"
		id="btn-create"
		on:click={() => toggleScheduleNameModalOpen("add")}
		><Icon name="plus-lg" /></Button
	>
	<Tooltip placement="bottom" target="btn-create"> Create </Tooltip>
</div>

<Modal
	body
	header="Schedule name"
	isOpen={schedule_name_modal_open}
	toggle={() => toggleScheduleNameModalOpen("")}
>
	<div class="input-group">
		<Input
			class="no-focus-outline"
			name="scheduleName"
			on:keydown={(e) => scheduleNameModal(e)}
			placeholder="Schedule name"
			required
			bind:inner={schedule_name_input}
			bind:value={new_schedule_name}
		/>
		<Button
			aria-label="Save schedule name"
			color="primary"
			on:click={(e) => scheduleNameModal(e)}
			><Icon name="send" /></Button
		>
	</div>
</Modal>

{#if selected_schedule}
	<span class="h2 ps-2">{selected_schedule}</span>
	<Button
		class="float-end me-2"
		color="danger"
		id="btn-delete"
		on:click={() => deleteSchedule(selected_schedule)}
		><Icon name="trash" /></Button
	>
	<Tooltip placement="bottom" target="btn-delete"> Delete </Tooltip>
	<Button
		class="float-end me-1"
		id="btn-edit"
		on:click={() => toggleScheduleNameModalOpen("move")}
		><Icon name="pencil" /></Button
	>
	<Tooltip placement="bottom" target="btn-edit"> Change name </Tooltip>
	<!--copy icon seems missing in sveltestrap -->
	<Button
		class="float-end me-1"
		id="btn-copy"
		on:click={() => toggleScheduleNameModalOpen("copy")}
		><Icon name="subtract" /></Button
	>
	<Tooltip placement="bottom" target="btn-copy"> Copy </Tooltip>
	<Button
		aria-label="Upload schedule"
		class="float-end me-1"
		color="warning"
		disabled={pending_upload !== null}
		id="btn-upload"
		on:click={() => toggleUploadModalOpen()}
		><Icon name="upload" /></Button
	>
	<Tooltip placement="bottom" target="btn-upload"> Upload </Tooltip>

	<Modal
		body
		header={pending_upload === null
			? "Confirm upload schedule"
			: "Uploading schedule"}
		isOpen={upload_modal_open}
		toggle={pending_upload === null ? toggleUploadModalOpen : undefined}
	>
		{#if pending_upload !== null}
			<div role="status">
				Waiting for the kiln to confirm <code>{pending_upload}</code>…
			</div>
			<a href="#/status">View Status</a>
		{:else if upload_error}
			<div class="alert alert-danger" role="alert">{upload_error}</div>
			<Button on:click={toggleUploadModalOpen}>Close</Button>
		{:else}
			Are you sure you want to start schedule
			<code>{selected_schedule}</code> on the kiln?
			<Row class="mt-4">
				<Col>
					<Button color="danger" on:click={() => toggleUploadModalOpen()}
						>Cancel</Button
					>
					<Button
						class="float-end"
						color="success"
						on:click={() => uploadSchedule()}
						>Confirm</Button
					>
				</Col>
			</Row>
		{/if}
	</Modal>

	{@const SvelteComponent = uPlot}
	<SvelteComponent {data} />
	<span class="ps-2">Total firing time: {total_time_label}</span><br>

	<Table class="mt-4">
		<thead>
			<tr>
				<th>Step</th>
				<th>Ramp in °C/h</th>
				<th>Target °C</th>
				<th colspan="2">Hold in minutes</th>
			</tr>
		</thead>
		<tbody>
			{#each $stored_schedules[selected_schedule] as schedule, index}
				<tr>
					<th scope="row">{index}</th>
					{#each schedule as step, i}
						<td>
							<Input
								aria-label={`Step ${index} ${STEP_FIELDS[i]}`}
								required
								type="number"
								bind:value={$stored_schedules[selected_schedule][index][i]}
							/>
						</td>
					{/each}
					<td>
						<Button
							aria-label={`Delete step ${index}`}
							class="float-end"
							color="danger"
							on:click={() => deleteStep(index)}
							outline
							><Icon name="trash" /></Button
						>
					</td>
				</tr>
			{/each}
			<tr>
				<td colspan="5">
					<Button
						aria-label="New step"
						block
						id="btn-add-step"
						on:click={() => addStep()}
						outline
						><Icon name="plus-lg" /></Button
					>
					<Tooltip placement="bottom" target="btn-add-step"> New step </Tooltip>
				</td>
			</tr>
		</tbody>
	</Table>
{/if}
<!-- <div bind:this={plotContainer}></div> -->
