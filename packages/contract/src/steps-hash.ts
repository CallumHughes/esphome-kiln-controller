// Mirror the firmware's uint32 arithmetic, mixing each whole value once.
export function stepsHash(steps: readonly (readonly number[])[]): number {
	if (steps.length === 0) {
		return 0;
	}
	let hash = 2_166_136_261;
	for (const step of steps) {
		for (const value of step) {
			// biome-ignore lint/suspicious/noBitwiseOperators: XOR the value and reinterpret the product as uint32.
			hash = Math.imul(hash ^ value, 16_777_619) >>> 0;
		}
	}
	return hash;
}
