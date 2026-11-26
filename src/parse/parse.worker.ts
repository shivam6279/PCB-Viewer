import { expose } from "comlink"
import { parseProjectFile } from "./altium"
import { sheetLinks as parseSheetLinks, sheetSvg as renderSheetSvg } from "./sheet"
import { buildProjectData, getPcbScene } from "./project-data"

const api = { parseProjectFile, parseSheetLinks, renderSheetSvg, buildProjectData, getPcbScene }
export type WorkerApi = typeof api

expose(api)
