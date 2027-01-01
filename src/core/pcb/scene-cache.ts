import type { Parser } from "../parse/parser"
import type { ProjectData } from "../parse/project-data"
import type { PcbScene } from "./scene"

// One board scene per compiled project, shared by the PCB view and the inspector, kept across tab switches.
const scenes = new WeakMap<ProjectData, Promise<PcbScene | null>>()

// The board scene of a compiled project, requested once and shared (the 3D prefetch uses it too).
export function pcbScene(parser: Parser, data: ProjectData): Promise<PcbScene | null> {
	let pending = scenes.get(data)
	if (!pending) {
		pending = parser.getPcbScene()
		pending.catch(() => scenes.delete(data))
		scenes.set(data, pending)
	}
	return pending
}
