// The masks as the realistic picture shows them, each pad's opening just as large as the pad (its expansion left out; a smaller opening
// stays), or, given the parts' models, the solder on what is then left bare
import type { PcbScene } from "../../pcb/scene"
import type { Board3d } from "../board3d"
import { buildBoardGeometry } from "../board-geometry"
import { buildSolder, meshOf, shapes, type SolderMesh } from "./joints"
const send = (meshes: SolderMesh[]) =>
	self.postMessage(meshes, { transfer: meshes.flatMap(m => [m.positions.buffer, m.index.buffer, m.normals.buffer]) } as any)
self.onmessage = ev => {
	// The joints once more, as fine as they are seen: by squares of the board (size mm, each with its level), of these parts
	if (ev.data.squares) {
		const { squares, size, components } = ev.data as { squares: Map<number, number>; size: number; components: number[] },
			level = (x: number, y: number) => squares.get((Math.floor(x / size) + 32768) * 65536 + Math.floor(y / size) + 32768) ?? 0
		return send(
			components
				.filter(c => shapes.has(c))
				.map(c => meshOf(c, level))
				.filter(m => m !== null),
		)
	}
	const { scene, board, models, frame, share } = ev.data as { scene: PcbScene; board: Board3d; models?: any; frame?: any; share?: [number, number] },
		close = (by: number | null) => (by === null ? null : Math.min(by, 0)),
		masks = new Set(["TOPSOLDER", "BOTTOMSOLDER"])
	const all = scene.objects.map(o => (o.kind === "pad" && o.mask ? { ...o, mask: { top: close(o.mask.top), bottom: close(o.mask.bottom) } } : o))
	if (models) {
		return send(buildSolder({ ...scene, objects: all }, board, models, frame, share))
	}
	const { meshes } = buildBoardGeometry({ ...scene, objects: all.filter(o => o.mask || o.holes.length || masks.has(o.layer)) }, board) // (the masks need no tracks or pours)
	self.postMessage(meshes.filter(m => m.role === "mask").map(({ layer, positions, normals, index }) => ({ layer, positions, normals, index })))
}
