import type { ScheduleStep } from "@esphome-kiln-controller/contract";
import {
	ArrowDown,
	ArrowLeft,
	ArrowUp,
	CircleAlert,
	Plus,
	Trash2,
} from "lucide-react";
import type {
	ChangeEvent,
	CSSProperties,
	FocusEvent,
	FormEvent,
	MouseEvent,
	ReactNode,
	RefObject,
} from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldLabel,
	FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { advanceOnEnter, focusById, stopWheelStepping } from "@/lib/form-focus";
import type { StepField } from "@/lib/schedule-library";
import {
	isDuplicateName,
	LIBRARY_LIMITS,
	STEP_LIMITS,
	useCreateSchedule,
	useScheduleLibrary,
} from "@/lib/schedule-library";
import type { DraftErrors, DraftStep, StepErrors } from "@/lib/step-draft";
import {
	addStep,
	blankStep,
	canAdd,
	canRemove,
	draftErrors,
	isDirty,
	moveStep,
	removeStep,
	STEP_FIELDS,
	toSchedule,
	updateStep,
} from "@/lib/step-draft";
import {
	kilnNameError,
	NameField,
	RequestError,
	touch,
} from "./schedule-dialogs";
import { ScheduleImport } from "./schedule-import";
import { stepCount } from "./schedules";
import { useUnsavedChanges } from "./unsaved-changes";

const FIELD_TEXT: Record<StepField, { label: string; unit: string }> = {
	ramp: { label: "Ramp", unit: "°C/h" },
	target: { label: "Target", unit: "°C" },
	hold: { label: "Hold", unit: "min" },
};

const iconButton = "size-11 sm:size-9";

interface SaveInput {
	name: string;
	schedule: ScheduleStep[];
}

interface EditorMutation {
	error: unknown;
	isPending: boolean;
	variables?: { name: string };
}

// Number inputs blank out imported text that isn't an HTML floating-point number.
const INPUT_NUMBER = /^-?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$/u;

function StepInput({
	error,
	field,
	id,
	number,
	onBlur,
	onChange,
	value,
}: {
	error?: string;
	field: StepField;
	id: string;
	number: number;
	onBlur: (event: FocusEvent<HTMLInputElement>) => void;
	onChange: (event: ChangeEvent<HTMLInputElement>) => void;
	value: string;
}) {
	const { min, max } = STEP_LIMITS[field];
	const invalidText =
		error &&
		value &&
		!(INPUT_NUMBER.test(value) && Number.isFinite(Number(value)));
	const message = invalidText ? `“${value}” is invalid. ${error}` : error;
	const { label, unit } = FIELD_TEXT[field];
	return (
		<Field className="min-w-0 gap-1.5" data-invalid={Boolean(error)}>
			<FieldLabel className="wrap-break-word" htmlFor={id}>
				<span className="sr-only">Step {number} </span>
				{label} ({unit})
			</FieldLabel>
			<Input
				aria-describedby={error ? `${id}-hint ${id}-error` : `${id}-hint`}
				aria-invalid={Boolean(error)}
				autoComplete="off"
				className={`${touch} tabular-nums`}
				data-advance
				data-field={field}
				enterKeyHint="next"
				id={id}
				inputMode="numeric"
				max={max}
				min={min}
				name={field}
				onBlur={onBlur}
				onChange={onChange}
				onKeyDown={advanceOnEnter}
				onWheel={stopWheelStepping}
				step={1}
				type="number"
				value={invalidText ? "" : value}
			/>
			<FieldDescription className="text-xs" id={`${id}-hint`}>
				{min}–{max}
			</FieldDescription>
			<FieldError className="text-xs wrap-anywhere" id={`${id}-error`}>
				{message}
			</FieldError>
		</Field>
	);
}

function StepActionButton({
	children,
	delta = 0,
	disabled,
	id,
	index,
	label,
	onPress,
	variant = "ghost",
}: {
	children: ReactNode;
	delta?: number;
	disabled: boolean;
	id: string;
	index: number;
	label: string;
	onPress: (index: number, delta: number) => void;
	variant?: "ghost" | "destructive";
}) {
	const onClick = useCallback(
		() => onPress(index, delta),
		[delta, index, onPress]
	);
	return (
		<Button
			aria-label={label}
			className={iconButton}
			disabled={disabled}
			id={id}
			onClick={onClick}
			size="icon"
			type="button"
			variant={variant}
		>
			{children}
		</Button>
	);
}

