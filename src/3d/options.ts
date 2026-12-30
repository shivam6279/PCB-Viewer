import { create } from "zustand"
import type { Rgb } from "./board3d"

// What a host program's settings change in the 3D view. The defaults are the viewer as it is.
export interface View3dOptions {
	hover: "off" | "shift" | "always" // light up the net of the copper under the cursor
	hoverPads: boolean
	hoverTracks: boolean // tracks, arcs, vias
	hoverPolygons: boolean // pours, regions, fills
	hoverName: boolean // the net's name beside the cursor's spot
	hoverAtOnce: boolean // the net already under the cursor when Shift goes down lights up too
	leftPans: boolean // the left button pans and the right one turns (else the other way round)
	turnSpeed: number // 1: as ever
	zoomSpeed: number
	reverseZoom: boolean
	hiddenKinds: string[] // object types not shown at first
	background: Rgb | null // null: the viewer's own grey
	silkClearance: number // mm the silkscreen keeps from copper the solder mask leaves bare
}

export const SILK_CLEARANCE = 0.15
export const MAX_SILK_CLEARANCE = 2
const SILK_KEY = "view3d.silkClearance"

function storedSilkClearance(): number {
	try {
		const v = Number.parseFloat(localStorage.getItem(SILK_KEY) ?? "")
		return v >= 0 && v <= MAX_SILK_CLEARANCE ? v : SILK_CLEARANCE
	} catch {
		return SILK_CLEARANCE // (no storage, or a worker)
	}
}

// Changed in the preferences (the doc bar's gear): remembered in this browser.
export function setSilkClearance(mm: number) {
	const silkClearance = Math.min(MAX_SILK_CLEARANCE, Math.max(0, mm))
	try {
		localStorage.setItem(SILK_KEY, `${silkClearance}`)
	} catch {
		// storage blocked: the choice lasts this visit only
	}
	useView3dOptions.setState({ silkClearance })
}

export const useView3dOptions = create<View3dOptions>(() => ({
	hover: "shift",
	hoverPads: true,
	hoverTracks: true,
	hoverPolygons: true,
	hoverName: true,
	hoverAtOnce: false,
	leftPans: false,
	turnSpeed: 1,
	zoomSpeed: 1,
	reverseZoom: false,
	hiddenKinds: ["solder"], // (built only when first shown)
	background: null,
	silkClearance: storedSilkClearance(),
}))

// Whether the hover setting covers copper of this kind (PcbObject.kind).
export function hoverCovers(o: View3dOptions, kind: string): boolean {
	if (kind === "pad") return o.hoverPads
	if (kind === "track" || kind === "arc" || kind === "via") return o.hoverTracks
	return o.hoverPolygons
}
