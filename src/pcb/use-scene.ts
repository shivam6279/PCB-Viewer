import { useEffect, useState } from "react"
import type { Parser } from "../core/parse/parser"
import type { ProjectData } from "../core/parse/project-data"
import type { PcbScene } from "../core/pcb/scene"
import { pcbScene } from "../core/pcb/scene-cache"

export type SceneState = { status: "loading" } | { status: "error"; message: string } | { status: "none" } | { status: "ready"; scene: PcbScene }

export function usePcbScene(parser: Parser, data: ProjectData | null, error: string | null = null): SceneState {
	const [state, setState] = useState<SceneState>({ status: "loading" })
	useEffect(() => {
		if (error !== null) return setState({ status: "error", message: error })
		if (!data) return setState({ status: "loading" })
		if (!data.pcb) return setState({ status: "none" })
		let current = true
		pcbScene(parser, data).then(
			scene => current && setState(scene ? { status: "ready", scene } : { status: "none" }),
			e => current && setState({ status: "error", message: e instanceof Error ? e.message : String(e) }),
		)
		return () => {
			current = false
		}
	}, [parser, data, error])
	return state
}
