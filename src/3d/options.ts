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
	look: Look3d
}

// standard: even light, plain colours; realistic: lamps, shadows, reflections (realistic.ts)
export type Look3d = "standard" | "realistic"

// The look chosen last, remembered in this browser.
const LOOK_KEY = "view3d.look"
function storedLook(): Pick<View3dOptions, "look"> {
	try {
		const raw = JSON.parse(localStorage.getItem(LOOK_KEY) ?? "null") as Partial<View3dOptions> | null
		return { look: raw?.look === "realistic" ? "realistic" : "standard" }
	} catch {
		return { look: "standard" } // storage blocked or unreadable
	}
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
	...storedLook(),
}))

export function setLook(look: Look3d) {
	useView3dOptions.setState({ look })
	try {
		localStorage.setItem(LOOK_KEY, JSON.stringify({ look }))
	} catch {
		// storage blocked: the choice lasts this visit only
	}
}

// Whether the hover setting covers copper of this kind (PcbObject.kind).
export function hoverCovers(o: View3dOptions, kind: string): boolean {
	if (kind === "pad") return o.hoverPads
	if (kind === "track" || kind === "arc" || kind === "via") return o.hoverTracks
	return o.hoverPolygons
}
