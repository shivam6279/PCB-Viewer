import type { BoardHooks } from "../3d/board-service"
import { parseProjectFile } from "./altium"
import { sheetLinks as parseSheetLinks, sheetSvg as renderSheetSvg } from "./sheet"
import { buildProjectData, getPcbScene, type ProjectDataInput } from "./project-data"

// What the parse worker answers; a page with boards of its own kind makes its worker with its hooks.
export const parseService = ({ open }: Pick<BoardHooks, "open"> = {}) => ({
	parseProjectFile,
	parseSheetLinks,
	renderSheetSvg,
	buildProjectData: (input: ProjectDataInput) => buildProjectData(input, open),
	getPcbScene,
})

export type WorkerApi = ReturnType<typeof parseService>
