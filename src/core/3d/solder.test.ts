import { describe, expect, test } from "vitest"
import type { PcbScene, Prim } from "../pcb/scene"
import type { Board3d } from "./board3d"
import type { StepMesh } from "./step-mesh"
import { MM } from "./frame"
import { buildSolder } from "./solder"

// A pin (half sizes in mm) through a plated hole of a 1.6 mm board, 1.5 mm out of the far side.
function solderOn(hole: Prim, hx: number, hy: number) {
	const z0 = -3.1, z1 = 2
	const corners = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]] as const
	const positions = new Float32Array([...corners.flatMap(([x, y]) => [x, y, z0]), ...corners.flatMap(([x, y]) => [x, y, z1])])
	const index = new Uint32Array([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, ...[0, 1, 2, 3].flatMap(i => [i, (i + 1) % 4, 4 + ((i + 1) % 4), i, 4 + ((i + 1) % 4), 4 + i])])
	const pad = {
		id: 0, kind: "pad", layer: "MULTILAYER", net: "A", component: 0, at: [0, 0], bbox: [-60, -60, 60, 60],
		prims: [{ t: "circle", x: 0, y: 0, r: 60 }], holes: [hole], span: ["TOP", "BOTTOM"], mask: { top: 0, bottom: 0 },
		pad: { name: "1", plated: true, smd: false, holeSize: 40, shape: "Round", sizeX: 120, sizeY: 120, rotation: 0 },
	}
	const scene = { bounds: [-500, -500, 500, 500], outline: [-500, -500, 500, -500, 500, 500, -500, 500], cutouts: [], layers: [], objects: [pad], components: [{ designator: "J1", side: "top" }] } as unknown as PcbScene
	const thickness = 1.6 / MM
	const board = {
		thickness,
		stack: [
			{ kind: "copper", key: "TOP", name: "", top: 0, bottom: 1.4, core: false },
			{ kind: "copper", key: "BOTTOM", name: "", top: thickness - 1.4, bottom: thickness, core: false },
		],
		bodies: [{ component: 0, model: "pin", side: "top", x: 0, y: 0, dz: 0, rx: 0, ry: 0, rz: 0, place: undefined }],
	} as unknown as Board3d
	const [joint] = buildSolder(scene, board, new Map([["pin", { positions, index } as unknown as StepMesh]]), { cx: 0, cy: 0, thickness: 1.6 })
	return joint!
}

// How far below the board the solder reaches at a place (mm); null: none there.
function reach({ positions: p, index }: { positions: Float32Array; index: Uint32Array }, x: number, y: number): number | null {
	let low: number | null = null
	for (let t = 0; t < index.length; t += 3) {
		const [a, b, c] = [index[t]! * 3, index[t + 1]! * 3, index[t + 2]! * 3]
		const side = (i: number, j: number) => (p[j]! - p[i]!) * (y - p[i + 1]!) - (p[j + 1]! - p[i + 1]!) * (x - p[i]!)
		const s = [side(b, c), side(c, a), side(a, b)], area = s[0]! + s[1]! + s[2]!
		if (Math.abs(area) < 1e-12 || !s.every(v => v / area >= -1e-9)) continue
		const z = (s[0]! * p[a + 2]! + s[1]! * p[b + 2]! + s[2]! * p[c + 2]!) / area
		if (z < -1.6) low = Math.max(low ?? 0, -1.6 - z)
	}
	return low
}

describe("through-hole solder", () => {
	test("meets a square pin along its flat sides, high up, and leaves no gap to it", () => {
		const s = solderOn({ t: "circle", x: 0, y: 0, r: 20 }, 0.32, 0.32)
		for (let k = 0; k < 24; k++) {
			const a = (k / 24) * Math.PI * 2, r = 0.33 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)))
			expect(reach(s, r * Math.cos(a), r * Math.sin(a))).toBeGreaterThan(0.8)
		}
	})
	test("fits a flat tab in a slot", () => {
		const s = solderOn({ t: "seg", x1: -20, y1: 0, x2: 20, y2: 0, w: 24 }, 0.6, 0.15)
		expect(reach(s, 0, 0.17)).toBeGreaterThan(0.8)
		expect(reach(s, 0.62, 0)).toBeGreaterThan(0.8)
	})
})

