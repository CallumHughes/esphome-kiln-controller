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
import { type PlotData, schedulePlot } from "../lib/schedule-plot";
import { connection_status, current_state, stored_logs } from "../lib/stores";
import uPlot from "../lib/uPlot.svelte";

let upload_modal_open = $state(false);
const toggleUploadModalOpen = () => (upload_modal_open = !upload_modal_open);

// Stop current schedule
let stop_modal_open = $state(false);
const toggleStopModalOpen = () => (stop_modal_open = !stop_modal_open);
async function stopSchedule() {
	const response = await fetch(
		import.meta.env.VITE_KILN_URL + "kiln/schedule/cancel",
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
		},
	);
	toggleStopModalOpen();
	if (!response.ok) {
		console.log(response);
	}
}

// uplot
let data = $state<PlotData>();

function redraw() {
	if ($current_state.running && $current_state.started_at > 0) {
		data = schedulePlot(
			$current_state.schedule.steps,
			$current_state.started_at,
			$current_state.start_temperature,
		).data;
	}
}
// Redraw graph when dependencies change
$effect(redraw);
</script>

<style lang=css>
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
  line-height: 1;
  font-size: 0.8rem;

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
    color: red;
    font-weight: bold;
  }
}
</style>

<Row>
  <Col md="6">
    <div class="ps-2">
    <Modal body header="Confirm stop schedule" isOpen={stop_modal_open} toggle={toggleStopModalOpen}>
      Are you sure you want to stop the running <code>{$current_state.schedule.name}</code> schedule on the kiln?
      <Row class="mt-4">
      <Col>
        <Button color="danger" on:click={() => toggleStopModalOpen()}>Cancel</Button>
        <Button class="float-end" color="success" on:click={() => stopSchedule()}>Confirm</Button>
      </Col>
      </Row>
    </Modal>

    <!-- https://github.com/esphome/esphome-webserver/blob/86108e055a819b9ce655181f72988fa535dd12c7/packages/v3/src/esp-app.ts#L152 -->
    <Modal body header="Firmware upload" isOpen={upload_modal_open} toggle={toggleUploadModalOpen}>
      <form
        method="POST"
        action={import.meta.env.VITE_KILN_URL + "update"}
        enctype="multipart/form-data"
      >
      <Input type="file" name="file" accept="application/octet-stream"/>
      <Row class="mt-4">
      <Col>
        <Button on:click={() => toggleUploadModalOpen()}>Cancel</Button>
        <Button class="float-end" color="danger" type="submit">Confirm</Button>
      </Col>
      </Row>
      </form>
    </Modal>

    {#if $connection_status.status === 'error'}
      <span class="h2">Connection error</span><br>
      <span class="text-muted">Could not reach the kiln at {import.meta.env.VITE_KILN_URL}</span>
    {:else if Object.keys($current_state).length === 0}
      <span class="h2">Connecting...</span><br>
    {:else if $current_state.schedule.name !== ""}
      <Button id="btn-stop-schedule" class="float-end me-1" color="danger" on:click={() => toggleStopModalOpen()}><Icon name="stop" /></Button>
      <Tooltip target="btn-stop-schedule" placement="bottom">
        Stop schedule
      </Tooltip>
      <span class="h2">{$current_state.schedule.name}</span><br>

      {#if $current_state.started_at > 0}
        {@const SvelteComponent = uPlot}
        <SvelteComponent
          {data}
          progressMarker={{
            x: Date.now() / 1000,
            y: $current_state.target_temperature,
            active: $current_state.running,
          }}
        />
      {:else}
        <p class="text-muted">Graph unavailable — NTP had not synced when this schedule started.</p>
      {/if}

      Current temperature: {$current_state.temperature === null ? 'sensor not ready' : Math.round($current_state.temperature)}<br>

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
            <tr class={index === $current_state.step ? 'table-active' : ''}>
              <th scope="row">{index}</th>
              {#each schedule as step}
                <td>{step}</td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </Table>
    {:else}
      <Button id="btn-upload-firmware" class="float-end me-1" color="warning" on:click={() => toggleUploadModalOpen()}><Icon name="wrench" /></Button>
      <Tooltip target="btn-upload-firmware" placement="bottom">
        Upload firmware
      </Tooltip>
      <span class="h2">No schedule running</span><br>
      Current temperature: {$current_state.temperature === null ? 'sensor not ready' : Math.round($current_state.temperature)}<br>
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
