import { describe, expect, it } from "vitest"
import type { PcbObject, PcbScene } from "../pcb/scene"
import type { Board3d } from "./board3d"
import { buildPaste } from "./paste"

const MIL = 1 / 0.0254 // mils per mm

function pad(x: number, y: number, w: number, h: number, paste: PcbObject["paste"], layer = "TOP"): PcbObject {
	return {
		id: 0, kind: "pad", layer, net: null, component: null, holes: [], bbox: [0, 0, 0, 0], at: [x, y], paste,
		prims: [{ t: "poly", rings: [[x - w / 2, y - h / 2, x + w / 2, y - h / 2, x + w / 2, y + h / 2, x - w / 2, y + h / 2]] }],
	} as PcbObject
}

const scene = (objects: PcbObject[]) => ({ objects, components: [] }) as unknown as PcbScene
const board = { stack: [{ kind: "copper", top: 0, bottom: 1.4 }, { kind: "copper", top: 61.6, bottom: 63 }] } as unknown as Board3d
const frame = { cx: 0, cy: 0, thickness: 1.6 }

function zRange(p: Float32Array) {
	let lo = Infinity, hi = -Infinity
	for (let i = 2; i < p.length; i += 3) (lo = Math.min(lo, p[i]!)), (hi = Math.max(hi, p[i]!))
	return [lo, hi]
}

describe("buildPaste", () => {
	// a 0603 pad: 0.9 x 0.95 mm
	const top = pad(0, 0, 0.9 * MIL, 0.95 * MIL, { top: 0, bottom: null })

	it("puts a stencil brick of the stencil's thickness on the pad's copper face", () => {
		const m = buildPaste(scene([top]), board, frame, { mode: "stencil", thickness: 0.12 })
		expect(m.deposits).toBe(1)
		const [lo, hi] = zRange(m.positions)
		expect(lo).toBeCloseTo(0, 5) // the top copper's face: z = 0 here
		expect(hi).toBeGreaterThan(0.11)
		expect(hi).toBeLessThan(0.14)
		const xs = [...m.positions].filter((_, i) => i % 3 === 0)
		expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.9 + 0.02) // within the opening
	})

	it("follows the thickness", () => {
		const [, hi] = zRange(buildPaste(scene([top]), board, frame, { thickness: 0.08 }).positions)
		expect(hi).toBeLessThan(0.095)
	})

	it("grows or shrinks the opening by the expansion", () => {
		const shrunk = buildPaste(scene([pad(0, 0, 0.9 * MIL, 0.95 * MIL, { top: -0.1 * MIL, bottom: null })]), board, frame)
		const xs = [...shrunk.positions].filter((_, i) => i % 3 === 0)
		expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(0.72)
	})

	it("hangs bottom-side paste below the board", () => {
		const m = buildPaste(scene([pad(0, 0, 0.9 * MIL, 0.95 * MIL, { top: null, bottom: 0 }, "BOTTOM")]), board, frame)
		const [lo, hi] = zRange(m.positions)
		expect(hi).toBeCloseTo(-63 * 0.0254, 5)
		expect(lo).toBeLessThan(-63 * 0.0254 - 0.11)
	})

	it("leaves out pads without paste", () => {
		expect(buildPaste(scene([pad(0, 0, 40, 40, { top: null, bottom: null }), pad(0, 0, 40, 40, undefined)]), board, frame).deposits).toBe(0)
	})

	it("dispenses beads that stay on a narrow pad and stand up from the copper", () => {
		const m = buildPaste(scene([pad(0, 0, 0.25 * MIL, 0.7 * MIL, { top: 0, bottom: null })]), board, frame, { mode: "dispensed" })
		expect(m.deposits).toBe(1)
		const [lo, hi] = zRange(m.positions)
		expect(lo).toBeCloseTo(0, 5)
		expect(hi).toBeGreaterThan(0.05)
		const ys = [...m.positions].filter((_, i) => i % 3 === 1)
		expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(0.7)
	})
})
