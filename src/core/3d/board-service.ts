// The 3D view's work on a board, done in a worker of its own (board.worker.ts): it parses the board again from its
// bytes and builds everything 3D from it (the stack and bodies, the layered geometry, the embedded STEP files,
// highlight geometry), so this heavy work never queues in front of the schematic and PCB views on the parse worker.
// The scene is built by the same code from the same bytes, so its object ids match the main scene's.
import { transfer } from "comlink"
import { BufferAttribute, BufferGeometry } from "three"
import { MeshBVH } from "three-mesh-bvh"
import { openBoard, type OpenBoard } from "../parse/board"
import type { PcbScene } from "../pcb/scene"
import { embeddedNode, type FindModel, type ModelFiles } from "../kicad/board3d"
import type { SNode } from "../kicad/sexpr"
import { fetchLibraryModel } from "../kicad/library-models"
import type { Board3d } from "./board3d"
import { exposeVias } from "./exposed-vias"
import { buildBoardMeshes, buildHighlightGeometry, highlightSteps, MeshCache, type GeoMesh } from "./board-geometry"
import { estimateStep, exportPreview, exportStep, type StepEstimate, type StepExportOptions } from "./step-export/export-step"
import type { StepQuality } from "./step-export/options"

// What a page with more to go by than the board file adds; it makes its worker with boardService(hooks) itself.
export interface BoardHooks {
	// The board of these bytes, given the one open until now (bytes that only say what changed in it). null: read as
	// a board file. A board so made also gives itself as a file (OpenBoard.bytes).
	open?(bytes: Uint8Array, before: OpenBoard | null): OpenBoard | null
	findModel?: FindModel
	// What tells a model file's data from an earlier one's of the same key ("file:..."); null: it can not be told.
	modelStamp?(key: string): string | null
}

// Reads a file of the project (a KiCad board's model files), on the page.
type ReadFile = (path: string) => Promise<Uint8Array>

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

export function boardService(hooks: BoardHooks = {}) {
	let doc: OpenBoard | null = null
	let readFile: ReadFile | null = null
	let scene: PcbScene | null = null
	let board: Board3d | null = null
	let opened = 0 // which board this is, of those opened here (see open)
	const built = new MeshCache() // what the page has of the boards before
	let models: Map<string, Uint8Array | null> | null = null // the embedded STEP files, read once asked for
	const stamps = new WeakMap<SNode, number>()
	let stamped = 0
	const estimates = new Map<StepQuality, StepEstimate>()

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

	return {
		// number: the next version of the same board is opened on the same worker (see prefetch's startBoard3d); a
		// selection's copper is then only given for the version asked about (its object numbers are that one's).
		open(bytes: Uint8Array, where?: ModelFiles, read?: ReadFile, number = 0): Board3d {
			// (all of it or nothing: a board that can not be read leaves the one before open)
			const next = hooks.open?.(bytes, doc) ?? openBoard(bytes)
			const nextScene = exposeVias(next.scene()), nextBoard = next.board3d(where ?? null, hooks.findModel)
			built.edited = doc !== null
			doc = next
			scene = nextScene
			board = nextBoard
			readFile = read ?? null
			models = null
			estimates.clear()
			opened = number
			return board
		},
		// The whole board as a file, for another worker to open; null: it was opened from one.
		boardBytes() {
			const bytes = doc?.bytes?.()
			return bytes ? transfer(bytes, [bytes.buffer as ArrayBuffer]) : null
		},
		// The board's meshes; null for those the page has from the version before, or from before the silkscreen's
		// clearance (mm) was changed (see MeshCache).
		geometry(silkClearance: number) {
			if (!scene || !board) throw new Error("No board open")
			clearSilk(silkClearance)
			const meshes = buildBoardMeshes(scene, board, built).map(b => ({ id: b.id, mesh: b.mesh && withBvh(b.mesh) }))
			return transfer(meshes, buffersOf(meshes.flatMap(b => b.mesh ?? [])))
		},
		async stepModel(key: string) {
			const bytes = await modelBytes(key)
			return bytes ? transfer(bytes, [bytes.buffer as ArrayBuffer]) : null
		},
		// What tells each model's data from an earlier one's of that key, without reading it (an edit reads none again
		// but the edited part's); null: it can not be told.
		modelStamps(): (string | null)[] {
			return board!.models.map(({ key }) => {
				if (key.startsWith("file:")) return hooks.modelStamp?.(key) ?? null
				const node = key.startsWith("embed:") && doc?.tree ? embeddedNode(doc.tree, key) : undefined
				if (!node) return null
				let n = stamps.get(node)
				if (!n) stamps.set(node, (n = ++stamped))
				return `${n}`
			})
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
		// Before anyone asked for it: whatever else is wanted goes first, and a next version ends it.
		async highlightAhead(ids: number[], number = 0) {
			const meshes: GeoMesh[] = []
			if (!scene || !board || number !== opened) return meshes
			for (const step of highlightSteps(scene, board, ids)) {
				meshes.push(...step)
				await new Promise(done => setTimeout(done))
				if (number !== opened) return []
			}
			return transfer(meshes, buffersOf(meshes))
		},
		highlight(ids: number[], number = 0) {
			const meshes = scene && board && number === opened ? buildHighlightGeometry(scene, board, ids) : []
			return transfer(meshes, buffersOf(meshes))
		},
	}
}

export type BoardWorkerApi = ReturnType<typeof boardService>
