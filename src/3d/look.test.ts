import { expect, test } from "vitest"
import { readLook } from "./look"
import { LOOK_DEFAULTS } from "../core/3d/look-state"

test("nothing remembered: the standard look, with the realistic one's defaults", () => {
	expect(readLook(null)).toEqual({ ...LOOK_DEFAULTS, look: "standard", folded: false, at: null })
})

test("what was remembered comes back", () => {
	const kept = { ...LOOK_DEFAULTS, look: "realistic", setup: "dark", turn: -45, wave: 3.5, vias: 2, folded: true, at: { x: 40, y: 60 } }
	expect(readLook(JSON.stringify(kept))).toEqual(kept)
})

test("what makes no sense is left out, the rest kept", () => {
	const read = readLook(JSON.stringify({ look: "other", setup: 3, turn: 9999, warmth: "hot", film: 20, at: { x: null }, more: 1 }))
	expect(read).toEqual({ ...LOOK_DEFAULTS, look: "standard", folded: false, at: null, film: 20 })
	expect(readLook("not json")).toEqual(readLook(null))
	expect(readLook("null")).toEqual(readLook(null))
})
