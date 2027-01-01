import { describe, expect, test } from "vitest"
import { arcThrough, parseMarkup } from "./geometry"
import { kicadPcbData, kicadScene, layerKey, viaTenting } from "./pcb"
import { atoms, child, field, flag, num, parseSexpr } from "./sexpr"

describe("S-expressions", () => {
	test("lists, quoted and bare atoms, escapes, |data| blocks", () => {
		const root = parseSexpr(`(kicad_pcb (version 20241229) (net 3 "A \\"B\\"") (hide yes) (data |KLUv/a|))`)
		expect(root.name).toBe("kicad_pcb")
		expect(num(child(root, "version"))).toBe(20241229)
		expect(atoms(child(root, "net"))).toEqual(["3", 'A "B"'])
		expect(flag(root, "hide")).toBe(true)
		expect(field(root, "data")).toBe("KLUv/a")
	})
})

describe("geometry", () => {
	test("an arc through three points runs counter-clockwise from its lower angle", () => {
		// A quarter circle from (1,0) through (cos45, sin45) to (0,1): CCW.
		const a = arcThrough(1, 0, Math.SQRT1_2, Math.SQRT1_2, 0, 1)!
		expect(a.ccw).toBe(true)
		expect(a.r).toBeCloseTo(1)
		expect([a.a0, a.a1].map(v => Math.round(v) + 0)).toEqual([0, 90])
		// The same arc the other way round is stored from its end.
		const b = arcThrough(0, 1, Math.SQRT1_2, Math.SQRT1_2, 1, 0)!
		expect(b.ccw).toBe(false)
		expect([b.a0, b.a1].map(v => Math.round(v) + 0)).toEqual([0, 90])
	})

	test("text markup: overbars, sub/superscripts as plain text, escapes", () => {
		expect(parseMarkup("~{RST}")).toEqual({ text: "RST", overbars: [[0, 3]] })
		expect(parseMarkup("V_{CC}/~{CS}")).toEqual({ text: "VCC/CS", overbars: [[4, 6]] })
		expect(parseMarkup("A{slash}B")).toEqual({ text: "A/B", overbars: [] })
		expect(parseMarkup("{x}")).toEqual({ text: "{x}", overbars: [] })
	})
})

