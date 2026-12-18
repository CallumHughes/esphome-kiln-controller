import { ERROR_REASONS } from "@esphome-kiln-controller/contract";
import { expect, test } from "../fixtures";

test("shows the kiln's reason when it rejects a schedule", async ({
	page,
	scheduleEditor,
}) => {
	await scheduleEditor.goto();
	await scheduleEditor.create("Too hot", [[100, 1500, 0]]);
	await scheduleEditor.upload();
	await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(
		ERROR_REASONS.target
	);
});