function StepCard({
	count,
	errors,
	idPrefix,
	index,
	onBlur,
	onChange,
	onMove,
	onRemove,
	removable,
	step,
}: {
	count: number;
	errors: StepErrors;
	idPrefix: string;
	index: number;
	onBlur: (event: FocusEvent<HTMLInputElement>) => void;
	onChange: (key: string, field: StepField, value: string) => void;
	onMove: (index: number, delta: number) => void;
	onRemove: (index: number) => void;
	removable: boolean;
	step: DraftStep;
}) {
	const number = index + 1;
	const base = `${idPrefix}-${step.key}`;
	const handleChange = useCallback(
		(event: ChangeEvent<HTMLInputElement>) =>
			onChange(step.key, event.target.name as StepField, event.target.value),
		[onChange, step.key]
	);
	return (
		<li className="bg-card rounded-xl border p-3 sm:p-4">
			<fieldset aria-labelledby={`${base}-heading`} className="grid gap-3">
				<div className="flex items-center justify-between gap-2">
					<h3
						className="font-medium outline-none"
						id={`${base}-heading`}
						tabIndex={-1}
					>
						Step {number}
					</h3>
					<div className="-my-1 -mr-1 flex gap-1">
						<StepActionButton
							delta={-1}
							disabled={index === 0}
							id={`${base}-up`}
							index={index}
							label={`Move step ${number} up`}
							onPress={onMove}
						>
							<ArrowUp aria-hidden />
						</StepActionButton>
						<StepActionButton
							delta={1}
							disabled={index === count - 1}
							id={`${base}-down`}
							index={index}
							label={`Move step ${number} down`}
							onPress={onMove}
						>
							<ArrowDown aria-hidden />
						</StepActionButton>
						<StepActionButton
							disabled={!removable}
							id={`${base}-remove`}
							index={index}
							label={`Remove step ${number}`}
							onPress={onRemove}
							variant="destructive"
						>
							<Trash2 aria-hidden />
						</StepActionButton>
					</div>
				</div>
				<div className="grid grid-cols-3 items-start gap-2 sm:gap-3">
					{STEP_FIELDS.map((field) => (
						<StepInput
							error={errors[field]}
							field={field}
							id={`${base}-${field}`}
							key={field}
							number={number}
							onBlur={onBlur}
							onChange={handleChange}
							value={step[field]}
						/>
					))}
				</div>
			</fieldset>
		</li>
	);
}

/** The id of the first input with an error, in the order of the form. */
function firstInvalid(
	idPrefix: string,
	nameMessage: string | undefined,
	steps: readonly DraftStep[],
	errors: DraftErrors
) {
	if (nameMessage) {
		return `${idPrefix}-name`;
	}
	for (const step of steps) {
		const field = STEP_FIELDS.find((each) => errors.steps[step.key]?.[each]);
		if (field) {
			return `${idPrefix}-${step.key}-${field}`;
		}
	}
}

/**
 * Pressing a Save bar button leaves focus where it is. Moving it off a field
 * would pin the bar to the bottom of the screen mid-tap, and the tap would
 * miss. Keyboard presses aren't affected.
 */
const keepFocus = (event: MouseEvent) => event.preventDefault();

function CancelButton({
	disabled,
	onDiscard,
}: {
	disabled: boolean;
	onDiscard?: () => void;
}) {
	const className = `${touch} flex-1 sm:flex-none`;
	if (!(onDiscard || disabled)) {
		return (
			<Link
				className={buttonVariants({ variant: "outline", className })}
				onMouseDown={keepFocus}
				to="/"
			>
				Cancel
			</Link>
		);
	}
	return (
		<Button
			className={className}
			disabled={disabled}
			onClick={onDiscard}
			onMouseDown={keepFocus}
			type="button"
			variant="outline"
		>
			{onDiscard ? "Discard changes" : "Cancel"}
		</Button>
	);
}

