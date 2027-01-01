import { X } from "lucide-react"
import { choiceApplies, SMALL_PART_SIZES, STEP_QUALITIES, stepStyle, type StepExportOptions, type StepQuality, type StepToggle } from "../core/3d/step-export/options"

// Each setting (copperUnderMask only applies with both copper and mask, maskOneFace with the mask, the
// small parts with the parts: see choiceApplies).
const CHOICES: { key: StepToggle; label: string; indent?: boolean; hint?: string }[] = [
	{ key: "onePart", label: "One part", hint: "Everything as one part. Off: an assembly with the board's layers and every component as parts of their own." },
	{ key: "parts", label: "Parts" },
	{ key: "smallParts", label: "Leave out small parts", indent: true, hint: "Surface-mount parts smaller than the size below every way are left out. Through-hole parts always stay." },
	{ key: "copper", label: "Copper" },
	{ key: "copperUnderMask", label: "Copper under the solder mask", indent: true },
	{ key: "platedHoles", label: "Plated holes" },
	{ key: "mask", label: "Solder mask" },
	{ key: "maskOneFace", label: "Solder mask as one face", indent: true, hint: "Off: the mask is cut into tiles. Big boards import faster in CAD, but the seams show as lines across the board." },
	{ key: "silkscreen", label: "Silkscreen" },
	{ key: "viaHoles", label: "Drill via holes" },
]

// How the copper and the mask are written (see stepStyle): picking one style sets the other to match.
// Board colour needs the copper off or painted; painted pads take the board colour for the mask.
const STYLES: Record<"copper" | "mask", { label: string; options: { value: string; label: string; hint: string }[] }> = {
	copper: {
		label: "Copper as",
		options: [
			{ value: "solid", label: "Solid layers", hint: "The outer copper as solids of its own, under the solder mask." },
			{ value: "painted", label: "Painted pads", hint: "No copper solids: the copper the mask leaves open is painted on the board's faces. Light, and nothing sticks out." },
		],
	},
	mask: {
		label: "Solder mask as",
		options: [
			{ value: "solid", label: "Solid layers", hint: "Each solder mask a solid of its own, open over the pads." },
			{ value: "colour", label: "Board colour", hint: "No mask solids: the board's faces in the mask's colour. Not with solid copper." },
		],
	},
}

function setStyle(o: StepExportOptions, which: "copper" | "mask", value: string): StepExportOptions {
	if (which === "copper") return value === "painted" ? { ...o, copperStyle: "painted", maskStyle: "colour" } : { ...o, copperStyle: "solid", maskStyle: "solid" }
	return value === "colour" ? { ...o, maskStyle: "colour" } : { ...o, maskStyle: "solid", copperStyle: "solid" }
}

const QUALITY_NAMES: Record<StepQuality, string> = { draft: "Draft", standard: "Standard", fine: "Fine" }

const formatSize = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`)

// The STEP export's settings, docked in the 3D view, which shows the board as they export it while
// the panel is open.
export function StepExportPanel({
	options,
	onChange,
	small,
	bytes,
	updating,
	exporting,
	onExport,
	onClose,
}: {
	options: StepExportOptions
	onChange(options: StepExportOptions): void
	small: { left: number; parts: number } // the small parts left out, of the parts with a body
	bytes: number | null // the file's estimated size, once worked out
	updating: boolean // the view is still building the board for these settings
	exporting: boolean
	onExport(): void
	onClose(): void
}) {
	const smallOn = options.parts && options.smallParts
	const style = stepStyle(options)
	const styleRow = (which: "copper" | "mask") => {
		const on = which === "copper" ? options.copper : options.mask
		const value = which === "copper" ? options.copperStyle : style.colourMask ? "colour" : "solid"
		return (
			<div className="step-option indent step-style" role="radiogroup" aria-label={STYLES[which].label} aria-disabled={!on}>
				{STYLES[which].options.map(s => {
					// Board colour: not under solid copper.
					const disabled = !on || (s.value === "colour" && style.solidCopper)
					return (
						<label key={s.value} title={s.hint} aria-disabled={disabled}>
							<input type="radio" name={`step-${which}-style`} checked={on && value === s.value} disabled={disabled} onChange={() => onChange(setStyle(options, which, s.value))} />
							{s.label}
						</label>
					)
				})}
			</div>
		)
	}
	return (
		<aside className="pcb-layers step-panel" aria-label="Export STEP">
			<div className="pcb-layers-tabs">
				<span className="step-panel-title">Export STEP</span>
				<span className="grow" />
				<button className="icon" aria-label="Close" onClick={onClose}>
					<X size={16} />
				</button>
			</div>
			<div className="pcb-layers-list step-options">
				{CHOICES.map(c => (
					<div key={c.key}>
						<label className={`step-option${c.indent ? " indent" : ""}`} aria-disabled={!choiceApplies(c.key, options)} title={c.hint}>
							<input type="checkbox" checked={options[c.key]} disabled={!choiceApplies(c.key, options)} onChange={e => onChange({ ...options, [c.key]: e.target.checked })} />
							<span className="step-option-label">{c.label}</span>
						</label>
						{(c.key === "copper" || c.key === "mask") && styleRow(c.key)}
						{c.key === "smallParts" && (
							<label className="step-option indent step-small" aria-disabled={!smallOn}>
								<span className="step-small-head">
									<span>Smaller than</span>
									<span className="step-small-value">{options.smallPartSize} mm</span>
								</span>
								<input
									type="range"
									aria-label="Small part size"
									min={SMALL_PART_SIZES.min}
									max={SMALL_PART_SIZES.max}
									step={SMALL_PART_SIZES.step}
									value={options.smallPartSize}
									disabled={!smallOn}
									aria-valuetext={`${options.smallPartSize} mm`}
									onChange={e => onChange({ ...options, smallPartSize: Number(e.target.value) })}
								/>
								<span className="step-small-count" role="status" aria-label="Small parts left out">
									{smallOn ? `Leaves out ${small.left} of ${small.parts} parts` : `${small.parts} parts`}
								</span>
							</label>
						)}
					</div>
				))}
				<label className="step-quality">
					<span className="step-option-label">Curve quality</span>
					<input
						type="range"
						aria-label="Curve quality"
						min={0}
						max={STEP_QUALITIES.length - 1}
						step={1}
						value={STEP_QUALITIES.indexOf(options.quality)}
						aria-valuetext={QUALITY_NAMES[options.quality]}
						onChange={e => onChange({ ...options, quality: STEP_QUALITIES[Number(e.target.value)]! })}
					/>
					<span className="step-quality-stops">
						{STEP_QUALITIES.map(q => (
							<span key={q} className={q === options.quality ? "on" : ""}>
								{QUALITY_NAMES[q]}
							</span>
						))}
					</span>
				</label>
			</div>
			<div className="step-panel-foot">
				<span className="step-preview-state" role="status" aria-label="Preview" data-updating={updating}>
					{updating ? "Updating the view…" : "The view shows the export"}
				</span>
				<span className="step-size" role="status" aria-label="Estimated size">
					{bytes !== null ? `Estimated size: ${formatSize(bytes)}` : "Estimating size…"}
				</span>
				<div className="step-actions">
					<button className="btn" onClick={onClose}>
						Cancel
					</button>
					<button className="btn primary" disabled={exporting} onClick={onExport}>
						{exporting ? "Exporting…" : "Export"}
					</button>
				</div>
			</div>
		</aside>
	)
}