// Boxes (mm; x0, y0, z0, x1, y1, z1 over the copper) of a colour (linear) over one 2 x 1 mm surface-mount pad.
type Block = { box: [number, number, number, number, number, number]; rgb: [number, number, number] }
const TIN: Block["rgb"] = [0.6, 0.6, 0.6], PLASTIC: Block["rgb"] = [0.03, 0.03, 0.03]
function smdSolder(blocks: Block[], more: { objects?: object[]; expansion?: number } = {}) {
	const positions: number[] = [], colors: number[] = [], index: number[] = []
	for (const { box: [x0, y0, z0, x1, y1, z1], rgb } of blocks) {
		const first = positions.length / 3
		for (const z of [z0, z1]) for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) (positions.push(x!, y!, z), colors.push(...rgb.map(c => Math.round(c * 255)), 255))
		index.push(...[0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, ...[0, 1, 2, 3].flatMap(i => [i, (i + 1) % 4, 4 + ((i + 1) % 4), i, 4 + ((i + 1) % 4), 4 + i])].map(i => first + i))
	}
	const w = 1 / MM, h = 0.5 / MM
	const pad = {
		id: 0, kind: "pad", layer: "TOP", net: "A", component: 0, at: [0, 0], bbox: [-w, -h, w, h],
		prims: [{ t: "poly", rings: [[-w, -h, w, -h, w, h, -w, h]] }], holes: [], mask: { top: more.expansion ?? 0, bottom: null }, paste: { top: 0, bottom: null },
		pad: { name: "1", plated: true, smd: true, holeSize: 0, shape: "Rectangular", sizeX: 2 * w, sizeY: 2 * h, rotation: 0 },
	}
	const scene = { bounds: [-500, -500, 500, 500], outline: [-500, -500, 500, -500, 500, 500, -500, 500], cutouts: [], layers: [], objects: [pad, ...(more.objects ?? [])], components: [{ designator: "U1", side: "top" }] } as unknown as PcbScene
	const board = {
		thickness: 63,
		stack: [
			...(more.expansion ? [{ kind: "mask", key: "TOPSOLDER", name: "", top: -0.4, bottom: 0, core: false }] : []),
			{ kind: "copper", key: "TOP", name: "", top: 0, bottom: 1.4, core: false },
			{ kind: "copper", key: "BOTTOM", name: "", top: 61.6, bottom: 63, core: false },
		],
		bodies: [{ component: 0, model: "part", side: "top", x: 0, y: 0, dz: 0, rx: 0, ry: 0, rz: 0 }],
	} as unknown as Board3d
	const mesh = { positions: new Float32Array(positions), colors: new Uint8Array(colors), index: new Uint32Array(index) } as unknown as StepMesh
	const { positions: p, index: tris } = buildSolder(scene, board, new Map([["part", mesh]]), { cx: 0, cy: 0, thickness: 1.6 })[0]!
	return (x: number, y: number) => {
		let high = 0
		for (let t = 0; t < tris.length; t += 3) {
			const [a, b, c] = [tris[t]! * 3, tris[t + 1]! * 3, tris[t + 2]! * 3]
			const side = (i: number, j: number) => (p[j]! - p[i]!) * (y - p[i + 1]!) - (p[j + 1]! - p[i + 1]!) * (x - p[i]!)
			const s = [side(b, c), side(c, a), side(a, b)], area = s[0]! + s[1]! + s[2]!
			if (Math.abs(area) < 1e-12 || !s.every(v => v / area >= -1e-9)) continue
			high = Math.max(high, (s[0]! * p[a + 2]! + s[1]! * p[b + 2]! + s[2]! * p[c + 2]!) / area)
		}
		return high
	}
}

