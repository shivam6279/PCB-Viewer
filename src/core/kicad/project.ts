// .kicad_pro: a JSON file beside the board and root schematic of the same name. It does not list its
// documents; they are found by that name.
import type { ProjectFile } from "../parse/altium"

export function parseKicadProject(bytes: Uint8Array, prjPath: string): ProjectFile {
	let json: Record<string, unknown> = {}
	try {
		json = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>
	} catch {
		// An unreadable project file still names its documents.
	}
	const vars = json.text_variables
	const parameters: Record<string, string> = {}
	if (vars && typeof vars === "object") for (const [k, v] of Object.entries(vars)) if (typeof v === "string") parameters[k] = v
	const stem = (prjPath.split("/").pop() ?? prjPath).replace(/\.kicad_pro$/i, "")
	return { documentPaths: [`${stem}.kicad_pcb`], parameters, channelDesignatorFormat: "$Component", variants: [] }
}
