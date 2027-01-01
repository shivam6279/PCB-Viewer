import { useStore, type StoreApi } from "zustand"
import { LOOK_DEFAULTS, lookStore, type LookSettings, type LookState } from "../core/3d/look-state"

// How the 3D view is drawn, and the settings of its Realistic look (the View card, ViewCard.tsx). Remembered in
// this browser. The look itself is in realistic/, loaded only once it is chosen: nothing of it is imported here.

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

interface Look extends LookState, Kept {}

function stored(): Kept {
	try {
		return readLook(localStorage.getItem(KEY))
	} catch {
		return { ...KEPT } // storage blocked
	}
}

// (the same store, with what is remembered of the card beside it)
const store = lookStore as StoreApi<Look>
store.setState(stored())
export const useLook = Object.assign(<T = Look>(of: (s: Look) => T = s => s as unknown as T) => useStore(store, of), store)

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
