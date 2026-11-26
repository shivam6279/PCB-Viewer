// What a KiCad sheet's drawing sheet shows that its own file doesn't hold: where the sheet sits in the
// hierarchy (${SHEETPATH}, its page ${#} of ${##}) and the project's drawing sheet file, if it names one.
import { flattenHierarchy } from "../model/hierarchy"
import type { ProjectSummary } from "../model/load-project"
import { dirname, joinPath } from "../source/paths"
import type { ProjectSource } from "../source/types"

export interface KicadSheetContext {
	sheetPath: string
	sheetNumber: number
	sheetCount: number
	drawingSheet: string | null
}

export async function kicadSheetContext(source: ProjectSource, project: ProjectSummary, docPath: string, nodeId: string | null, projectBytes: Uint8Array | null): Promise<KicadSheetContext> {
	const nodes = flattenHierarchy(project.hierarchy).filter(n => n.docPath)
	const byId = nodeId ? nodes.findIndex(n => n.id === nodeId) : -1
	const k = byId >= 0 ? byId : nodes.findIndex(n => n.docPath === docPath)
	const node = nodes[k]
	// Node ids run "<root file>/<sheet name>/<sheet name>..."
	const names = node ? node.id.split("/").slice(1) : []
	let drawingSheet: string | null = null
	try {
		const json = projectBytes ? (JSON.parse(new TextDecoder().decode(projectBytes)) as { schematic?: { page_layout_descr_file?: string } }) : null
		const file = json?.schematic?.page_layout_descr_file?.replace(/^\$\{KIPRJMOD\}[\/]?/, "").replaceAll("\\", "/")
		const path = file && project.prjPath ? joinPath(dirname(project.prjPath), file) : null
		if (path) drawingSheet = new TextDecoder().decode(await source.read(path))
	} catch {
		// A missing or unreadable file: KiCad's default sheet.
	}
	return { sheetPath: names.length ? `/${names.join("/")}/` : "/", sheetNumber: k >= 0 ? k + 1 : 1, sheetCount: Math.max(1, nodes.length), drawingSheet }
}
