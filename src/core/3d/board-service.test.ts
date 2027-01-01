// The 3D worker's answers, and what a page's hooks change in them.
import { expect, test } from "vitest"
import { kicadBoard, openBoard } from "../parse/board"
import { buildProjectData, getPcbScene } from "../parse/project-data"
import { atoms, child, type SNode } from "../kicad/sexpr"
import { buildBoardGeometry, type GeoMesh } from "./board-geometry"
import { boardService } from "./board-service"

const model = "${LIB}/R.step"
const text = `(kicad_pcb (version 20260206) (general (thickness 1.6))
	(layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "B.Mask" user) (5 "F.SilkS" user "F.Silkscreen") (25 "Edge.Cuts" user))
	(gr_rect (start 100 100) (end 140 130) (stroke (width 0.1) (type solid)) (fill no) (layer "Edge.Cuts") (uuid "e"))
	(gr_line (start 102 120) (end 110 120) (stroke (width 0.2) (type solid)) (layer "F.SilkS") (uuid "l"))
	(segment (start 105 105) (end 120 105) (width 0.25) (layer "F.Cu") (net "A") (uuid "s"))
	(footprint "R" (layer "F.Cu") (uuid "f") (at 120 115) (property "Reference" "R1" (at 0 1) (layer "F.SilkS") (uuid "r") (effects (font (size 1 1) (thickness 0.15)))) (model "${model}" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0))))
)`
const bytes = new TextEncoder().encode(text)
const where = { boardPath: "b.kicad_pcb", files: [] }
const drawn = (m: GeoMesh) => [m.role, m.layer, m.kind, m.positions.length]

test("no hooks: the board's own geometry", () => {
	const s = boardService()
	s.open(bytes)
	const doc = openBoard(bytes), b = doc.board3d(null)
	b.silkClearance = 0.15
	expect(s.geometry(0.15).map(m => drawn(m.mesh!))).toEqual(buildBoardGeometry(doc.scene(), b).meshes.map(drawn))
	expect(s.boardBytes()).toBeNull() // (opened from a whole file)
})

// Bytes "move" take the silkscreen line elsewhere in the board that is open.
const open = (b: Uint8Array, before: ReturnType<typeof openBoard> | null) => {
	if (new TextDecoder().decode(b) !== "move") return null
	const root = before!.tree!
	const line = (n: SNode): SNode => ({ ...n, args: n.args.map(a => (typeof a !== "string" && a.name === "end" ? { ...a, args: ["115", "120"] } : a)) })
	return kicadBoard({ ...root, args: root.args.map(a => (typeof a !== "string" && a.name === "gr_line" ? line(a) : a)) }, before, () => new TextEncoder().encode("whole"))
}
const move = new TextEncoder().encode("move")

test("open: what it does not know is read as a board; its own next version builds only what changed", () => {
	const s = boardService({ open })
	s.open(bytes, where, undefined, 1)
	expect(s.geometry(0.15).every(m => m.mesh)).toBe(true)
	s.open(move, where, undefined, 2)
	expect(s.geometry(0.15).flatMap(m => (m.mesh ? [`${m.mesh.role} ${m.mesh.kind}`] : []))).toEqual(["silk track"])
	expect(new TextDecoder().decode(s.boardBytes()!)).toBe("whole")
	expect(s.highlight([0], 1)).toEqual([]) // (object numbers of the version before)
})

test("open: the sheets' side takes the same bytes", () => {
	const project = (pcb: Uint8Array) => buildProjectData({ instances: [], designatorFormat: "", sheets: [], pcb }, open)
	expect(project(bytes).errors).toEqual([])
	const before = getPcbScene()!
	expect(project(move).errors).toEqual([])
	const line = (s: typeof before) => s.objects.find(o => o.layer === "TOPOVERLAY" && o.component === null)!
	expect(line(getPcbScene()!).bbox).not.toEqual(line(before).bbox)
	expect(child(openBoard(bytes).tree, "segment") && atoms(child(openBoard(bytes).tree, "gr_line")).length).toBe(0)
})

test("findModel: its own place for a model, none at all, or looked for as ever", () => {
	const keys = (found: string | null | undefined) => boardService({ findModel: () => found }).open(bytes, { ...where, files: ["lib/R.step"] }).models.map(m => m.key)
	expect(keys("file:elsewhere/R.step")).toEqual(["file:elsewhere/R.step"])
	expect(keys(null)).toEqual([])
	expect(keys(undefined)).toEqual(["file:lib/R.step"])
})

test("findModel is given the path as the footprint has it, and the page's own extra", () => {
	const asked: unknown[] = []
	boardService({ findModel: (path, w) => (asked.push(path, w?.extra), null) }).open(bytes, { ...where, extra: 7 })
	expect(asked).toEqual([model, 7])
})

test("modelStamp: for files, else they can not be told apart", () => {
	const files = { ...where, files: ["lib/R.step"] }
	const plain = boardService(), told = boardService({ modelStamp: key => `${key}@9` })
	plain.open(bytes, files)
	told.open(bytes, files)
	expect(plain.modelStamps()).toEqual([null])
	expect(told.modelStamps()).toEqual(["file:lib/R.step@9"])
})

test("a next version that can not be read leaves the one before as it was", () => {
	const broken = (b: Uint8Array, before: ReturnType<typeof openBoard> | null) => (b.length ? null : { ...before!, scene: () => ({ ...before!.scene(), objects: [] }), board3d: () => { throw new Error("no") } })
	const s = boardService({ open: broken })
	s.open(bytes, where, undefined, 1)
	const id = openBoard(bytes).scene().objects.find(o => o.net === "A")!.id
	const before = s.highlight([id], 1)
	expect(before.length).toBeGreaterThan(0)
	expect(() => s.open(new Uint8Array(), where, undefined, 2)).toThrow("no")
	expect(s.highlight([id], 1).map(drawn)).toEqual(before.map(drawn))
	expect(s.geometry(0.15).every(m => m.mesh)).toBe(true)
})
