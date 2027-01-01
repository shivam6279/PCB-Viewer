import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"
import occtFactory from "occt-import-js"
import type { GeoMesh } from "../board-geometry"
import { exportHeights, exportPreview, exportStep } from "./export-step"
import { DEFAULT_STEP_OPTIONS, estimateBytes, stepStyle, type StepEstimate } from "./options"
import { SAMPLE_MODELS, sampleBoard } from "./sample-board"
import { partSizes, smallParts } from "./small-parts"
import type { StepMesh } from "../step-mesh"

const { scene, board } = sampleBoard()
const MM = 0.0254

const zRange = (m: GeoMesh) => {
	let lo = Infinity, hi = -Infinity
	for (let i = 2; i < m.positions.length; i += 3) {
		lo = Math.min(lo, m.positions[i]!)
		hi = Math.max(hi, m.positions[i]!)
	}
	return [lo, hi]
}
const layersOf = (meshes: GeoMesh[]) => meshes.map(m => `${m.role}:${m.layer}`).sort()

test("the preview is the export's own layers at the export's heights, the board's top face at z = 0", () => {
	const meshes = exportPreview(scene, board, DEFAULT_STEP_OPTIONS)
	// The patch's top layers (its bottom has only the plated pads' copper and the mask).
	expect(layersOf(meshes)).toEqual(expect.arrayContaining(["barrel:MULTILAYER", "copper:TOP", "dielectric:SURFACE-TOP", "mask:BOTTOMSOLDER", "mask:TOPSOLDER", "silk:TOPOVERLAY"]))
	const { heights } = exportHeights(board, true)
	const t = board.thickness * MM
	const at = (role: string, layer: string) => zRange(meshes.find(m => m.role === role && m.layer === layer)!)
	const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]! - t, 6))
	close(at("dielectric", "SURFACE-TOP"), heights.board)
	close(at("copper", "TOP"), heights.topCopper)
	close(at("mask", "TOPSOLDER"), heights.topMask)
	close(at("silk", "TOPOVERLAY"), heights.topSilk)
	close(at("barrel", "MULTILAYER"), [0, t])
})

test("the preview leaves out what the export leaves out: no mask, no copper", () => {
	const bare = exportPreview(scene, board, { ...DEFAULT_STEP_OPTIONS, mask: false, copper: false })
	expect(bare.some(m => m.role === "mask" || m.role === "copper")).toBe(false)
	// Without the mask the board is the whole thickness, the copper on it.
	const unmasked = exportPreview(scene, board, { ...DEFAULT_STEP_OPTIONS, mask: false })
	const boardZ = zRange(unmasked.find(m => m.role === "dielectric")!)
	expect(boardZ[0]).toBeCloseTo(-board.thickness * MM, 6)
	expect(boardZ[1]).toBeCloseTo(0, 6)
	expect(zRange(unmasked.find(m => m.layer === "TOP")!)[0]).toBeCloseTo(0, 6)
})

test("all the copper under the mask is more copper than only what its openings show", () => {
	const triangles = (copperUnderMask: boolean) => exportPreview(scene, board, { ...DEFAULT_STEP_OPTIONS, copperUnderMask }).filter(m => m.role === "copper").reduce((n, m) => n + m.index.length, 0)
	expect(triangles(true)).toBeGreaterThan(triangles(false))
})

test("drilled vias are holes through the preview's board too", () => {
	const holes = (viaHoles: boolean) => exportPreview(scene, board, { ...DEFAULT_STEP_OPTIONS, viaHoles }).find(m => m.role === "dielectric")!.index.length
	expect(holes(true)).toBeGreaterThan(holes(false))
})

// A model mesh of one box, w x d x h mm.
const box = (w: number, d: number, h: number): StepMesh => ({ positions: new Float32Array([0, 0, 0, w, d, h]), normals: new Float32Array(6), colors: new Uint8Array(8), index: new Uint32Array() })

test("small parts: surface-mount parts under the size every way; through-hole parts always stay", () => {
	// R1 (the 0603, component 0) is surface-mount; J1 (the header, component 1) is through-hole.
	const models = new Map<string, StepMesh | null>([
		[SAMPLE_MODELS.resistor.key, box(1.6, 0.8, 0.5)],
		[SAMPLE_MODELS.header.key, box(5, 2.5, 8)],
	])
	const sizes = partSizes(scene, board, models)
	expect([...sizes.keys()]).toEqual([0])
	expect(sizes.get(0)).toBeCloseTo(1.6, 5)
	expect([...smallParts(sizes, 2)]).toEqual([0])
	expect([...smallParts(sizes, 1.5)]).toEqual([])
	// No model: the stored outline and height count.
	const outlined = partSizes(scene, { ...board, bodies: board.bodies.map(b => ({ ...b, model: null })) }, new Map())
	expect(outlined.get(0)).toBeGreaterThan(0)
	expect(outlined.has(1)).toBe(false)
})

