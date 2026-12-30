// What the 3D views do where copper lies bare: no silkscreen on it or right beside it, and no tent over a via half on a pad.
import { expect, test } from "vitest"
import { openBoard } from "../parse/board"
import { MM, outerLayers, silkMeshes } from "./board-geometry"
import { exposeVias } from "./exposed-vias"

// A 2 x 1 mm pad at (120, 115), a silkscreen line 0.2 mm wide across it, and vias (0.3 mm drill).
const board = (viaX: number, extra = "") => `(kicad_pcb (version 20260206) (generator "pcbnew") (general (thickness 1.6))
	(layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "B.Mask" user) (5 "F.SilkS" user "F.Silkscreen") (7 "B.SilkS" user "B.Silkscreen") (25 "Edge.Cuts" user))
	(gr_rect (start 100 100) (end 140 130) (stroke (width 0.1) (type solid)) (fill no) (layer "Edge.Cuts") (uuid "e"))
	(gr_line (start 110 115) (end 130 115) (stroke (width 0.2) (type solid)) (layer "F.SilkS") (uuid "l"))
	(footprint "P" (layer "F.Cu") (uuid "f") (at 120 115)
		(pad "1" smd rect (at 0 0) (size 2 1) (layers "F.Cu" "F.Mask") (net "A") (uuid "p")))
	(via (at ${viaX} 115) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net "A") (uuid "v"))
	${extra}
)`
const open = (viaX: number, clearance?: number, extra?: string) => {
	const doc = openBoard(new TextEncoder().encode(board(viaX, extra)))
	const b3d = doc.board3d(null)
	b3d.silkClearance = clearance
	return [exposeVias(doc.scene()), b3d] as const
}
const maskOfVia = (viaX: number) => open(viaX)[0].objects.find(o => o.kind === "via")!.mask

// Where the silkscreen line is broken, mm from the pad's middle.
function gap(clearance?: number, extra?: string) {
	const [scene, b3d] = open(105, clearance, extra)
	const pad = scene.objects.find(o => o.kind === "pad")!
	const xs = outerLayers(scene, b3d, { viaHoles: false, exposedOnly: false }).silk.top.flatMap(r => r.outer.filter((_, i) => i % 2 === 0)).map(x => (x - pad.at[0]) * MM)
	return [Math.max(...xs.filter(x => x < 0)), Math.min(...xs.filter(x => x > 0))]
}

test("the silkscreen stops 0.15 mm short of a bare pad, or as far as set", () => {
	expect(gap()[0]).toBeCloseTo(-1.15, 2)
	expect(gap()[1]).toBeCloseTo(1.15, 2)
	expect(gap(0)[1]).toBeCloseTo(1, 2)
	expect(gap(0.5)[1]).toBeCloseTo(1.5, 2)
})

test("copper under the solder mask is printed on", () => {
	expect(gap(0.15, '(segment (start 122 115) (end 128 115) (width 1) (layer "F.Cu") (net "A") (uuid "s"))')[1]).toBeCloseTo(1.15, 2)
})

test("the silkscreen drawn in 3D follows a new clearance", () => {
	const [scene, b3d] = open(105, 0.15)
	const nearest = () => {
		const silk = silkMeshes(scene, b3d)
		expect(silk.map(m => m.role)).toEqual(["silk"])
		return Math.min(...silk[0]!.positions.filter((_, i) => i % 3 === 0).map(Math.abs)) // the pad is at the board's middle
	}
	expect(nearest()).toBeCloseTo(1.15, 2)
	b3d.silkClearance = 0.3
	expect(nearest()).toBeCloseTo(1.3, 2)
})

test("a tented via partly on a pad is open on that side", () => {
	expect(maskOfVia(121)).toEqual({ top: 0, bottom: null }) // half on it
	expect(maskOfVia(120)).toEqual({ top: 0, bottom: null }) // in it
	expect(maskOfVia(121.25)).toEqual({ top: 0, bottom: null }) // only its ring reaches the pad
	expect(maskOfVia(121.35)).toEqual({ top: null, bottom: null }) // beside it
	expect(maskOfVia(105)).toEqual({ top: null, bottom: null })
})
