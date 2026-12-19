import { CircleAlert, RotateCw, WifiOff } from "lucide-react";
import type { ChangeEvent, FormEvent, ReactNode } from "react";
import { useCallback, useId, useState } from "react";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "@/components/ui/alert";
import {
	AlertDialog,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ScheduleSummary, StepField } from "@/lib/schedule-library";
import {
	copyName,
	describeError,
	isDuplicateName,
	nameError,
	STEP_LIMITS,
	stepError,
	useCreateSchedule,
	useDeleteSchedule,
	useRenameSchedule,
	useScheduleLibrary,
} from "@/lib/schedule-library";

// Phone-sized touch targets, desktop-sized controls from `sm` up.
export const touch = "h-11 sm:h-9";

interface DialogProps {
	onOpenChange: (open: boolean) => void;
	open: boolean;
}

function RequestError({ error }: { error: unknown }) {
	if (!error || isDuplicateName(error)) {
		return null;
	}
	return (
		<Alert variant="destructive">
			<CircleAlert aria-hidden />
			<AlertDescription>{describeError(error)}</AlertDescription>
		</Alert>
	);
}

/** A failed read, with a retry. */
export function LoadError({
	error,
	pending,
	retry,
	stale,
	title,
}: {
	error: unknown;
	pending: boolean;
	retry: () => unknown;
	stale?: string;
	title: string;
}) {
	const onClick = useCallback(() => {
		retry();
	}, [retry]);
	return (
		<Alert variant="destructive">
			<WifiOff aria-hidden />
			<AlertTitle>{title}</AlertTitle>
			<AlertDescription>
				{describeError(error)}
				{stale ? ` ${stale}` : null}
			</AlertDescription>
			<AlertAction>
				<Button
					disabled={pending}
					onClick={onClick}
					size="sm"
					variant="outline"
				>
					<RotateCw aria-hidden data-icon="inline-start" />
					Retry
				</Button>
			</AlertAction>
		</Alert>
	);
}

/** A button or menu item that opens one of the schedule's dialogs. */
export function useActionHandler(
	action: ScheduleAction,
	onSelect: (action: ScheduleAction) => void
) {
	return useCallback(() => onSelect(action), [action, onSelect]);
}

// The kiln's refusal of a name in use, until the name is changed.
function kilnNameError(
	mutation: { error: unknown; variables?: { name: string } },
	name: string
) {
	return isDuplicateName(mutation.error) &&
		mutation.variables?.name === name.trim()
		? describeError(mutation.error)
		: undefined;
}

function NameField({
	error,
	label = "Name",
	onChange,
	value,
}: {
	error?: string;
	label?: string;
	onChange: (event: ChangeEvent<HTMLInputElement>) => void;
	value: string;
}) {
	const id = useId();
	return (
		<Field data-invalid={Boolean(error)}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Input
				aria-describedby={error ? `${id}-error` : undefined}
				aria-invalid={Boolean(error)}
				autoComplete="off"
				className={touch}
				enterKeyHint="done"
				id={id}
				name="name"
				onChange={onChange}
				value={value}
			/>
			<FieldError id={`${id}-error`}>{error}</FieldError>
		</Field>
	);
}

/** Name state shared by the create, rename and duplicate forms. */
function useNameInput(initial: string | (() => string)) {
	const [name, setName] = useState(initial);
	const onChange = useCallback(
		(event: ChangeEvent<HTMLInputElement>) => setName(event.target.value),
		[]
	);
	return [name, onChange] as const;
}

const STEP_FIELDS: { field: StepField; label: string; unit: string }[] = [
	{ field: "ramp", label: "Ramp", unit: "°C/h" },
	{ field: "target", label: "Target", unit: "°C" },
	{ field: "hold", label: "Hold", unit: "min" },
];

function StepInput({
	error,
	field,
	label,
	onChange,
	unit,
	value,
}: {
	error?: string;
	field: StepField;
	label: string;
	onChange: (event: ChangeEvent<HTMLInputElement>) => void;
	unit: string;
	value: string;
}) {
	const id = useId();
	const { min, max } = STEP_LIMITS[field];
	return (
		<Field data-invalid={Boolean(error)}>
			<FieldLabel htmlFor={id}>
				{label} ({unit})
			</FieldLabel>
			<Input
				aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
				aria-invalid={Boolean(error)}
				className={`${touch} tabular-nums`}
				id={id}
				inputMode="numeric"
				max={max}
				min={min}
				name={field}
				onChange={onChange}
				step={1}
				type="number"
				value={value}
			/>
			<FieldDescription id={`${id}-hint`}>
				{min}–{max}
			</FieldDescription>
			<FieldError id={`${id}-error`}>{error}</FieldError>
		</Field>
	);
}

