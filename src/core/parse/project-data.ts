// Everything the interactive views need beyond the drawings: each sheet's objects, the compiled
// project (nets across sheet instances and channels, components) and the board's data. Runs in the
// parse worker; the result is plain, structured-clone-able data.
import { compileProject, netNamingOf, netScopeOf, type CompiledProject, type CompileInstance } from "../model/compile"
import type { SheetData } from "../model/schematic-data"
import { decodeText, parseNetColors } from "./altium"
import { sheetData } from "./sheet"
import { busAliases, isKicadSch, kicadSheetData, parseKicadSch, sheetModel } from "../kicad/schematic"
import type { SNode } from "../kicad/sexpr"
import type { PcbData } from "./extract-pcb"
import type { PcbScene } from "../pcb/scene"
import { openBoard, type OpenBoard } from "./board"
import type { BoardHooks } from "../3d/board-service"
import { netSummaries } from "../pcb/nets"
import { boardParts, buildBom, parseBomDoc, schematicParts, type Bom } from "../bom/bom"

export interface ProjectDataInput {
	instances: CompileInstance[]
	designatorFormat: string
	sheets: [docPath: string, bytes: Uint8Array][]
	pcb: Uint8Array | null
	project?: Uint8Array | null // the .PrjPcb, for net colours
	bomDoc?: { name: string; bytes: Uint8Array } | null // the project's BOM document, if it has one
}

export interface ProjectData {
	compiled: CompiledProject
	sheets: Record<string, SheetData>
	pcb: PcbData | null
	errors: string[] // documents that could not be read; the rest still compile
	// Schematic net colours (set in the project) applied to whole compiled nets: instance id -> wire
	// record index -> colour. A colour set on any of a net's names (12V) reaches the net under every
	// other name it has on lower sheets (V_GATE_DRIVE).
	wireColors: Record<string, Record<number, string>>
	netColors: Record<string, string> // the project's net colours by every name a net goes by, upper case (the board's nets)
	bom: Bom | null // null: no parts anywhere
}

// The last compiled project's board, kept parsed for the PCB view's scene.
let board: OpenBoard | null = null

// open: for a page whose bytes are not always a whole board file (BoardHooks.open).
export function buildProjectData(input: ProjectDataInput, open?: BoardHooks["open"]): ProjectData {
	const errors: string[] = []
	const sheets = new Map<string, SheetData>()
	// KiCad sheets carry each part's reference in every sheet instance.
	const instanceDesignators = new Map<string, string>()
	// KiCad bus aliases hold project-wide: gathered from every sheet first.
	const kicadRoots = new Map<string, SNode>()
	const aliases = new Map<string, string[]>()
	for (const [path, bytes] of input.sheets) {
		if (!isKicadSch(bytes)) continue
		try {
			const root = parseKicadSch(bytes)
			kicadRoots.set(path, root)
			for (const [name, members] of busAliases(root)) aliases.set(name, members)
		} catch {
			// reported below
		}
	}
	for (const [path, bytes] of input.sheets) {
		try {
			const root = kicadRoots.get(path)
			const data = root ? kicadSheetData(sheetModel(root), aliases) : sheetData(bytes)
			for (const [k, v] of data.instanceDesignators ?? []) instanceDesignators.set(k, v)
			sheets.set(path, data)
		} catch (e) {
			errors.push(`${path}: ${e instanceof Error ? e.message : String(e)}`)
		}
	}
	let pcb: PcbData | null = null
	const before = open ? board : null
	board = null
	if (input.pcb) {
		try {
			board = open?.(input.pcb, before) ?? openBoard(input.pcb)
			pcb = board.data()
			// Net lengths and layers need the board as shapes (pours, via spans): build the scene now.
			const scene = board.scene()
			pcb = { ...pcb, nets: netSummaries(scene), layers: scene.layers.filter(l => l.group === "copper").map(l => ({ key: l.key, name: l.name, color: l.color })) }
		} catch (e) {
			errors.push(`PCB: ${e instanceof Error ? e.message : String(e)}`)
		}
	}
	const kicad = instanceDesignators.size > 0 || board?.format === "kicad" || input.sheets.some(([path]) => /\.kicad_sch$/i.test(path))
	const compiled = compileProject({
		// KiCad is hierarchical throughout: local labels stay on their sheet, globals and power join everywhere.
		netScope: kicad ? "hierarchical" : input.project ? netScopeOf(decodeText(input.project)) : "automatic",
		naming: kicad ? { kicad: true } : input.project ? netNamingOf(decodeText(input.project)) : undefined,
		instances: input.instances.filter(i => sheets.has(i.docPath)),
		sheets,
		designatorFormat: input.designatorFormat,
		padNets: pcb ? new Map(pcb.padNets) : undefined,
		boardDesignators: pcb || instanceDesignators.size ? new Map([...instanceDesignators, ...(pcb?.components.filter(c => c.sourceUniqueId && c.designator).map(c => [c.sourceUniqueId, c.designator] as [string, string]) ?? [])]) : undefined,
	})
	return { compiled, sheets: Object.fromEntries(sheets), pcb, errors, wireColors: wireColors(input, compiled, sheets), netColors: boardNetColors(input, compiled), bom: bomOf(input, compiled, pcb, errors) }
}

