// A board file of either format, opened once: its scene, its data for the inspectors and compile, its
// 3D facts and models. Altium PcbDoc or KiCad .kicad_pcb, told apart by their bytes.
import type { AltiumBinaryPcbDoc } from "altiumts"
import { extractBoard3d, stepBytes, type Board3d } from "../3d/board3d"
import { embeddedFile, kicadBoard3d, type FindModel, type ModelFiles } from "../kicad/board3d"
import { isKicadPcb, kicadPcbData, kicadScene, parseKicadPcb, type SceneParts } from "../kicad/pcb"
import type { SNode } from "../kicad/sexpr"
import { buildPcbScene, type PcbScene } from "../pcb/scene"
import { extractPcb, parsePcb, type PcbData } from "./extract-pcb"

export interface OpenBoard {
	format: "altium" | "kicad"
	tree?: SNode // KiCad: its file, read
	parts?: SceneParts // KiCad: what its items gave the scene, once built
	bytes?(): Uint8Array // itself as a file, when it was not opened from one
	scene(): PcbScene // built once
	data(): PcbData
	board3d(where: ModelFiles | null, findModel?: FindModel): Board3d
	// A model's bytes, from the board itself; null when it is a file of the source (key "file:<path>").
	embeddedModel(key: string): Promise<Uint8Array | null>
}

// A KiCad board from its tree. before: the version it was edited from, whose untouched items (the same nodes) keep what
// they gave the scene.
export function kicadBoard(root: SNode, before?: OpenBoard | null, bytes?: () => Uint8Array): OpenBoard {
	let scene: PcbScene | null = null
	const parts: SceneParts = new Map()
	const getScene = () => (scene ??= kicadScene(root, before?.parts, parts))
	return {
		format: "kicad",
		tree: root,
		parts,
		bytes,
		scene: getScene,
		data: () => kicadPcbData(root, getScene()),
		board3d: (where, findModel) => kicadBoard3d(root, getScene(), where, findModel),
		embeddedModel: async key => (key.startsWith("embed:") ? embeddedFile(root, key) : null),
	}
}

export function openBoard(bytes: Uint8Array): OpenBoard {
	if (isKicadPcb(bytes)) return kicadBoard(parseKicadPcb(bytes))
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
