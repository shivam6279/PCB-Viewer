// Builds the solder paste meshes (paste.ts) off the main thread: a board's worth is ~1M vertices.
import { expose, transfer } from "comlink"
import { pasteMesh, type Opening, type PasteBase, type PasteOptions } from "./paste"

const api = {
	mesh(openings: Opening[], base: PasteBase, options: Partial<PasteOptions>) {
		const m = pasteMesh(openings, base, options)
		return transfer(m, [m.positions.buffer, m.normals.buffer, m.colors.buffer, m.uvs.buffer, m.index.buffer])
	},
}

export type PasteWorkerApi = typeof api
expose(api)