test("parts left out are not in the file, and not in its estimated size", () => {
	const models = new Map<string, Uint8Array | null>()
	for (const m of Object.values(SAMPLE_MODELS)) models.set(m.key, new Uint8Array(readFileSync(fileURLToPath(m.url))))
	const all = exportStep(scene, board, models, "Preview", DEFAULT_STEP_OPTIONS)
	const some = exportStep(scene, board, models, "Preview", DEFAULT_STEP_OPTIONS, { skipParts: new Set([0]) })
	expect(all.parts).toBe(2)
	expect(some.parts).toBe(1)
	const text = new TextDecoder("latin1").decode(some.bytes)
	expect(text).not.toMatch(/=MANIFOLD_SOLID_BREP\('R1'/)
	expect(text).toMatch(/=MANIFOLD_SOLID_BREP\('J1'/)
	const e = { base: 100, parts: 1000, partWeights: [1, 3] } as StepEstimate
	const none: StepEstimate = { ...e, copper: 0, mask: 0, copperAndMask: 0, allCopperAndMask: 0, platedHoles: 0, viaBarrels: 0, silkscreen: 0, viaHoles: 0 }
	const o = { ...DEFAULT_STEP_OPTIONS, copper: false, mask: false, platedHoles: false, silkscreen: false }
	expect(estimateBytes(none, o)).toBe(1100)
	expect(estimateBytes(none, o, new Set([0]))).toBe(850)
})

// Every edge of a file's solids used by exactly two faces, once each way: closed shells, as CAD needs.
function edgeUses(text: string): { edges: number; bad: number } {
	const uses = new Map<string, string[]>()
	for (const m of text.matchAll(/ORIENTED_EDGE\('',\*,\*,#(\d+),\.([TF])\.\)/g)) uses.set(m[1]!, [...(uses.get(m[1]!) ?? []), m[2]!])
	let bad = 0
	for (const u of uses.values()) if (u.length !== 2 || u[0] === u[1]) bad++
	return { edges: uses.size, bad }
}

const bareBoard = { ...DEFAULT_STEP_OPTIONS, parts: false, silkscreen: false, platedHoles: false }

test("painted pads and the board colour: one closed board solid, its faces split and coloured", async () => {
	const text = (o: object) => new TextDecoder("latin1").decode(exportStep(scene, board, new Map(), "Preview", { ...bareBoard, ...o }).bytes)
	for (const o of [
		{ copper: false, maskStyle: "colour" },
		{ copperStyle: "painted", maskStyle: "colour" },
		{ copperStyle: "painted", mask: false },
		{ copperStyle: "painted", maskStyle: "colour", viaHoles: true },
		{ copperStyle: "painted", maskStyle: "colour", platedHoles: true },
	]) {
		const t = text(o)
		if (!("platedHoles" in o)) expect(t.match(/MANIFOLD_SOLID_BREP/g)?.length, JSON.stringify(o)).toBe(1)
		const uses = edgeUses(t)
		expect(uses.bad, JSON.stringify(o)).toBe(0)
		expect(uses.edges).toBeGreaterThan(0)
	}
	// The colours: the mask's on the board's faces, the copper's on the pads; none with the board colour alone.
	const mask = board.colors.topMask.map(c => c.toFixed(3)), copper = board.colors.copper.map(c => c.toFixed(3))
	const colours = (t: string) => [...t.matchAll(/COLOUR_RGB\('',([^,]+),([^,]+),([^)]+)\)/g)].map(m => [m[1], m[2], m[3]].map(v => Number(v).toFixed(3)).join())
	expect(colours(text({ copper: false, maskStyle: "colour" }))).toContain(mask.join())
	expect(colours(text({ copper: false, maskStyle: "colour" }))).not.toContain(copper.join())
	expect(colours(text({ copperStyle: "painted", maskStyle: "colour" }))).toEqual(expect.arrayContaining([mask.join(), copper.join()]))
	// It reads back whole, at the board's full thickness, as light as the bare board.
	const occt = await occtFactory()
	const painted = exportStep(scene, board, new Map(), "Preview", { ...bareBoard, copperStyle: "painted", maskStyle: "colour" }).bytes
	const r = occt.ReadStepFile(painted, { linearUnit: "millimeter" })
	expect(r.success).toBe(true)
	let lo = Infinity, hi = -Infinity
	for (const m of r.meshes) for (let i = 2; i < m.attributes.position.array.length; i += 3) (lo = Math.min(lo, m.attributes.position.array[i]!)), (hi = Math.max(hi, m.attributes.position.array[i]!))
	expect(hi - lo).toBeCloseTo(board.thickness * MM, 3)
	const solid = exportStep(scene, board, new Map(), "Preview", bareBoard).bytes
	expect(painted.length).toBeLessThan(solid.length)
}, 30_000)

test("solid copper keeps a solid mask; painted pads take the board colour", () => {
	const s = (o: object) => stepStyle({ ...DEFAULT_STEP_OPTIONS, ...o })
	expect(s({ maskStyle: "colour" })).toMatchObject({ solidCopper: true, solidMask: true, colourMask: false })
	expect(s({ copper: false, maskStyle: "colour" })).toMatchObject({ solidMask: false, colourMask: true })
	expect(s({ copperStyle: "painted", maskStyle: "solid" })).toMatchObject({ paintedCopper: true, colourMask: true, solidMask: false })
	expect(s({ copperStyle: "painted", mask: false })).toMatchObject({ paintedCopper: true, colourMask: false, solidMask: false })
})

test("the preview paints what the file paints", () => {
	const meshes = exportPreview(scene, board, { ...DEFAULT_STEP_OPTIONS, copperStyle: "painted", maskStyle: "colour" })
	expect(meshes.some(m => m.role === "copper" || m.role === "mask")).toBe(false)
	expect(layersOf(meshes.filter(m => m.role === "paint"))).toEqual(expect.arrayContaining(["paint:TOP", "paint:TOPSOLDER", "paint:BOTTOMSOLDER"]))
	const boardZ = zRange(meshes.find(m => m.role === "dielectric")!)
	expect(boardZ[0]).toBeCloseTo(-board.thickness * MM, 6)
	expect(zRange(meshes.find(m => m.layer === "TOPSOLDER")!)).toEqual([0, 0])
})