describe("surface-mount solder", () => {
	test("rises up every side of a lead, never over its top, and is thin at the pad's edge", () => {
		const at = smdSolder([{ box: [-0.4, -0.2, 0.01, 0.4, 0.2, 0.2], rgb: TIN }])
		for (const [x, y] of [[0.41, 0], [-0.41, 0], [0, 0.21], [0, -0.21]] as const) {
			expect(at(x, y)).toBeGreaterThan(0.12)
			expect(at(x, y)).toBeLessThan(0.2)
		}
		expect(at(0.99, 0)).toBeLessThan(0.08)
	})
	test("a pad under several pins has a joint at each, and plastic just over the board is no pin", () => {
		const at = smdSolder([
			{ box: [-0.8, -0.3, 0.01, -0.5, 0.1, 0.2], rgb: TIN },
			{ box: [0.5, -0.3, 0.01, 0.8, 0.1, 0.2], rgb: TIN },
			{ box: [-2, 0, 0.07, 2, 2, 1], rgb: PLASTIC },
		])
		expect(at(-0.65, -0.31)).toBeGreaterThan(0.12)
		expect(at(0.65, -0.31)).toBeGreaterThan(0.12)
		expect(at(0, -0.2)).toBeLessThan(0.05)
	})
	test("climbs the pin, not what stands above it", () => {
		const at = smdSolder([{ box: [-0.4, -0.2, 0.01, 0.4, 0.2, 0.2], rgb: TIN }, { box: [-0.4, -0.2, 0.6, 0.4, 0.2, 8], rgb: TIN }])
		expect(at(0.41, 0)).toBeGreaterThan(0.12)
		expect(at(0.41, 0)).toBeLessThan(0.2)
	})
	test("a lens standing on its contact is not climbed", () => {
		const at = smdSolder([{ box: [-0.5, -0.3, 0.01, 0.5, 0.3, 0.1], rgb: TIN }, { box: [-0.3, -0.3, 0.09, 0.5, 0.3, 0.5], rgb: [0.5, 0.52, 0.56] }])
		for (const [x, y] of [[0.51, 0], [-0.4, 0], [0, 0.31]] as const) expect(at(x, y)).toBeLessThan(0.11)
	})
	test("a body's plain wall over the pads of several pins is not climbed", () => {
		const other = { id: 1, kind: "pad", layer: "TOP", net: "B", component: 0, at: [100, 0], bbox: [60, -20, 140, 20], prims: [{ t: "poly", rings: [[60, -20, 140, -20, 140, 20, 60, 20]] }], holes: [], mask: { top: 0, bottom: null }, paste: { top: 0, bottom: null }, pad: { name: "2", plated: true, smd: true, holeSize: 0, shape: "Rectangular", sizeX: 80, sizeY: 40, rotation: 0 } }
		const at = smdSolder([{ box: [-2, 0, 0.01, 5, 3, 1], rgb: PLASTIC }], { objects: [other] })
		expect(at(0, -0.02)).toBeLessThan(0.12)
		expect(at(0, -0.02)).toBeGreaterThan(0.03)
	})
	test("copper of its net bared round the pad by the mask's expansion is wetted, other nets' is not", () => {
		const pour = (net: string, x: number) => ({ id: 2, kind: "region", layer: "TOP", net, component: null, bbox: [x, -10, x + 40, 10], prims: [{ t: "poly", rings: [[x, -10, x + 40, -10, x + 40, 10, x, 10]] }], holes: [] })
		const half = 1 / MM
		const lead: Block[] = [{ box: [-0.4, -0.2, 0.01, 0.4, 0.2, 0.2], rgb: TIN }]
		const at = smdSolder(lead, { expansion: 4, objects: [pour("A", half - 1), pour("B", -half - 40.5)] })
		expect(at((half + 2) * MM, 0)).toBeGreaterThan(0.01) // the net's own, in the opening
		expect(at((half + 6) * MM, 0)).toBe(0) // under the mask
		expect(at((-half - 2) * MM, 0)).toBe(0) // another net's
		expect(at(0, (0.5 / MM + 2) * MM)).toBe(0) // no copper there
	})
	test("a pour with many corners all round the pad is wetted on every side", () => {
		const ring = Array.from({ length: 200 }, (_, i) => (i / 200) * Math.PI * 2).flatMap(a => [400 * Math.cos(a), 400 * Math.sin(a)])
		const pour = { id: 2, kind: "region", layer: "TOP", net: "A", component: null, bbox: [-400, -400, 400, 400], prims: [{ t: "poly", rings: [ring] }], holes: [] }
		const at = smdSolder([{ box: [-0.4, -0.2, 0.01, 0.4, 0.2, 0.2], rgb: TIN }], { expansion: 4, objects: [pour] })
		for (const [x, y] of [[1.05, 0], [-1.05, 0], [0, 0.55], [0, -0.55]] as const) expect(at(x, y)).toBeGreaterThan(0.01)
		for (const [x, y] of [[1.15, 0], [-1.15, 0], [0, 0.65], [0, -0.65]] as const) expect(at(x, y)).toBe(0)
	})
})
