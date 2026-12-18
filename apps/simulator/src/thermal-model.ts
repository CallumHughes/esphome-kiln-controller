// First-order thermal model of the kiln: the same one as ThermalModel in
// firmware/test/support/harness.h, in 32-bit floats like the C++.
//
// A kiln with a 15 s slow-PWM heater, simplified to a bang-bang element: full
// power below the target, off at or above it. Heat flows in from the element
// and out to the room, each with a first-order time constant.
const f32 = Math.fround;

export interface ThermalModelOptions {
	// °C
	ambient?: number;
	// temperature the element would drive the kiln to, given time
	elementLimit?: number;
	// seconds for the kiln to cover ~63% of the gap to where it's heading
	tau?: number;
}

export class ThermalModel {
	readonly ambient: number;
	readonly elementLimit: number;
	readonly tau: number;

	constructor({
		ambient = 20,
		elementLimit = 1600,
		tau = 3600,
	}: ThermalModelOptions = {}) {
		this.ambient = f32(ambient);
		this.elementLimit = f32(elementLimit);
		this.tau = f32(tau);
	}

	// Temperature dt seconds on. `heating` false means the element is off
	// (climate mode OFF), whatever the target.
	step(temperature: number, target: number, heating = true, dt = 1): number {
		const heading =
			heating && temperature < target ? this.elementLimit : this.ambient;
		return f32(
			temperature + f32(f32(f32(heading - temperature) * f32(dt)) / this.tau),
		);
	}
}
