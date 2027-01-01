// Solder paste for the view: the openings found here (quick), the meshes built on a worker
// (paste.worker.ts), each mode + thickness once per board.
import { wrap, type Remote } from "comlink"
import type { PcbScene } from "../pcb/scene"
import type { Board3d } from "./board3d"
import type { BoardFrame } from "./frame"
import { PASTE_DEFAULTS, pasteBase, pasteOpenings, type Opening, type PasteMesh, type PasteOptions } from "./paste"
import type { PasteWorkerApi } from "./paste.worker"

let worker: Remote<PasteWorkerApi> | null = null
let openingsOf: { scene: PcbScene; openings: Opening[] } | null = null
const built = new Map<string, Promise<PasteMesh>>()

export function pasteFor(scene: PcbScene, board: Board3d, frame: BoardFrame, options: Partial<PasteOptions> = {}): Promise<PasteMesh> {
	const o = { ...PASTE_DEFAULTS, ...options }
	if (openingsOf?.scene !== scene) {
		openingsOf = { scene, openings: pasteOpenings(scene, frame) }
		built.clear()
	}
	const key = o.mode === "stencil" ? `stencil ${o.thickness}` : o.mode
	let mesh = built.get(key)
	if (!mesh) {
		worker ??= wrap<PasteWorkerApi>(new Worker(new URL("./paste.worker.ts", import.meta.url), { type: "module" }))
		mesh = worker.mesh(openingsOf.openings, pasteBase(board, frame), o)
		mesh.catch(() => built.delete(key))
		built.set(key, mesh)
	}
	return mesh
}