describe("board", () => {
	const board = `(kicad_pcb (version 20241229) (generator "pcbnew")
		(general (thickness 1.6))
		(layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user) (5 "F.SilkS" user "F.Silkscreen"))
		(setup (pad_to_mask_clearance 0.05) (aux_axis_origin 10 20))
		(net 0 "") (net 1 "GND")
		(footprint "Resistor_SMD:R_0603" (layer "F.Cu") (at 15 25 90)
			(property "Reference" "R1" (at 0 -1.4 90) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
			(property "Value" "10k" (at 0 1.4 90) (layer "F.Fab") (hide yes))
			(property "MPN" "RC0603" (at 0 0 0) (layer "F.Fab") (hide yes))
			(path "/a/b")
			(pad "1" smd roundrect (at -0.8 0 90) (size 0.8 0.9) (layers "F.Cu" "F.Mask" "F.Paste") (roundrect_rratio 0.25) (net 1 "GND"))
			(pad "2" thru_hole circle (at 0.8 0 90) (size 1 1) (drill 0.5) (layers "*.Cu" "*.Mask") (net 0 "")))
		(segment (start 10 20) (end 20 20) (width 0.25) (layer "F.Cu") (net 1))
		(via (at 12 22) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net 1))
		(gr_rect (start 10 20) (end 30 40) (stroke (width 0.1)) (fill no) (layer "Edge.Cuts")))`
	const root = parseSexpr(board)
	const scene = kicadScene(root)

	test("layers get the scene's keys", () => {
		expect([layerKey("F.Cu"), layerKey("In3.Cu"), layerKey("B.SilkS"), layerKey("F.Fab")]).toEqual(["TOP", "MID-LAYER3", "BOTTOMOVERLAY", "F.Fab"])
		expect(scene.layers.find(l => l.key === "TOPOVERLAY")?.name).toBe("F.Silkscreen")
	})

	test("mm with y down become mils with y up; the outline comes from Edge.Cuts", () => {
		expect(scene.bounds.map(v => Math.round(v))).toEqual([394, -1575, 1181, -787])
		const track = scene.objects.find(o => o.kind === "track" && o.layer === "TOP")!
		expect(track.net).toBe("GND") // by net number
		expect(track.length).toBeCloseTo(10 / 0.0254)
	})

	test("pads are placed in their footprint's frame and keep their net, mask and drill", () => {
		const c = scene.components[0]!
		expect(c.designator).toBe("R1")
		expect(c.comment).toBe("10k")
		expect(c.sourceUniqueId).toBe("\\a\\b") // as the compile writes source paths
		const [p1, p2] = scene.objects.filter(o => o.kind === "pad")
		// Footprint at (15, 25) turned 90°: local (-0.8, 0) lands at (15, 25.8) on screen, y up -> -25.8.
		expect(p1!.at[0] * 0.0254).toBeCloseTo(15)
		expect(p1!.at[1] * 0.0254).toBeCloseTo(-25.8)
		expect(p1!.net).toBe("GND")
		expect(p1!.mask?.top! * 0.0254).toBeCloseTo(0.05)
		expect(p1!.pad?.shape).toBe("Rounded Rectangle")
		expect(p2!.layer).toBe("MULTILAYER")
		expect(p2!.net).toBeNull()
		expect(p2!.pad?.holeSize! * 0.0254).toBeCloseTo(0.5)
		const via = scene.objects.find(o => o.kind === "via")!
		expect(via.mask).toEqual({ top: null, bottom: null }) // tented by default
	})

	test("board data: positions from the aux origin, pad nets by footprint path, fields as parameters", () => {
		const data = kicadPcbData(root, scene)
		expect(data.components[0]).toMatchObject({ designator: "R1", layer: "Top Layer", footprint: "R_0603" })
		expect(data.components[0]!.x).toBeCloseTo(5)
		expect(data.components[0]!.y).toBeCloseTo(-5)
		expect(data.components[0]!.parameters).toEqual([{ name: "MPN", value: "RC0603" }])
		expect(data.padNets).toEqual([["\\a\\b|1", "GND"]])
	})
})

test("via tenting: the board's setting in both spellings, and a via's own (none: as the board)", () => {
	const setup = (t: string) => viaTenting(parseSexpr(`(setup ${t})`))
	expect(setup("")).toEqual({ front: true, back: true })
	expect(setup("(tenting front)")).toEqual({ front: true, back: false })
	expect(setup("(tenting (front yes) (back no))")).toEqual({ front: true, back: false })
	const masks = (board: string, own: string) => kicadScene(parseSexpr(`(kicad_pcb (version 20250901) (layers (0 "F.Cu" signal) (2 "B.Cu" signal)) (setup ${board}) (via (at 1 1) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") ${own}))`)).objects.find(o => o.kind === "via")!.mask
	expect(masks("(tenting (front yes) (back no))", "")).toEqual({ top: null, bottom: 0 })
	expect(masks("(tenting (front yes) (back no))", "(tenting (front none) (back yes))")).toEqual({ top: null, bottom: null })
	expect(masks("(tenting front back)", "(tenting (front no) (back none))")).toEqual({ top: 0, bottom: null })
})

describe("KiCad library models", async () => {
	const { libraryModel } = await import("./library-models")
	test("a model named by KiCad's library variable is that library's STEP file at that version", () => {
		expect(libraryModel("${KICAD9_3DMODEL_DIR}/Resistor_SMD.3dshapes/R_0603_1608Metric.wrl", 9)).toEqual({ major: 9, path: "Resistor_SMD.3dshapes/R_0603_1608Metric.step" })
		expect(libraryModel("${KICAD6_3DMODEL_DIR}/Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.step", 9)).toEqual({ major: 6, path: "Package_SO.3dshapes/SOIC-8_3.9x4.9mm_P1.27mm.step" })
		expect(libraryModel("${KISYS3DMOD}/Diode_THT.3dshapes/D_DO-41.wrl", 6)?.major).toBe(6)
		expect(libraryModel("${ANT3DMDL}/x.3dshapes/y.wrl", 9)).toBeNull()
		expect(libraryModel("C:/models/part.step", 9)).toBeNull()
	})
})
