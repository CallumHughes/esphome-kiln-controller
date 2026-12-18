// https://dev.to/danawoodman/svelte-quick-tip-connect-a-store-to-local-storage-4idi
import type {
	KilnState,
	ScheduleStep,
} from "@esphome-kiln-controller/contract";
import { writable } from "svelte/store";

// ramp °C/h, target °C, hold minutes. Steps saved in the editor can be
// [0, 0, 0] until filled in; the device only accepts the contract's limits.
export type Step = ScheduleStep;

// named list containing all steps of a schedule
export type Schedule = Step[];

// list containing all schedules
export type Schedules = Record<string, Schedule>;

export const stored_schedules = writable<Schedules>(
	JSON.parse(localStorage.getItem("schedules") || "{}")
);
stored_schedules.subscribe((value) => {
	localStorage.setItem("schedules", JSON.stringify(value));
});

// logs
export interface RecordConfig {
	detail: string;
	level: string;
	tag: string;
	type: string;
	when: string;
}
export const stored_logs = writable<RecordConfig[]>([]);

// current kiln state, from GET kiln/state
export type { KilnState } from "@esphome-kiln-controller/contract";
export const current_state = writable<KilnState>(JSON.parse("{}"));

export type ConnectionStatus = "pending" | "connected" | "error";
export const connection_status = writable<{
	status: ConnectionStatus;
	lastStatusCode: number | null;
}>({
	status: "pending",
	lastStatusCode: null,
});
