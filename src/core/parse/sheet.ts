// A schematic sheet of either format: Altium SchDoc or KiCad .kicad_sch, told apart by their bytes.
import type { SheetData } from "../model/schematic-data"
import { isKicadSch, kicadSheetData, kicadSheetLinks, parseKicadSch, sheetModel } from "../kicad/schematic"
import { renderKicadSheet } from "../kicad/render-sheet"
import { parseAdditionalRecords, parseSchDoc, parseSheetLinks, renderSheetSvg, type SheetLink, type SheetRenderOptions } from "./altium"
import { extractSheet } from "./extract-sheet"

export function sheetLinks(bytes: Uint8Array): SheetLink[] {
	return isKicadSch(bytes) ? kicadSheetLinks(parseKicadSch(bytes)) : parseSheetLinks(bytes)
}

export async function sheetSvg(bytes: Uint8Array, options: SheetRenderOptions): Promise<string> {
	return isKicadSch(bytes) ? renderKicadSheet(sheetModel(parseKicadSch(bytes)), options) : renderSheetSvg(bytes, options)
}

export function sheetData(bytes: Uint8Array): SheetData & { instanceDesignators?: [string, string][] } {
	return isKicadSch(bytes) ? kicadSheetData(sheetModel(parseKicadSch(bytes))) : extractSheet(parseSchDoc(bytes), parseAdditionalRecords(bytes))
}
