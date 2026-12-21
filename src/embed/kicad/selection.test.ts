import { describe, expect, it } from "vitest"
import { kicadBoard3d } from "../../kicad/board3d"
import { kicadScene, parseKicadPcb } from "../../kicad/pcb"
import { toHost, toView } from "./selection"

const BOARD = `(kicad_pcb (version 20250000) (generator "pcbnew") (generator_version "10.0")
	(general (thickness 1.6)) (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user))
	(net 0 "") (net 1 "GND")
	(footprint "R:R_0402" (layer "F.Cu") (uuid "fp-1") (at 10 10) (property "Reference" "R1" (at 0 0) (layer "F.SilkS"))
		(pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "GND") (uuid "pad-1"))
		(model "\${KICAD10_3DMODEL_DIR}/R.3dshapes/R_0402.step" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))
		(model "\${KICAD10_3DMODEL_DIR}/R.3dshapes/gone.step" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))
	(footprint "R:R_0402" (layer "F.Cu") (uuid "fp-2") (at 20 10) (property "Reference" "R1" (at 0 0) (layer "F.SilkS"))
		(pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net 1 "GND") (uuid "pad-2")))
	(segment (start 10 10) (end 20 10) (width 0.2) (layer "F.Cu") (net 1) (uuid "seg-1"))
	(gr_rect (start 0 0) (end 30 20) (stroke (width 0.1) (type solid)) (fill no) (layer "Edge.Cuts") (uuid "edge")))`
const root = parseKicadPcb(new TextEncoder().encode(BOARD))
const scene = kicadScene(root)

describe("the editor's selection and the view's", () => {
	it("keeps two parts of the same reference apart", () => {
		expect(toView(scene, { uuids: ["fp-2"], net: null }).selection).toEqual({ kind: "pcbComponent", index: 1 })
		expect(toHost(scene, { kind: "pcbComponent", index: 1 })).toEqual({ uuids: ["fp-2"], net: null })
	})
	it("finds pads and tracks both ways", () => {
		for (const id of ["pad-1", "seg-1"]) {
			const v = toView(scene, { uuids: [id], net: null })
			expect(v.selection?.kind).toBe("pcbObject")
			expect(toHost(scene, v.selection)).toEqual({ uuids: [id], net: null })
		}
	})
	it("shows several things at once, and nothing for an empty or unknown selection", () => {
		const v = toView(scene, { uuids: ["fp-1", "seg-1"], net: null })
		expect(v.selection).toBeNull()
		expect([...v.several!.parts]).toEqual([0])
		expect(v.several!.objects.size).toBe(1)
		expect(toView(scene, { uuids: [], net: null })).toEqual({ selection: null, several: null })
		expect(toView(scene, { uuids: ["elsewhere"], net: null })).toEqual({ selection: null, several: null })
	})
	it("carries a net, and leaves measurements out of it", () => {
		expect(toView(scene, { uuids: [], net: "GND" }).selection).toEqual({ kind: "pcbNet", name: "GND" })
		expect(toHost(scene, { kind: "measure", id: 1 })).toBeNull()
	})
})

describe("models the host has found", () => {
	it("takes the host's files and downloads nothing for the rest", () => {
		const path = "${KICAD10_3DMODEL_DIR}/R.3dshapes/R_0402.step"
		const b = kicadBoard3d(root, scene, { boardPath: "b.kicad_pcb", files: [], resolved: { [path]: "https://models/0" } })
		expect(b.models.map(m => m.key)).toEqual(["file:https://models/0"])
		expect(kicadBoard3d(root, scene, { boardPath: "b.kicad_pcb", files: [] }).models.every(m => m.key.startsWith("lib:"))).toBe(true)
	})
})
