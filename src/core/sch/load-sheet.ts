import { kicadSheetContext } from "../kicad/sheet-context"
import type { Channel } from "../model/hierarchy"
import type { ProjectSummary } from "../model/load-project"
import type { Parser } from "../parse/parser"
import { basename } from "../source/paths"
import type { ProjectSource } from "../source/types"
import { prepareSheetSvg } from "./prepare-svg"

export type Prepared = ReturnType<typeof prepareSheetSvg>

// Rendered sheet instances per source (a sheet differs per REPEAT channel), so flipping back is instant.
const cache = new WeakMap<ProjectSource, Map<string, Promise<Prepared>>>()

// variantName: the variant shown, for the title block. nodeId: the sheet instance shown (a KiCad sheet's drawing sheet names its place: its path and page).
export function loadSheet(source: ProjectSource, project: ProjectSummary, docPath: string, channel: Channel | null, parser: Parser, variantName: string | null, nodeId?: string): Promise<Prepared> {
	let perSource = cache.get(source)
	if (!perSource) cache.set(source, (perSource = new Map()))
	// Title blocks show the variant shown (=VariantName) and the commit (=VersionControl_RevNumber).
	const parameters: Record<string, string> = {
		VersionControl_RevNumber: source.revision ?? "",
		VersionControl_ProjFolderRevNumber: source.revision ?? "",
		ModifiedDate: "", // not known here: left blank rather than shown as the raw =ModifiedDate
	}
	const kicadSheet = /\.kicad_sch$/i.test(docPath)
	const key = `${channel ? `${docPath}#${channel.name}` : docPath}|${variantName ?? ""}${kicadSheet && nodeId ? `|${nodeId}` : ""}`
	let pending = perSource.get(key)
	if (!pending) {
		pending = (async () => {
			const [bytes, projectBytes] = await Promise.all([source.read(docPath), project.prjPath ? source.read(project.prjPath) : null])
			const kicad = /\.kicad_sch$/i.test(docPath) ? await kicadSheetContext(source, project, docPath, nodeId ?? null, projectBytes) : null
			const svg = await parser.renderSheetSvg(bytes, {
				documentName: basename(docPath),
				projectBytes,
				projectName: project.prjPath ? basename(project.prjPath) : null,
				channel,
				variantName,
				parameters,
				...kicad,
			})
			return prepareSheetSvg(svg)
		})()
		pending.catch(() => perSource!.delete(key)) // let a retry happen after a failure
		perSource.set(key, pending)
	}
	return pending
}
