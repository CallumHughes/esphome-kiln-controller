import { FileSpreadsheet, Upload } from "lucide-react";
import type { ChangeEvent } from "react";
import { useCallback, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { parseScheduleCsv } from "@/lib/schedule-csv";
import type { DraftStep } from "@/lib/step-draft";
import { touch } from "./schedule-dialogs";

interface ImportProps {
	onImport: (steps: DraftStep[]) => void;
}

export function ScheduleImport({
	disabled,
	onImport,
}: ImportProps & { disabled: boolean }) {
	const [open, setOpen] = useState(false);
	const replaceSteps = useCallback(
		(steps: DraftStep[]) => {
			setOpen(false);
			onImport(steps);
		},
		[onImport]
	);
	return (
		<Dialog onOpenChange={setOpen} open={open}>
			<DialogTrigger
				className="sm:col-start-2 sm:row-span-2 sm:row-start-1"
				disabled={disabled}
				render={<Button className={touch} type="button" variant="outline" />}
			>
				<FileSpreadsheet aria-hidden data-icon="inline-start" />
				Import CSV
			</DialogTrigger>
			<DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Import CSV</DialogTitle>
					<DialogDescription>
						Paste one step per line or load a file. Use ramp (°C/h), target
						(°C), hold (min), in that order. The header is optional. Importing
						replaces all current steps and keeps the schedule name.
					</DialogDescription>
				</DialogHeader>
				<CsvInput onImport={replaceSteps} />
			</DialogContent>
		</Dialog>
	);
}

// Keep the text and any pending file read local to this opening of the dialog.
function CsvInput({ onImport }: ImportProps) {
	const picker = useRef<HTMLInputElement>(null);
	const id = useId();
	const [text, setText] = useState("");
	const [error, setError] = useState("");
	const [reading, setReading] = useState(false);
	const choose = useCallback(() => picker.current?.click(), []);
	const edit = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
		setText(event.target.value);
		setError("");
	}, []);
	const read = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.currentTarget.files?.[0];
		if (!file) {
			return;
		}
		event.currentTarget.value = "";
		setReading(true);
		setError("");
		try {
			setText(await file.text());
		} catch {
			setError(
				"Could not read the CSV file. Try another file or paste the steps."
			);
		} finally {
			setReading(false);
		}
	}, []);
	const apply = useCallback(() => {
		try {
			onImport(parseScheduleCsv(text));
		} catch (cause) {
			setError(
				cause instanceof Error ? cause.message : "Check the CSV format."
			);
		}
	}, [onImport, text]);
	return (
		<>
			<Field data-invalid={Boolean(error)}>
				<FieldLabel htmlFor={id}>CSV text</FieldLabel>
				<Textarea
					aria-describedby={error ? `${id}-error` : undefined}
					aria-invalid={Boolean(error)}
					className="h-40 resize-y font-mono"
					id={id}
					onChange={edit}
					placeholder={"ramp,target,hold\n100,600,15\n150,950,30"}
					readOnly={reading}
					spellCheck={false}
					value={text}
				/>
				<FieldError id={`${id}-error`}>{error}</FieldError>
				<input
					accept=".csv,text/csv"
					aria-label="Schedule CSV file"
					hidden
					onChange={read}
					ref={picker}
					type="file"
				/>
				<Button
					className={touch}
					disabled={reading}
					onClick={choose}
					type="button"
					variant="outline"
				>
					<Upload aria-hidden data-icon="inline-start" />
					{reading ? "Reading CSV…" : "Upload CSV file"}
				</Button>
			</Field>
			<DialogFooter>
				<DialogClose
					render={<Button className={touch} type="button" variant="outline" />}
				>
					Cancel
				</DialogClose>
				<Button
					className={touch}
					disabled={reading || !text.trim()}
					onClick={apply}
					type="button"
				>
					Import steps
				</Button>
			</DialogFooter>
		</>
	);
}
