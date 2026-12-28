import { create } from "zustand"
import type { Rgb } from "../3d/board3d"

// The 3D view driven from outside (the embed page, inside a host app such as a pick-and-place
// controller). Parts are named by their board designator. Empty / null = the viewer as usual.
export interface Embed3d {
	lit: Set<string> | null // parts shown lit, everything else greyed (like a selection); null: none
	tints: Map<string, { color: Rgb; opacity: number }> // parts drawn in one flat colour
	boxed: Set<string> // parts drawn as a light box round their bodies (still picked)
	faded: Set<string> // parts drawn desaturated, by `desaturate` (0..1)
	desaturate: number
	fadedOpacity: number // ...and see-through (their outer surface only)
	hidden: Set<string> // parts not drawn and not picked (the host's other side)
	onPick: ((designator: string | null) => void) | null // set: a click reports the part instead of selecting it
	leftPans: boolean // a left drag pans instead of turning
	several: { parts: Set<number>; objects: Set<number> } | null // the host's selection when it is more than one thing (scene indices)
	// set: a selected part can be dragged and turned (Space) in the view, and the host is told (scene index, mils y up, degrees)
	onPartMoved: ((component: number, dx: number, dy: number, turn: number) => void) | null
}

export const useEmbed3d = create<Embed3d>(() => ({ lit: null, tints: new Map(), boxed: new Set(), faded: new Set(), desaturate: 0, fadedOpacity: 0.75, hidden: new Set(), onPick: null, leftPans: false, several: null, onPartMoved: null }))
