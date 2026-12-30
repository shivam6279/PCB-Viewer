// The 3D view's own worker: it parses the board again from its bytes and builds everything 3D from it
// (the stack and bodies, the layered geometry, the embedded STEP files, highlight geometry), so this
// heavy work never queues in front of the schematic and PCB views on the parse worker. The scene is
// built by the same code from the same bytes, so its object ids match the main scene's.
import { expose, transfer } from "comlink"
import { BufferAttribute, BufferGeometry } from "three"
import { MeshBVH } from "three-mesh-bvh"
import { openBoard, type OpenBoard } from "../parse/board"
import type { PcbScene } from "../pcb/scene"
import type { ModelFiles } from "../kicad/board3d"
import { fetchLibraryModel } from "../kicad/library-models"
import type { Board3d } from "./board3d"
import { exposeVias } from "./exposed-vias"
import { buildBoardGeometry, buildHighlightGeometry, silkMeshes, type GeoMesh } from "./board-geometry"
import { estimateStep, exportPreview, exportStep, type StepEstimate, type StepExportOptions } from "./step-export/export-step"
import type { StepQuality } from "./step-export/options"

let doc: OpenBoard | null = null
// Reads a file of the project (a KiCad board's model files), on the page.
type ReadFile = (path: string) => Promise<Uint8Array>
let readFile: ReadFile | null = null
let scene: PcbScene | null = null
let board: Board3d | null = null
let models: Map<string, Uint8Array | null> | null = null // the embedded STEP files, read once asked for
const estimates = new Map<StepQuality, StepEstimate>()

const buffersOf = (meshes: GeoMesh[]) => meshes.flatMap(m => [m.positions.buffer, m.normals.buffer, m.index.buffer, ...(m.edges ? [m.edges.buffer] : []), ...(m.bvh?.roots ?? [])] as ArrayBuffer[])

// Each mesh's ray-test tree, built here rather than on the page (~1 s for Cubli). Building it reorders
// the triangles, so the mesh takes the tree's index.
function withBvh(m: GeoMesh): GeoMesh {
	const g = new BufferGeometry()
	g.setAttribute("position", new BufferAttribute(m.positions, 3))
	g.setIndex(new BufferAttribute(m.index, 1))
	const { index, ...tree } = MeshBVH.serialize(new MeshBVH(g), { cloneBuffers: false })
	return { ...m, index: index as Uint32Array, bvh: tree }
}

const api = {
	open(bytes: Uint8Array, where?: ModelFiles, read?: ReadFile): Board3d {
		doc = openBoard(bytes)
		scene = exposeVias(doc.scene())
		board = doc.board3d(where ?? null)
		readFile = read ?? null
		models = null
		estimates.clear()
		return board
	},
	geometry(silkClearance: number) {
		if (!scene || !board) throw new Error("No board open")
		clearSilk(silkClearance)
		const g = buildBoardGeometry(scene, board)
		g.meshes = g.meshes.map(withBvh)
		return transfer(g, buffersOf(g.meshes))
	},
	// The silkscreen alone again, this far (mm) from bare copper.
	silkscreen(clearance: number) {
		if (!scene || !board) throw new Error("No board open")
		clearSilk(clearance)
		const meshes = silkMeshes(scene, board).map(withBvh)
		return transfer(meshes, buffersOf(meshes))
	},
	async stepModel(key: string) {
		const bytes = await modelBytes(key)
		return bytes ? transfer(bytes, [bytes.buffer as ArrayBuffer]) : null
	},
	// The board as a STEP assembly (see exportStep), every embedded model read from the board; the parts
	// skipped (component indexes) left out.
	async exportStep(name: string, options: StepExportOptions, skipParts: number[] = []) {
		if (!doc || !scene || !board) throw new Error("No board open")
		const r = exportStep(scene, board, await stepFiles(), name, options, { skipParts: new Set(skipParts) })
		return transfer(r, [r.bytes.buffer as ArrayBuffer])
	},
	// What each export setting adds to the file, at a quality (see estimateStep); the parts' share, the
	// same at every quality, measured once.
	async estimateStep(quality: StepQuality): Promise<StepEstimate> {
		if (!scene || !board) throw new Error("No board open")
		const known = estimates.get(quality)
		if (known) return known
		const e = estimateStep(scene, board, await stepFiles(), quality, estimates.values().next().value?.parts)
		estimates.set(quality, e)
		return e
	},
	// The board's own solids as the export writes them with these settings, as the view shows them (see
	// exportPreview). Run on a worker of its own (see prefetch), never behind the size estimate.
	exportPreview(options: StepExportOptions, silkClearance: number) {
		if (!scene || !board) throw new Error("No board open")
		clearSilk(silkClearance)
		const meshes = exportPreview(scene, board, options)
		return transfer(meshes, buffersOf(meshes))
	},
	highlight(ids: number[]) {
		const meshes = scene && board ? buildHighlightGeometry(scene, board, ids) : []
		return transfer(meshes, buffersOf(meshes))
	},
}
function clearSilk(mm: number) {
	if (board!.silkClearance === mm) return
	board!.silkClearance = mm
	estimates.clear()
}
async function modelBytes(key: string): Promise<Uint8Array | null> {
	if (!doc) return null
	if (key.startsWith("file:")) return readFile ? readFile(key.slice(5)).catch(() => null) : null
	const lib = /^lib:(\d+):(\d+):(.+)$/.exec(key)
	if (lib) return fetchLibraryModel(Number(lib[1]), Number(lib[2]), lib[3]!)
	return doc.embeddedModel(key)
}
async function stepFiles() {
	if (!models) {
		const read = new Map<string, Uint8Array | null>()
		for (const m of board!.models) read.set(m.key, await modelBytes(m.key))
		models = read
	}
	return models
}

export type BoardWorkerApi = typeof api
expose(api)
