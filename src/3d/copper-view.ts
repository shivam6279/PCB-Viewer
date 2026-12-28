import type { LayerMode } from "../pcb/layer-state"

// How the 3D view shows selected copper (a net, track, via, polygon…).
// normal: the board and parts as they are, the copper lit where it shows; path: all of it on every
// layer, over a greyed board; single: only what is on the current layer, that layer alone (layer mode
// "only"); highlight: the layer mode "highlight current", left on from before the copper was selected.
export type CopperView = "normal" | "path" | "single" | "highlight"

// The normal view's levels, each 0..1: the selected copper under the solder mask (exposed copper: in full),
// and the colour taken from everything else.
export const COPPER_LEVELS = { covered: 0.5, mute: 1 }

export const COPPER_VIEWS: { id: CopperView; label: string }[] = [
	{ id: "normal", label: "Normal" },
	{ id: "path", label: "Path view" },
	{ id: "single", label: "Single layer" },
]

export const copperView = (mode: LayerMode, path: boolean): CopperView => (mode === "only" ? "single" : mode === "highlight" ? "highlight" : path ? "path" : "normal")

export const nextCopperView = (v: CopperView): CopperView => (v === "normal" ? "path" : v === "single" ? "normal" : "single")
