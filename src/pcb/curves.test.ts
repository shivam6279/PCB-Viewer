import { expect, test } from "vitest"
import { arcPoints, circleRing } from "../kicad/geometry"
import { kicadScene, parseKicadPcb } from "../kicad/pcb"
import { bodyContour } from "../3d/board3d"
import { CURVE_TOLERANCE } from "./curves"
import { contourRing, rectPoly } from "./scene"

// How far a closed ring's sides stray from a circle about (cx, cy), over the sides whose ends both lie on it.
function strays(ring: number[], cx: number, cy: number, r: number): { sides: number; off: number } {
	let sides = 0, off = 0
	const n = ring.length / 2
	for (let i = 0; i < n; i++) {
		const j = (i + 1) % n
		const [ax, ay, bx, by] = [ring[2 * i]!, ring[2 * i + 1]!, ring[2 * j]!, ring[2 * j + 1]!]
		if (Math.abs(Math.hypot(ax - cx, ay - cy) - r) > 1e-3 || Math.abs(Math.hypot(bx - cx, by - cy) - r) > 1e-3) continue
		sides++
		off = Math.max(off, r - Math.hypot((ax + bx) / 2 - cx, (ay + by) / 2 - cy))
	}
	return { sides, off }
}
const FINE = CURVE_TOLERANCE * 1.01

test("a contour's arcs are cut by their size: small or as large as a round board", () => {
	for (const r of [10, 100, 1600]) {
		const arc = (x: number, y: number, a0: number, a1: number) => ({ position: { x, y }, arc: { center: { x: 0, y: 0 }, radiusMils: r, startAngleDegrees: a0, endAngleDegrees: a1 } })
		const ring = contourRing({ vertices: [arc(r, 0, 0, 180), arc(-r, 0, 180, 360)] })
		const s = strays(ring, 0, 0, r)
		expect(s.sides).toBe(ring.length / 2) // closed, no point twice
		expect(s.off).toBeLessThan(FINE)
	}
})

test("a contour arc listed from its end runs clockwise, and straight corners stay as they are", () => {
	const ring = contourRing({
		vertices: [
			{ position: { x: 0, y: 0 } },
			{ position: { x: 0, y: 100 }, arc: { center: { x: 100, y: 100 }, radiusMils: 100, startAngleDegrees: 90, endAngleDegrees: 180 } },
			{ position: { x: 100, y: 200 } },
			{ position: { x: 200, y: 0 } },
			{ position: { x: 0, y: 0 } },
		],
	})
	expect(ring.slice(0, 4).map(v => Math.round(v * 1e6) / 1e6)).toEqual([0, 0, 0, 100])
	expect(ring.slice(-2)).toEqual([200, 0])
	const s = strays(ring, 100, 100, 100)
	expect(s.sides).toBeGreaterThan(20)
	expect(s.off).toBeLessThan(FINE)
	for (let i = 2; i < ring.length - 4; i += 2) expect(ring[i + 2]!).toBeGreaterThan(ring[i]!) // one way round
})

test("rounded pad corners, KiCad arcs and circles", () => {
	const pad = rectPoly(0, 0, 200, 100, 0, 40)
	if (pad.t !== "poly") throw new Error("not a polygon")
	expect(strays(pad.rings[0]!, 60, 10, 40).off).toBeLessThan(FINE)
	expect(strays(circleRing(0, 0, 1500), 0, 0, 1500).off).toBeLessThan(FINE)
	const arc = [1500, 0, ...arcPoints(0, 0, 1500, 0, 180), ...arcPoints(0, 0, -1500, 0, 180).slice(0, -2)]
	expect(strays(arc, 0, 0, 1500).sides).toBe(arc.length / 2)
	expect(strays(arc, 0, 0, 1500).off).toBeLessThan(FINE)
})

test("a body's round outline", () => {
	const items = Object.entries({ VX0: "200mil", VY0: "0mil", KIND0: "1", CX0: "0mil", CY0: "0mil", R0: "200mil", SA0: "0", EA0: "360" }).map(([key, value]) => ({ key, value }))
	const s = strays(bodyContour({ items })[0]!, 0, 0, 200)
	expect(s.sides).toBeGreaterThan(100)
	expect(s.off).toBeLessThan(FINE)
})

test("a KiCad board edge with arcs and a tiny curve closes, its arcs fine", () => {
	const text = `(kicad_pcb (version 20240108) (generator "pcbnew") (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
		(gr_arc (start 0 20) (mid -20 0) (end 0 -20) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts"))
		(gr_line (start 0 -20) (end 30 -20) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts"))
		(gr_line (start 30 -20) (end 30 19.9) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts"))
		(gr_curve (pts (xy 30 19.9) (xy 30 19.95) (xy 29.95 20) (xy 29.9 20)) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts"))
		(gr_line (start 29.9 20) (end 0 20) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts")))`
	const scene = kicadScene(parseKicadPcb(new TextEncoder().encode(text)))
	const mm = 1 / 0.0254
	expect(scene.bounds.map(v => Math.round((v / mm) * 100) / 100)).toEqual([-20, -20, 30, 20])
	expect(strays(scene.outline, 0, 0, 20 * mm).off).toBeLessThan(FINE)
	expect(scene.outline.length / 2).toBeGreaterThan(200)
	expect(scene.outlinePath!.filter(s => s.arc)).toHaveLength(1)
})