function FormDialog({
	children,
	description,
	error,
	onOpenChange,
	onSubmit,
	open,
	pending,
	reading = false,
	submit,
	title,
}: DialogProps & {
	children: ReactNode;
	description: ReactNode;
	error: unknown;
	onSubmit: () => void;
	pending: boolean;
	reading?: boolean;
	submit: string;
	title: string;
}) {
	const writing = pending && !reading;
	const pendingLabel = reading ? "Checking…" : "Saving…";
	const label = pending ? pendingLabel : submit;
	const handleSubmit = useCallback(
		(event: FormEvent) => {
			event.preventDefault();
			if (!pending) {
				onSubmit();
			}
		},
		[onSubmit, pending]
	);
	return (
		<Dialog onOpenChange={writing ? undefined : onOpenChange} open={open}>
			<DialogContent
				className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
				showCloseButton={!writing}
			>
				<form className="grid min-w-0 gap-4" noValidate onSubmit={handleSubmit}>
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
						<DialogDescription className="wrap-anywhere">
							{description}
						</DialogDescription>
					</DialogHeader>
					<FieldGroup>{children}</FieldGroup>
					<RequestError error={error} />
					<DialogFooter>
						<DialogClose
							disabled={writing}
							render={<Button className={touch} variant="outline" />}
						>
							Cancel
						</DialogClose>
						<Button className={touch} disabled={pending} type="submit">
							{label}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

type StepValues = Record<StepField, string>;

/** A name and the first step. The multi-step editor arrives with #40. */
export function CreateScheduleDialog({
	onCreated,
	...props
}: DialogProps & { onCreated: (id: string) => void }) {
	const existing = useScheduleLibrary().data ?? [];
	const create = useCreateSchedule();
	const [name, onNameChange] = useNameInput("");
	const [step, setStep] = useState<StepValues>({
		ramp: "",
		target: "",
		hold: "0",
	});
	const onStepChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
		const { name: field, value } = event.target;
		setStep((current) => ({ ...current, [field]: value }));
	}, []);
	const [checked, setChecked] = useState(false);
	const errors = {
		name: nameError(name, existing) ?? kilnNameError(create, name),
		ramp: stepError("ramp", step.ramp),
		target: stepError("target", step.target),
		hold: stepError("hold", step.hold),
	};
	const invalid = Object.values(errors).some(Boolean);
	const { mutate } = create;
	const submit = useCallback(() => {
		setChecked(true);
		if (invalid) {
			return;
		}
		mutate(
			{
				name: name.trim(),
				schedule: [[Number(step.ramp), Number(step.target), Number(step.hold)]],
			},
			{ onSuccess: (saved) => onCreated(saved.id) }
		);
	}, [invalid, mutate, name, onCreated, step]);
	return (
		<FormDialog
			{...props}
			description="Saving stores the schedule on the kiln. It doesn't start a firing."
			error={create.error}
			onSubmit={submit}
			pending={create.isPending}
			submit="Save schedule"
			title="Create schedule"
		>
			<NameField
				error={checked ? errors.name : undefined}
				onChange={onNameChange}
				value={name}
			/>
			<FieldSet>
				<FieldLegend variant="label">Step 1</FieldLegend>
				<div className="grid gap-4 sm:grid-cols-3 sm:gap-3">
					{STEP_FIELDS.map(({ field, label, unit }) => (
						<StepInput
							error={checked ? errors[field] : undefined}
							field={field}
							key={field}
							label={label}
							onChange={onStepChange}
							unit={unit}
							value={step[field]}
						/>
					))}
				</div>
			</FieldSet>
		</FormDialog>
	);
}

// The forms below mount only while their dialog is open, so each opening
// starts from the schedule's current name.
function RenameForm({
	onOpenChange,
	open,
	schedule,
}: DialogProps & { schedule: ScheduleSummary }) {
	const existing = useScheduleLibrary().data ?? [];
	const rename = useRenameSchedule();
	const [name, onNameChange] = useNameInput(schedule.name);
	const [checked, setChecked] = useState(false);
	const error =
		nameError(name, existing, schedule.id) ?? kilnNameError(rename, name);
	const { mutate } = rename;
	const submit = useCallback(() => {
		setChecked(true);
		if (error) {
			return;
		}
		if (name.trim() === schedule.name) {
			onOpenChange(false);
			return;
		}
		mutate(
			{ id: schedule.id, revision: schedule.revision, name: name.trim() },
			{ onSuccess: () => onOpenChange(false) }
		);
	}, [error, mutate, name, onOpenChange, schedule]);
	return (
		<FormDialog
			description={`Choose a new name for “${schedule.name}”.`}
			error={rename.error}
			onOpenChange={onOpenChange}
			onSubmit={submit}
			open={open}
			pending={rename.isPending}
			reading={rename.isReading}
			submit="Rename"
			title="Rename schedule"
		>
			<NameField
				error={checked ? error : undefined}
				onChange={onNameChange}
				value={name}
			/>
		</FormDialog>
	);
}

