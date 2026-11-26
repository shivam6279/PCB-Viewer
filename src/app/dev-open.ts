// Development server only: "?open=/scratch/board.zip&project=Board.kicad_pro" opens that zip (any file
// the dev server serves) straight into the viewer, for a link that lands in a project. Not in the
// built site.
import { zipSource } from "../source/zip-source"
import { guarded, openProject, openSource } from "./open"

export async function devOpen(): Promise<boolean> {
	if (!import.meta.env.DEV) return false
	const params = new URLSearchParams(location.search)
	const url = params.get("open")
	if (!url) return false
	await guarded(async () => {
		const r = await fetch(url)
		if (!r.ok) throw new Error(`${url}: ${r.status}`)
		const source = zipSource(url.split("/").pop() ?? "project.zip", new Uint8Array(await r.arrayBuffer()))
		const project = params.get("project")
		if (project) {
			const path = (await source.list()).find(p => p === project || p.endsWith(`/${project}`))
			if (path) return openProject(source, null, path)
		}
		return openSource(source, null)
	})
	return true
}
