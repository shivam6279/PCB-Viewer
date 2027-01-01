import { buildData } from "../core/model/build-data"
import type { ProjectSummary } from "../core/model/load-project"
import type { Parser } from "../core/parse/parser"
import type { ProjectSource } from "../core/source/types"
import { useAppStore } from "./store"

// The open project's data, into the store. The drawings don't wait for it; clicks start working once
// it lands.
export async function loadProjectData(source: ProjectSource, project: ProjectSummary, parser: Parser): Promise<void> {
	const { setProjectData } = useAppStore.getState()
	const stillCurrent = () => {
		const { screen: s, parked } = useAppStore.getState()
		return (s.kind === "viewer" && s.project === project) || parked?.project === project
	}
	try {
		const data = await buildData(source, project, parser)
		if (stillCurrent()) setProjectData({ status: "ready", data })
	} catch (e) {
		if (stillCurrent()) setProjectData({ status: "error", message: e instanceof Error ? e.message : String(e) })
	}
}
