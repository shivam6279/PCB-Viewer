// The STEP export's settings: its own module, so the export panel and the store can use them without
// loading the export (and the 3D geometry code it needs).
export interface StepExportOptions {
	onePart: boolean // everything one part (off: an assembly of the board's layers and every part's model)
	parts: boolean // every part's model
	smallParts: boolean // with the parts: surface-mount parts smaller than smallPartSize each way left out (see smallParts)
	smallPartSize: number // mm
	copper: boolean // the outer copper layers
	copperStyle: "solid" | "painted" // solids of their own, or painted on the board's faces (exposed copper only; see stepStyle)
	copperUnderMask: boolean // with the mask: also the copper it covers (off: only what its openings show)
	platedHoles: boolean // the plating in drilled plated holes
	mask: boolean // the solder masks, open over the pads
	maskStyle: "solid" | "colour" // solids of their own, or the board solid's faces in the mask's colour (see stepStyle)
	maskOneFace: boolean // each mask one face (off: cut into tiles, quicker for CAD to read, the seams drawn as lines)
	silkscreen: boolean
	viaHoles: boolean // drill the vias (pad holes are always drilled)
	quality: StepQuality // how finely the copper, mask and silkscreen's curves are cut
}

export type StepQuality = "draft" | "standard" | "fine"
export const STEP_QUALITIES: StepQuality[] = ["draft", "standard", "fine"]
// The furthest a chord may stray from its arc, per quality (mils). Drill holes and part models are
// exact whatever the quality.
export const QUALITY_TOLERANCE: Record<StepQuality, number> = { draft: 1, standard: 0.2, fine: 0.05 }

// The small parts' size limit: the slider's range and step (mm).
export const SMALL_PART_SIZES = { min: 1, max: 10, step: 0.5 }

export const DEFAULT_STEP_OPTIONS: StepExportOptions = { onePart: true, parts: true, smallParts: false, smallPartSize: 3, copper: true, copperStyle: "solid", copperUnderMask: false, platedHoles: true, mask: true, maskStyle: "solid", maskOneFace: true, silkscreen: true, viaHoles: false, quality: "fine" }

// The panel's settings, remembered in this browser (the last ones exported with).
export const STEP_OPTIONS_KEY = "view3d.stepExport"

export function storedStepOptions(): StepExportOptions {
	try {
		const saved = JSON.parse(localStorage.getItem(STEP_OPTIONS_KEY) ?? "null")
		const o = { ...DEFAULT_STEP_OPTIONS, ...(saved && typeof saved === "object" ? saved : {}) }
		const size = Number(o.smallPartSize)
		const fixed = Number.isFinite(size) ? { ...o, smallPartSize: Math.min(SMALL_PART_SIZES.max, Math.max(SMALL_PART_SIZES.min, size)) } : { ...o, smallPartSize: DEFAULT_STEP_OPTIONS.smallPartSize }
		if (fixed.copperStyle !== "painted") fixed.copperStyle = "solid"
		if (fixed.maskStyle !== "colour") fixed.maskStyle = "solid"
		return STEP_QUALITIES.includes(fixed.quality) ? fixed : { ...fixed, quality: DEFAULT_STEP_OPTIONS.quality }
	} catch {
		return { ...DEFAULT_STEP_OPTIONS }
	}
}

export type StepToggle = Exclude<keyof StepExportOptions, "quality" | "smallPartSize" | "copperStyle" | "maskStyle">

// How the copper and the mask are written, the two styles taken together. Solid copper lies under a
// solid mask (the board colour has no openings to show it through); painted pads are painted on the
// same faces as the board colour, so a mask with them is the board colour.
export function stepStyle(o: StepExportOptions): { solidCopper: boolean; paintedCopper: boolean; solidMask: boolean; colourMask: boolean } {
	const solidCopper = o.copper && o.copperStyle === "solid"
	const paintedCopper = o.copper && o.copperStyle === "painted"
	const colourMask = o.mask && !solidCopper && (o.maskStyle === "colour" || paintedCopper)
	return { solidCopper, paintedCopper, solidMask: o.mask && !colourMask, colourMask }
}

// Whether a setting matters with the others as they are: the copper the mask covers only with both as
// solids, the mask's one face only with a solid mask, the small parts only with the parts.
export function choiceApplies(key: StepToggle, o: StepExportOptions): boolean {
	const s = stepStyle(o)
	return key === "copperUnderMask" ? s.solidCopper && s.solidMask : key === "maskOneFace" ? s.solidMask : key === "smallParts" ? o.parts : true
}

// What each setting adds to the file (bytes), measured on the board one setting at a time (see
// estimateStep): summed for the settings chosen, an estimate of the file's size.
export interface StepEstimate {
	base: number // the header, the board solid and the assembly
	parts: number
	partWeights: number[] // per component (index): its share of the parts (the bytes of its models, see estimateStep)
	copper: number // with no mask: all of it
	mask: number // with no copper: no openings but the holes
	copperAndMask: number // the copper in the mask's openings, and the mask
	allCopperAndMask: number // all the copper, and the mask
	platedHoles: number // the plating of the pads' holes
	viaBarrels: number // and of the vias', when they are drilled
	silkscreen: number
	viaHoles: number // the vias drilled through the board solid
	boardColour: number // the board's faces in the mask's colour (no copper)
	paintedPads: number // the exposed copper painted on the board's faces, the rest in the mask's colour
	paintedCopper: number // all the copper painted on the board's faces (no mask)
}

// skipped: the parts left out (component indexes, see smallParts).
export function estimateBytes(e: StepEstimate, o: StepExportOptions, skipped: ReadonlySet<number> = new Set()): number {
	let bytes = e.base
	if (o.parts) {
		let all = 0, left = 0
		e.partWeights.forEach((w, i) => {
			if (w <= 0) return
			all += w
			if (skipped.has(i)) left += w
		})
		bytes += all > 0 ? e.parts * (1 - left / all) : e.parts
	}
	const s = stepStyle(o)
	if (s.paintedCopper) bytes += s.colourMask ? e.paintedPads : e.paintedCopper
	else if (s.colourMask) bytes += e.boardColour
	else if (o.copper && o.mask) bytes += o.copperUnderMask ? e.allCopperAndMask : e.copperAndMask
	else if (o.copper) bytes += e.copper
	else if (o.mask) bytes += e.mask
	if (o.platedHoles) bytes += e.platedHoles
	if (o.silkscreen) bytes += e.silkscreen
	// Drilled vias cut the board and, about as much again, the copper.
	if (o.viaHoles) bytes += e.viaHoles * (o.copper ? 2 : 1) + (o.platedHoles ? e.viaBarrels : 0)
	return bytes
}
