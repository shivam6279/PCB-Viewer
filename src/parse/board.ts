// A board file of either format, opened once: its scene, its data for the inspectors and compile, its
// 3D facts and models. Altium PcbDoc or KiCad .kicad_pcb, told apart by their bytes.
import type { AltiumBinaryPcbDoc } from "altiumts"
import { extractBoard3d, stepBytes, type Board3d } from "../3d/board3d"
import { embeddedFile, kicadBoard3d, type ModelFiles } from "../kicad/board3d"
import { isKicadPcb, kicadPcbData, kicadScene, parseKicadPcb } from "../kicad/pcb"
import type { SNode } from "../kicad/sexpr"
import { buildPcbScene, type PcbScene } from "../pcb/scene"
import { extractPcb, parsePcb, type PcbData } from "./extract-pcb"

export interface OpenBoard {
	format: "altium" | "kicad"
	scene(): PcbScene // built once
	data(): PcbData
	board3d(where: ModelFiles | null): Board3d
	// A model's bytes, from the board itself; null when it is a file of the source (key "file:<path>").
	embeddedModel(key: string): Promise<Uint8Array | null>
}

export function openBoard(bytes: Uint8Array): OpenBoard {
	if (isKicadPcb(bytes)) {
		const root: SNode = parseKicadPcb(bytes)
		let scene: PcbScene | null = null
		const getScene = () => (scene ??= kicadScene(root))
		return {
			format: "kicad",
			scene: getScene,
			data: () => kicadPcbData(root, getScene()),
			board3d: where => kicadBoard3d(root, getScene(), where),
			embeddedModel: async key => (key.startsWith("embed:") ? embeddedFile(root, key) : null),
		}
	}
	const doc: AltiumBinaryPcbDoc = parsePcb(bytes)
	let scene: PcbScene | null = null
	return {
		format: "altium",
		scene: () => (scene ??= buildPcbScene(doc)),
		data: () => extractPcb(doc),
		board3d: () => extractBoard3d(doc),
		embeddedModel: key => stepBytes(doc, key),
	}
}
