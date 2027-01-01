import { compileInstances } from "./compile"
import type { ProjectSummary } from "./load-project"
import type { Parser } from "../parse/parser"
import type { ProjectData } from "../parse/project-data"
import type { ProjectSource } from "../source/types"

// Reads every sheet and the first board and compiles the project in the parser's worker.
export async function buildData(source: ProjectSource, project: ProjectSummary, parser: Parser): Promise<ProjectData> {
	const sheetDocs = project.documents.filter(d => d.kind === "sch" && d.exists)
	const pcbDoc = project.documents.find(d => d.kind === "pcb" && d.exists)
	const bomDoc = project.documents.find(d => /\.bomdoc$/i.test(d.path) && d.exists)
	const [sheets, pcb, projectFile, bomBytes] = await Promise.all([
		Promise.all(sheetDocs.map(async d => [d.path, await source.read(d.path)] as [string, Uint8Array])),
		pcbDoc ? source.read(pcbDoc.path) : null,
		project.prjPath && /\.prjpcb$/i.test(project.prjPath) ? source.read(project.prjPath) : null,
		bomDoc ? source.read(bomDoc.path).catch(() => null) : null,
	])
	return parser.buildProjectData({
		instances: compileInstances(project.hierarchy),
		designatorFormat: project.channelDesignatorFormat,
		sheets,
		pcb,
		project: projectFile,
		bomDoc: bomDoc && bomBytes ? { name: bomDoc.path.split("/").pop()!, bytes: bomBytes } : null,
	})
}
