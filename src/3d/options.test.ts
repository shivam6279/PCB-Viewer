import { expect, test } from "vitest"
import { hoverCovers, setLook, useView3dOptions } from "./options"

test("hover covers all copper unless told otherwise", () => {
	const all = useView3dOptions.getState()
	for (const kind of ["pad", "track", "arc", "via", "region", "fill", "polygon"]) expect(hoverCovers(all, kind)).toBe(true)
	const pads = { ...all, hoverTracks: false, hoverPolygons: false }
	expect(["pad", "track", "arc", "via", "region", "fill"].filter(k => hoverCovers(pads, k))).toEqual(["pad"])
	expect(["pad", "track", "region"].filter(k => hoverCovers({ ...all, hoverPads: false }, k))).toEqual(["track", "region"])
})

test("the look is standard until chosen", () => {
	expect(useView3dOptions.getState().look).toBe("standard")
	setLook("realistic")
	expect(useView3dOptions.getState().look).toBe("realistic")
	setLook("standard")
})