// The BOM from the board's parts, else the schematics', with the BOM document's items when there is one.
function bomOf(input: ProjectDataInput, compiled: CompiledProject, pcb: PcbData | null, errors: string[]): Bom | null {
	let doc: { name: string; items: ReturnType<typeof parseBomDoc> } | null = null
	if (input.bomDoc) {
		try {
			doc = { name: input.bomDoc.name, items: parseBomDoc(decodeText(input.bomDoc.bytes)) }
		} catch (e) {
			errors.push(`${input.bomDoc.name}: ${e instanceof Error ? e.message : String(e)}`)
		}
	}
	if (pcb && pcb.components.length > 0) return buildBom(boardParts(pcb.components, compiled), "board", doc)
	if (compiled.components.length > 0) return buildBom(schematicParts(compiled), "schematic", doc)
	return null
}

// The board as drawable shapes, built on first request (the PCB view) and kept.
export function getPcbScene(): PcbScene | null {
	return board ? board.scene() : null
}

// A colour set on one name of a net applies to the whole net, whichever name the board uses for it.
function boardNetColors(input: ProjectDataInput, compiled: CompiledProject): ProjectData["netColors"] {
	const out: ProjectData["netColors"] = {}
	if (!input.project) return out
	const colors = parseNetColors(decodeText(input.project))
	if (Object.keys(colors).length === 0) return out
	for (const net of compiled.nets) {
		const names = [net.netName, net.physicalName, ...net.names].filter(Boolean)
		const name = names.find(n => colors[n.toLowerCase()] !== undefined)
		if (!name) continue
		for (const n of names) out[n.toUpperCase()] ??= colors[name.toLowerCase()]!
	}
	for (const [n, color] of Object.entries(colors)) out[n.toUpperCase()] ??= color
	return out
}

function wireColors(input: ProjectDataInput, compiled: CompiledProject, sheets: Map<string, SheetData>): ProjectData["wireColors"] {
	const out: ProjectData["wireColors"] = {}
	if (!input.project) return out
	const colors = parseNetColors(decodeText(input.project))
	if (Object.keys(colors).length === 0) return out
	const docOf = new Map(input.instances.map(i => [i.id, i.docPath]))
	const wiresOf = new Map<string, Set<number>>()
	for (const [path, sheet] of sheets) wiresOf.set(path, new Set(sheet.objects.filter(o => o.kind === "wire").map(o => o.i)))
	for (const net of compiled.nets) {
		const name = [net.netName, net.physicalName, ...net.names].find(n => colors[n.toLowerCase()] !== undefined)
		if (!name) continue
		const color = colors[name.toLowerCase()]!
		for (const occ of net.occurrences) {
			const wires = wiresOf.get(docOf.get(occ.instanceId) ?? "")
			if (!wires) continue
			const map = (out[occ.instanceId] ??= {})
			for (const i of occ.objects) if (wires.has(i)) map[i] = color
		}
	}
	return out
}