/**
 * The name and steps of a schedule, for both creating and viewing one: a
 * saved schedule's page is this form. The draft is set once from
 * `initialName` and `initialSteps`, so a refetch or a failed save never
 * replaces what the user typed. Remount it (with a new key) to load another
 * revision.
 */
/** The element's rendered height in pixels, kept up to date while shown. */
function useHeight(ref: RefObject<HTMLElement | null>, shown: boolean) {
	const [height, setHeight] = useState(0);
	useEffect(() => {
		const element = ref.current;
		if (!(shown && element)) {
			setHeight(0);
			return;
		}
		const observer = new ResizeObserver(() =>
			setHeight(element.getBoundingClientRect().height)
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [ref, shown]);
	return height;
}

export function ScheduleEditor({
	alert,
	initialName,
	initialSteps,
	loadingLatest = false,
	mode,
	mutation,
	onDirtyChange,
	onSave,
	ownId,
	saveDisabled = false,
	submitLabel,
}: {
	/** Shown instead of the generic request error, such as a stale revision. */
	alert?: ReactNode;
	initialName: string;
	initialSteps: () => DraftStep[];
	loadingLatest?: boolean;
	/**
	 * "create" always shows Cancel and Save. "edit" shows Discard and Save
	 * only once something has changed.
	 */
	mode: "create" | "edit";
	mutation: EditorMutation;
	onDirtyChange: (dirty: boolean) => void;
	onSave: (input: SaveInput) => void;
	ownId?: string;
	saveDisabled?: boolean;
	submitLabel: string;
}) {
	const idPrefix = useId();
	const existing = useScheduleLibrary().data ?? [];
	const [initial] = useState(() => ({
		name: initialName,
		steps: initialSteps(),
	}));
	const [name, setName] = useState(initial.name);
	const onNameChange = useCallback(
		(event: ChangeEvent<HTMLInputElement>) => setName(event.target.value),
		[]
	);
	const [steps, setSteps] = useState(initial.steps);
	const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
	const [checked, setChecked] = useState(false);
	const [announcement, setAnnouncement] = useState("");
	const focusNext = useRef<string | null>(null);

	const dirty = isDirty(initial, { name, steps });
	useEffect(() => {
		onDirtyChange(dirty);
	}, [dirty, onDirtyChange]);
	const errors = draftErrors(name, steps, existing, ownId);
	const nameMessage = errors.name ?? kilnNameError(mutation, name);
	const pending = mutation.isPending || loadingLatest;

	useEffect(() => {
		const id = focusNext.current;
		if (id) {
			focusNext.current = null;
			focusById(id);
		}
	});

	const shown = (id: string) => checked || touched.has(id);
	const markTouched = useCallback((event: FocusEvent<HTMLInputElement>) => {
		const { id } = event.target;
		setTouched((current) =>
			current.has(id) ? current : new Set(current).add(id)
		);
	}, []);

	const onStepChange = useCallback(
		(key: string, field: StepField, value: string) =>
			setSteps((current) => updateStep(current, key, field, value)),
		[]
	);

	const onImport = useCallback(
		(next: DraftStep[]) => {
			setSteps(next);
			setTouched((current) => {
				const ids = new Set(
					next.flatMap((step) =>
						STEP_FIELDS.map((field) => `${idPrefix}-${step.key}-${field}`)
					)
				);
				const nameField = `${idPrefix}-name`;
				if (current.has(nameField)) {
					ids.add(nameField);
				}
				return ids;
			});
			setAnnouncement(
				`Imported ${stepCount(next.length)}. Review before saving.`
			);
			focusNext.current = `${idPrefix}-steps`;
		},
		[idPrefix]
	);

	const onAdd = useCallback(() => {
		const next = addStep(steps);
		const added = next.at(-1);
		if (!added || next.length === steps.length) {
			return;
		}
		focusNext.current = `${idPrefix}-${added.key}-ramp`;
		setSteps(next);
		setAnnouncement(`Step ${next.length} added.`);
	}, [idPrefix, steps]);

	const onRemove = useCallback(
		(index: number) => {
			const next = removeStep(steps, index);
			if (next.length === steps.length) {
				return;
			}
			const following = next[index];
			focusNext.current = following
				? `${idPrefix}-${following.key}-heading`
				: `${idPrefix}-add`;
			setSteps(next);
			setAnnouncement(`Step ${index + 1} removed.`);
		},
		[idPrefix, steps]
	);

	const onMove = useCallback(
		(index: number, delta: number) => {
			const step = steps[index];
			const to = index + delta;
			if (!step || to < 0 || to >= steps.length) {
				return;
			}
			const atEdge = to === 0 || to === steps.length - 1;
			const same = delta < 0 ? "up" : "down";
			const opposite = delta < 0 ? "down" : "up";
			focusNext.current = `${idPrefix}-${step.key}-${atEdge ? opposite : same}`;
			setSteps(moveStep(steps, index, delta));
			setAnnouncement(`Step ${index + 1} moved to position ${to + 1}.`);
		},
		[idPrefix, steps]
	);

	const nameId = `${idPrefix}-name`;
	const feedback = useRef<HTMLDivElement>(null);
	const showSaveBar = mode === "create" || dirty || pending;
	const saveBarHeight = useHeight(feedback, showSaveBar);
	useEffect(() => {
		if (isDuplicateName(mutation.error)) {
			focusById(nameId);
		} else if (mutation.error) {
			feedback.current?.focus();
		}
	}, [nameId, mutation.error]);

	const discard = useCallback(() => {
		setName(initial.name);
		setSteps(initial.steps);
		setChecked(false);
		setTouched(new Set());
		setAnnouncement("Changes discarded.");
		focusNext.current = nameId;
	}, [initial, nameId]);

	const submit = useCallback(
		(event: FormEvent) => {
			event.preventDefault();
			if (pending || saveDisabled) {
				return;
			}
			setChecked(true);
			if (errors.count > 0 || nameMessage) {
				const first = firstInvalid(idPrefix, nameMessage, steps, errors);
				if (first) {
					focusById(first);
				}
				return;
			}
			onSave({ name: name.trim(), schedule: toSchedule(steps) });
		},
		[errors, idPrefix, name, nameMessage, onSave, pending, saveDisabled, steps]
	);

	const saveLabel = mutation.isPending ? "Saving…" : submitLabel;
	const problems = errors.count + (errors.name || !nameMessage ? 0 : 1);
	const full = !canAdd(steps);
	return (
		<form
			aria-label="Schedule"
			className="group/schedule grid gap-6 pb-(--save-bar) has-[input:focus]:pb-0 sm:pb-0"
			noValidate
			onSubmit={submit}
			// On a phone the Save bar is fixed over the page: leave room for it.
			style={{ "--save-bar": `${saveBarHeight}px` } as CSSProperties}
		>
			{mode === "create" ? (
				<NewScheduleHeader
					libraryFull={saveDisabled}
					onImport={onImport}
					pending={pending}
				/>
			) : null}
			{checked && problems > 0 ? (
				<Alert variant="destructive">
					<CircleAlert aria-hidden />
					<AlertTitle>
						{problems === 1
							? "Fix 1 problem before saving."
							: `Fix ${problems} problems before saving.`}
					</AlertTitle>
				</Alert>
			) : null}
			<FieldSet className="min-w-0 gap-6" disabled={pending}>
				<NameField
					advance
					error={shown(nameId) ? nameMessage : undefined}
					id={nameId}
					onBlur={markTouched}
					onChange={onNameChange}
					value={name}
				/>
				<section aria-labelledby={`${idPrefix}-steps`} className="grid gap-3">
					<div className="flex items-baseline justify-between gap-2">
						<h2
							className="text-lg font-semibold"
							id={`${idPrefix}-steps`}
							tabIndex={-1}
						>
							Steps
						</h2>
						<span className="text-muted-foreground text-sm tabular-nums">
							{stepCount(steps.length)}
						</span>
					</div>
					<ol aria-label="Schedule steps" className="grid gap-3">
						{steps.map((step, index) => {
							const stepErrors = errors.steps[step.key] ?? {};
							const visible: StepErrors = {};
							for (const field of STEP_FIELDS) {
								if (shown(`${idPrefix}-${step.key}-${field}`)) {
									visible[field] = stepErrors[field];
								}
							}
							return (
								<StepCard
									count={steps.length}
									errors={visible}
									idPrefix={idPrefix}
									index={index}
									key={step.key}
									onBlur={markTouched}
									onChange={onStepChange}
									onMove={onMove}
									onRemove={onRemove}
									removable={canRemove(steps)}
									step={step}
								/>
							);
						})}
					</ol>
					<Button
						className={`${touch} w-full`}
						disabled={full}
						id={`${idPrefix}-add`}
						onClick={onAdd}
						type="button"
						variant="outline"
					>
						<Plus aria-hidden data-icon="inline-start" />
						Add step
					</Button>
					{full ? (
						<p className="text-muted-foreground text-sm">
							A schedule can have up to {LIBRARY_LIMITS.steps} steps.
						</p>
					) : null}
					<p aria-live="polite" className="sr-only">
						{announcement}
					</p>
				</section>
			</FieldSet>
			{showSaveBar ? (
				// Fixed to the bottom on a phone, except while a field has focus: iOS
				// keeps fixed elements on the page behind the keyboard, so a fixed bar
				// floats mid-screen over blank space. The bar then ends the form.
				<div
					className="bg-background fixed inset-x-0 bottom-0 z-10 grid gap-3 border-t px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] outline-none group-has-[input:focus]/schedule:static group-has-[input:focus]/schedule:border-0 group-has-[input:focus]/schedule:p-0 sm:static sm:border-0 sm:p-0"
					ref={feedback}
					tabIndex={-1}
				>
					{alert ?? <RequestError error={mutation.error} />}
					<div className="flex gap-2 sm:justify-end">
						<CancelButton
							disabled={pending}
							onDiscard={mode === "edit" ? discard : undefined}
						/>
						<Button
							className={`${touch} flex-1 sm:flex-none`}
							disabled={pending || saveDisabled}
							onMouseDown={keepFocus}
							type="submit"
						>
							{saveLabel}
						</Button>
					</div>
				</div>
			) : null}
		</form>
	);
}

export function BackLink({
	children = "All schedules",
	to = "/",
}: {
	children?: ReactNode;
	to?: string;
}) {
	return (
		<Link
			className={buttonVariants({
				variant: "ghost",
				className: `${touch} -ml-2.5 justify-self-start`,
			})}
			to={to}
		>
			<ArrowLeft aria-hidden data-icon="inline-start" />
			{children}
		</Link>
	);
}

function NewScheduleHeader({
	libraryFull,
	pending,
	onImport,
}: {
	libraryFull: boolean;
	pending: boolean;
	onImport: (steps: DraftStep[]) => void;
}) {
	return (
		<>
			<header className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2">
				<h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
					New schedule
				</h1>
				<ScheduleImport disabled={pending} onImport={onImport} />
				<p className="text-muted-foreground col-span-2 sm:col-span-1">
					Saving stores the schedule on the kiln. It doesn't start a firing.
				</p>
			</header>
			{libraryFull ? (
				<Alert role="note">
					<AlertTitle>
						The library is full ({LIBRARY_LIMITS.schedules} of{" "}
						{LIBRARY_LIMITS.schedules}).
					</AlertTitle>
					<AlertDescription>
						Delete a schedule before saving another.
					</AlertDescription>
				</Alert>
			) : null}
		</>
	);
}

const firstStep = () => [blankStep()];

const schedulePath = (id: string) => `/schedules/${encodeURIComponent(id)}`;

export function NewSchedule() {
	const navigate = useNavigate();
	const library = useScheduleLibrary();
	const create = useCreateSchedule();
	const full = (library.data?.length ?? 0) >= LIBRARY_LIMITS.schedules;
	const [dirty, setDirty] = useState(false);
	const { allowLeave, dialog } = useUnsavedChanges(dirty, create.isPending);
	const { mutate } = create;
	const save = useCallback(
		(input: SaveInput) =>
			mutate(input, {
				onSuccess: (saved) => {
					allowLeave();
					navigate(schedulePath(saved.id), { replace: true });
				},
			}),
		[allowLeave, mutate, navigate]
	);
	return (
		<>
			<BackLink />
			<ScheduleEditor
				initialName=""
				initialSteps={firstStep}
				mode="create"
				mutation={create}
				onDirtyChange={setDirty}
				onSave={save}
				saveDisabled={full}
				submitLabel="Save schedule"
			/>
			{dialog}
		</>
	);
}
