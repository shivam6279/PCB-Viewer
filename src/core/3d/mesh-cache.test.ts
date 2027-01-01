// An edit rebuilds only the meshes it touches, and what is kept is what a fresh build would give.
import { expect, test } from "vitest"
import { openBoard } from "../parse/board"
import { buildBoardGeometry, buildBoardMeshes, MeshCache, outerLayers, type GeoMesh } from "./board-geometry"

const board = `(kicad_pcb (version 20260206) (generator "pcbnew") (general (thickness 1.6))
	(layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "B.Mask" user) (5 "F.SilkS" user "F.Silkscreen") (7 "B.SilkS" user "B.Silkscreen") (25 "Edge.Cuts" user))
	(gr_rect (start 100 100) (end 140 130) (stroke (width 0.1) (type solid)) (fill no) (layer "Edge.Cuts") (uuid "e"))
	(gr_text "REV A" (at TEXT 110 0) (layer "F.SilkS") (uuid "t") (effects (font (size 1 1) (thickness 0.15))))
	(gr_line (start 102 120) (end 110 120) (stroke (width 0.2) (type solid)) (layer "F.SilkS") (uuid "l"))
	(segment (start 105 105) (end TRACK 105) (width 0.25) (layer "F.Cu") (net "A") (uuid "s1"))
	(segment (start 105 125) (end 130 125) (width 0.25) (layer "B.Cu") (net "A") (uuid "s2"))
	(via (at VIA 115) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net "A") (uuid "v"))
)`
const open = (values: Record<string, string>) => {
	const text = Object.entries({ TEXT: "120", TRACK: "130", VIA: "115", ...values }).reduce((t, [k, v]) => t.replaceAll(k, v), board)
	const doc = openBoard(new TextEncoder().encode(text))
	return [doc.scene(), doc.board3d(null)] as const
}
const name = (m: GeoMesh) => `${m.role} ${m.layer} ${m.kind}`

// The meshes after an edit, put together as the page does; what was built anew, by name.
function edit(change: Record<string, string>) {
	const cache = new MeshCache()
	const first = new Map(buildBoardMeshes(...open({}), cache).map(b => [b.id, b.mesh!]))
	const next = buildBoardMeshes(...open(change), cache)
	return { rebuilt: next.flatMap(b => (b.mesh ? [name(b.mesh)] : [])), meshes: next.map(b => b.mesh ?? first.get(b.id)!), fresh: buildBoardGeometry(...open(change)).meshes }
}

test("nothing changed: nothing is built", () => {
	const { rebuilt, meshes, fresh } = edit({})
	expect(rebuilt).toEqual([])
	expect(meshes).toEqual(fresh)
	expect(fresh.length).toBeGreaterThan(8)
})

test("a silkscreen text moved: only that mesh", () => {
	const { rebuilt, meshes, fresh } = edit({ TEXT: "112" })
	expect(rebuilt).toEqual(["silk TOPOVERLAY text"])
	expect(meshes).toEqual(fresh)
})

test("a track moved: only that layer's tracks", () => {
	const { rebuilt, meshes, fresh } = edit({ TRACK: "125" })
	expect(rebuilt).toEqual(["copper TOP track"])
	expect(meshes).toEqual(fresh)
})

test("a via moved: everything its hole goes through", () => {
	const { rebuilt, meshes, fresh } = edit({ VIA: "125" })
	expect(rebuilt).toContain("barrel MULTILAYER via")
	expect(rebuilt).toContain("dielectric SURFACE-TOP ")
	expect(rebuilt).not.toContain("silk TOPOVERLAY text")
	expect(meshes).toEqual(fresh)
})

test("a build that failed is not what the next is compared with", () => {
	const cache = new MeshCache()
	const [scene, b3d] = open({})
	expect(() => buildBoardMeshes({ ...scene, components: scene.components, get objects(): never { throw new Error("no") } }, b3d, cache)).toThrow()
	expect(buildBoardMeshes(scene, b3d, cache).every(b => b.mesh !== null)).toBe(true)
})

test("tracks that touch stay one piece, one far from them is its own", () => {
	const track = (id: string, x1: number, x2: number, y: number) => `(segment (start ${x1} ${y}) (end ${x2} ${y}) (width 0.25) (layer "F.Cu") (net "A") (uuid "${id}"))`
	const tris = (...tracks: string[]) => {
		const doc = openBoard(new TextEncoder().encode(board.replace(/TEXT|VIA/g, "120").replace("TRACK", "130").trimEnd().replace(/\)$/, tracks.join(" ") + ")")))
		return buildBoardGeometry(doc.scene(), doc.board3d(null)).meshes.find(m => name(m) === "copper TOP track")!
	}
	const one = tris(), on = tris(track("x", 110, 120, 105)), far = tris(track("x", 105, 130, 112))
	expect(on.index.length).toBe(one.index.length) // (all of it lies in the first)
	expect(far.index.length).toBe(one.index.length * 2)
})

const padded = (margin: number) => {
	const pad = `(footprint "P" (layer "F.Cu") (uuid "p") (at 112 118) (pad "1" smd circle (at 0 0) (size 3 3) (layers "F.Cu" "F.Mask") (uuid "p1")) (pad "" smd circle (at -6 2) (size 1 1) (layers "F.Mask") (solder_mask_margin ${margin}) (uuid "p2")))`
	const doc = openBoard(new TextEncoder().encode(board.replace("TEXT", "120").replace("TRACK", "130").replace("VIA", "115").trimEnd().replace(/\)$/, pad + ")")))
	return [doc.scene(), doc.board3d(null)] as const
}

test("the export's curves are as fine as asked, whatever was made of the board before", () => {
	const layers = (b: ReturnType<typeof padded>, tolerance: number) => outerLayers(...b, { viaHoles: true, exposedOnly: true, tolerance })
	const used = padded(0), fine = layers(padded(0), 0.05), draft = layers(padded(0), 1)
	expect(layers(used, 1)).toEqual(draft)
	expect(layers(used, 0.05)).toEqual(fine)
	expect(layers(used, 1)).toEqual(draft)
	expect(fine).not.toEqual(draft)
})

test("the margin of a pad that is only a mask opening: the silkscreen kept off it goes with it", () => {
	const cache = new MeshCache()
	buildBoardMeshes(...padded(0), cache)
	expect(buildBoardMeshes(...padded(0.8), cache).flatMap(b => (b.mesh ? [name(b.mesh)] : []))).toContain("silk TOPOVERLAY track")
})
