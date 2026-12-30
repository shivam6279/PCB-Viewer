import { create } from "zustand"

// How the 3D view is drawn, and the settings of its Realistic look (the View card, ViewCard.tsx). Remembered in
// this browser. The look itself is in realistic/, loaded only once it is chosen: nothing of it is imported here.
export type SetupName = "studio" | "soft" | "side" | "dark"

export interface LookSettings {
	setup: SetupName // the lights
	turn: number // degrees they are turned about the board
	warmth: number // kelvin
	bright: number // stops
	finish: number // of bare pads: 0 HASL, 1 ENIG, 2 OSP
	vias: number // 0 tented, 1 plugged, 2 capped
	along: "X" | "Y" // which way the glass cloth's lines run
	wave: number // µm the cloth shows through the mask
	texture: number // % on the parts
	film: number // % of film grain
}

export const LOOK_DEFAULTS: LookSettings = { setup: "studio", turn: 0, warmth: 5500, bright: 0, finish: 1, vias: 0, along: "Y", wave: 1.5, texture: 35, film: 15 }

interface Kept extends LookSettings {
	look: "standard" | "realistic"
	folded: boolean // the card
	at: { x: number; y: number } | null // where the card was dragged to
}

export const CARD_HOME = { x: 12, y: 12 }
const KEPT: Kept = { ...LOOK_DEFAULTS, look: "standard", folded: false, at: null }
const KEY = "view3d.look"

const WORDS: Partial<Record<keyof Kept, string[]>> = { look: ["standard", "realistic"], setup: ["studio", "soft", "side", "dark"], along: ["X", "Y"] }
const RANGES: Partial<Record<keyof Kept, [number, number]>> = { turn: [-180, 180], warmth: [3000, 8000], bright: [-2, 2], finish: [0, 2], vias: [0, 2], wave: [0, 15], texture: [0, 100], film: [0, 100] }

// What was remembered, each part of it only if it still makes sense.
export function readLook(text: string | null): Kept {
	let was: Record<string, unknown>
	try {
		was = Object(JSON.parse(text ?? "{}"))
	} catch {
		return { ...KEPT }
	}
	const out: Record<string, unknown> = { ...KEPT }
	for (const [key, words] of Object.entries(WORDS)) if (words.includes(was[key] as string)) out[key] = was[key]
	for (const [key, [min, max]] of Object.entries(RANGES)) {
		const v = was[key]
		if (typeof v === "number" && v >= min && v <= max) out[key] = v
	}
	if (typeof was.folded === "boolean") out.folded = was.folded
	const at = was.at as Kept["at"] | undefined
	if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) out.at = { x: at.x, y: at.y }
	return out as unknown as Kept
}

interface Look extends Kept {
	state: "off" | "preparing" | "updating" | "refining" | "finished" | "failed" // of the realistic picture
	refined: number // 0..100, while refining
	looking: boolean // the realistic picture is on screen: nothing on the board is picked, lit up or measured
	lamps: { held: boolean; moved: number } // a slider of the lights held; how often one was moved
	taking: number | null // a snapshot being taken: how far it is, 0..1
	said: string // how the last one ended, for a few seconds
	camera: { snapshot(width: number): void; cancel(): void; aspect(): number } | null // the view that can take one
}

function stored(): Kept {
	try {
		return readLook(localStorage.getItem(KEY))
	} catch {
		return { ...KEPT } // storage blocked
	}
}

export const useLook = create<Look>(() => ({ ...stored(), state: "off", refined: 0, looking: false, lamps: { held: false, moved: 0 }, taking: null, said: "", camera: null }))

export function setLook(part: Partial<Kept>) {
	useLook.setState(part)
	const s = useLook.getState()
	const kept = Object.fromEntries((Object.keys(KEPT) as (keyof Kept)[]).map(k => [k, s[k]]))
	try {
		localStorage.setItem(KEY, JSON.stringify(kept))
	} catch {
		// storage blocked: the choice lasts this visit only
	}
}