function DuplicateForm({
	onDuplicated,
	onOpenChange,
	open,
	schedule,
}: DialogProps & {
	onDuplicated?: (id: string) => void;
	schedule: ScheduleSummary;
}) {
	const existing = useScheduleLibrary().data ?? [];
	const create = useCreateSchedule();
	const [name, onNameChange] = useNameInput(() =>
		copyName(schedule.name, existing)
	);
	const [checked, setChecked] = useState(false);
	const error = nameError(name, existing) ?? kilnNameError(create, name);
	const { mutate } = create;
	const submit = useCallback(() => {
		setChecked(true);
		if (error) {
			return;
		}
		mutate(
			{ name: name.trim(), copyOf: schedule.id, revision: schedule.revision },
			{
				onSuccess: (saved) => {
					onOpenChange(false);
					onDuplicated?.(saved.id);
				},
			}
		);
	}, [error, mutate, name, onDuplicated, onOpenChange, schedule]);
	return (
		<FormDialog
			description={`Save a copy of “${schedule.name}” with its steps.`}
			error={create.error}
			onOpenChange={onOpenChange}
			onSubmit={submit}
			open={open}
			pending={create.isPending}
			reading={create.isReading}
			submit="Duplicate"
			title="Duplicate schedule"
		>
			<NameField
				error={checked ? error : undefined}
				label="Name of copy"
				onChange={onNameChange}
				value={name}
			/>
		</FormDialog>
	);
}

function DeleteDialog({
	onDeleted,
	onOpenChange,
	open,
	schedule,
}: DialogProps & { onDeleted?: () => void; schedule: ScheduleSummary }) {
	const remove = useDeleteSchedule();
	const { mutate } = remove;
	const confirm = useCallback(
		() =>
			mutate(
				{ id: schedule.id, revision: schedule.revision },
				{
					onSuccess: () => {
						onOpenChange(false);
						onDeleted?.();
					},
				}
			),
		[mutate, onDeleted, onOpenChange, schedule.id, schedule.revision]
	);
	return (
		<AlertDialog
			onOpenChange={remove.isPending ? undefined : onOpenChange}
			open={open}
		>
			<AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
				<AlertDialogHeader className="min-w-0">
					<AlertDialogTitle className="wrap-anywhere">
						Delete “{schedule.name}”?
					</AlertDialogTitle>
					<AlertDialogDescription>
						This removes it from the kiln for every browser. You can't undo
						this.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<RequestError error={remove.error} />
				<AlertDialogFooter>
					<AlertDialogCancel className={touch} disabled={remove.isPending}>
						Cancel
					</AlertDialogCancel>
					<Button
						className={touch}
						disabled={remove.isPending}
						onClick={confirm}
						variant="destructive"
					>
						{remove.isPending ? "Deleting…" : "Delete schedule"}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

export type ScheduleAction = "rename" | "duplicate" | "delete";

/** The rename, duplicate and delete dialogs for one schedule. */
export function ScheduleActionDialogs({
	action,
	onClose,
	onDeleted,
	onDuplicated,
	schedule: initialSchedule,
}: {
	action: ScheduleAction;
	onClose: () => void;
	onDeleted?: () => void;
	onDuplicated?: (id: string) => void;
	schedule: ScheduleSummary;
}) {
	// Each opening gets a new snapshot. A refetch must never silently
	// change the name or revision that the user is acting on.
	const [schedule] = useState(initialSchedule);
	const onOpenChange = useCallback(
		(open: boolean) => {
			if (!open) {
				onClose();
			}
		},
		[onClose]
	);
	const props = { onOpenChange, open: true, schedule };
	if (action === "delete") {
		return <DeleteDialog {...props} onDeleted={onDeleted} />;
	}
	if (action === "duplicate") {
		return <DuplicateForm {...props} onDuplicated={onDuplicated} />;
	}
	return <RenameForm {...props} />;
}
