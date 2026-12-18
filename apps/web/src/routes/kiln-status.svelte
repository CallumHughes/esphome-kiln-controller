<script lang="ts">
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
	import { onMount } from "svelte";
	import { schedulePlot } from "../lib/schedule-plot";
	import { connection_status, current_state, stored_logs } from "../lib/stores";
	import uPlot from "../lib/u-plot.svelte";

	let upload_modal_open = $state(false);
	const toggleUploadModalOpen = () => {
		upload_modal_open = !upload_modal_open;
	};

	// Stop current schedule
	let stop_modal_open = $state(false);
	const toggleStopModalOpen = () => {
		stop_modal_open = !stop_modal_open;
	};
	async function stopSchedule() {
		const response = await fetch(
			import.meta.env.VITE_KILN_URL + "kiln/schedule/cancel",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
			}
		);
		toggleStopModalOpen();
		if (!response.ok) {
			console.log(response);
		}
	}

	const plot = $derived(
		$current_state.running && $current_state.started_at > 0
			? schedulePlot(
					$current_state.schedule.steps,
					$current_state.started_at,
					$current_state.start_temperature
				)
			: undefined
	);

	// The ETA can pass between polls or while a 304 keeps the same state.
	let now = $state(Date.now());
	onMount(() => {
		const timer = setInterval(() => {
			now = Date.now();
		}, 1000);
		return () => clearInterval(timer);
	});
</script>

<style lang="css">
	.logs-container {
		@media (min-width: 768px) {
			max-height: calc(100vh - 120px);
			overflow-y: auto;
		}

		& thead {
			position: sticky;
			top: 0;
			background: var(--bs-body-bg);
		}
	}

	tbody {
		font-size: 0.8rem;
		line-height: 1;

		/* https://github.com/esphome/esphome-webserver/blob/main/v2/esp-log.ts#L105 */
		/* TODO: not readable in light mode */
		& .v {
			color: #888888;
		}
		& .d {
			color: #00dddd;
		}
		& .c {
			color: magenta;
		}
		& .i {
			color: limegreen;
		}
		& .w {
			color: yellow;
		}
		& .e {
			font-weight: bold;
			color: red;
		}
	}
</style>

<Row>
	<Col md="6">
		<div class="ps-2">
			<Modal
				body
				header="Confirm stop schedule"
				isOpen={stop_modal_open}
				toggle={toggleStopModalOpen}
			>
				Are you sure you want to stop the running
				<code>{$current_state.schedule.name}</code> schedule on the kiln?
				<Row class="mt-4">
					<Col>
						<Button color="danger" on:click={() => toggleStopModalOpen()}
							>Cancel</Button
						>
						<Button
							class="float-end"
							color="success"
							on:click={() => stopSchedule()}
							>Confirm</Button
						>
					</Col>
				</Row>
			</Modal>

			<!-- https://github.com/esphome/esphome-webserver/blob/86108e055a819b9ce655181f72988fa535dd12c7/packages/v3/src/esp-app.ts#L152 -->
			<Modal
				body
				header="Firmware upload"
				isOpen={upload_modal_open}
				toggle={toggleUploadModalOpen}
			>
				<form
					action={import.meta.env.VITE_KILN_URL + "update"}
					enctype="multipart/form-data"
					method="POST"
				>
					<Input accept="application/octet-stream" name="file" type="file" />
					<Row class="mt-4">
						<Col>
							<Button on:click={() => toggleUploadModalOpen()}>Cancel</Button>
							<Button class="float-end" color="danger" type="submit"
								>Confirm</Button
							>
						</Col>
					</Row>
				</form>
			</Modal>

			{#if $connection_status.status === "error"}
				<span class="h2">Connection error</span><br>
				<span class="text-muted"
					>Could not reach the kiln at {import.meta.env.VITE_KILN_URL}</span
				>
			{:else if Object.keys($current_state).length === 0}
				<span class="h2">Connecting...</span><br>
			{:else if $current_state.schedule.name !== ""}
				{@const finished =
					$current_state.step === $current_state.schedule.steps.length}
				<Button
					aria-label="Stop schedule"
					class="float-end me-1"
					color="danger"
					id="btn-stop-schedule"
					on:click={() => toggleStopModalOpen()}
					><Icon name="stop" /></Button
				>
				<Tooltip placement="bottom" target="btn-stop-schedule">
					Stop schedule
				</Tooltip>
				<span class="h2">{$current_state.schedule.name}</span><br>

				{#if finished}
					<span>Finished</span><br>
				{:else}
					<span
						>{$current_state.step} of
						{$current_state.schedule.steps.length} steps completed</span
					><br>
				{/if}
				{#if plot}
					{@const eta = new Date(
						($current_state.started_at + plot.durationSeconds) * 1000
					)}
					{@const SvelteComponent = uPlot}
					{#if !finished}
						{#if now >= eta.getTime()}
							<span>Firing is taking longer than estimated.</span><br>
						{:else}
							Estimated finish:
							<time datetime={eta.toISOString()}
								>{eta.toLocaleString()}</time
							><br>
						{/if}
					{/if}
					<SvelteComponent
						data={plot.data}
						progressMarker={{
							x: Date.now() / 1000,
							y: $current_state.target_temperature,
							active: !finished,
						}}
					/>
				{:else}
					<p class="text-muted">
						Graph unavailable — NTP had not synced when this schedule started.
					</p>
				{/if}

				Current temperature:
				{$current_state.temperature === null
					? "sensor not ready"
					: Math.round($current_state.temperature)}<br>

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
						{#each $current_state.schedule.steps as schedule, index}
							<tr class={index === $current_state.step ? "table-active" : ""}>
								<th scope="row">{index}</th>
								{#each schedule as step}
									<td>{step}</td>
								{/each}
							</tr>
						{/each}
					</tbody>
				</Table>
			{:else}
				<Button
					class="float-end me-1"
					color="warning"
					id="btn-upload-firmware"
					on:click={() => toggleUploadModalOpen()}
					><Icon name="wrench" /></Button
				>
				<Tooltip placement="bottom" target="btn-upload-firmware">
					Upload firmware
				</Tooltip>
				<span class="h2">No schedule running</span><br>
				Current temperature:
				{$current_state.temperature === null
					? "sensor not ready"
					: Math.round($current_state.temperature)}<br>
			{/if}
		</div>
	</Col>
	<Col md="6">
		<div class="logs-container">
			<Table borderless size="sm">
				<thead>
					<tr>
						<th>Time</th>
						<th>Level</th>
						<th>Tag</th>
						<th>Message</th>
					</tr>
				</thead>
				<tbody>
					{#each $stored_logs as log}
						<tr>
							<td class="{log.type} font-monospace">{log.when}</td>
							<td class="{log.type} font-monospace">{log.level}</td>
							<td class="{log.type} font-monospace">{log.type}</td>
							<td class="{log.type} font-monospace">{log.detail}</td>
						</tr>
					{/each}
				</tbody>
			</Table>
		</div>
	</Col>
</Row>
