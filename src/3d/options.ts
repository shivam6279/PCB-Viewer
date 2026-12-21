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
}))

// Whether the hover setting covers copper of this kind (PcbObject.kind).
export function hoverCovers(o: View3dOptions, kind: string): boolean {
	if (kind === "pad") return o.hoverPads
	if (kind === "track" || kind === "arc" || kind === "via") return o.hoverTracks
	return o.hoverPolygons
}
