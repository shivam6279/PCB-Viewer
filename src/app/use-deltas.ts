// The differences of the commit shown against the other one (diff/deltas.ts), for the open tab.
import { useEffect, useState } from "react"
import { useAppStore, type ProjectDataState, type ViewTab } from "./store"
import { boardDeltas, NO_CHANGE, sheetDeltas, type Deltas, type ProjectSide } from "../core/diff/deltas"
import type { FileChange } from "../core/diff/diff"
import { flattenHierarchy, type HierarchyNode } from "../core/model/hierarchy"
import { pcbScene } from "../core/pcb/scene-cache"

export interface DeltaSide extends ProjectSide {
	sha: string
	data: ProjectDataState
}

// files: how each document of the secondary differs from the primary's; flip: the base is the secondary.
export function useDeltas(tab: ViewTab, activeSheetId: string | null, activePcbPath: string | null, base: DeltaSide | null, other: DeltaSide | null, files: Map<string, FileChange> | null, flip: boolean): Deltas {
	const nodeOf = (s: DeltaSide | null) => (s && activeSheetId ? (flattenHierarchy(s.project.hierarchy).find(n => n.id === activeSheetId) ?? null) : null)
	const nodeBase = nodeOf(base), nodeOther = nodeOf(other)
	const pcbOf = (s: DeltaSide | null) => s?.project.documents.find(d => d.path === activePcbPath && d.exists) ?? s?.project.documents.find(d => d.kind === "pcb" && d.exists) ?? null
	const pcbBase = pcbOf(base), pcbOther = pcbOf(other)
	const schChange = nodeBase?.docPath ? files?.get(nodeBase.docPath) : nodeOther?.docPath ? files?.get(nodeOther.docPath) : undefined
	const pcbChange = pcbBase ? files?.get(pcbBase.path) : pcbOther ? files?.get(pcbOther.path) : undefined
	const sch = useSchDeltas(tab === "sch" ? base : null, nodeBase, other, nodeOther, schChange, flip)
	const pcb = usePcbDeltas(tab === "pcb" ? base : null, other, pcbChange, flip)
	if (!base || !other) return { mark: null, note: null }
	return tab === "sch" ? sch : tab === "pcb" ? pcb : { mark: null, note: null }
}

function useSchDeltas(base: DeltaSide | null, nodeBase: HierarchyNode | null, other: DeltaSide | null, nodeOther: HierarchyNode | null, change: FileChange | undefined, flip: boolean): Deltas {
	const [deltas, setDeltas] = useState<Deltas>(null)
	useEffect(() => {
		if (!base || !other) return
		const found = sheetDeltas(base, nodeBase, other, nodeOther, change, flip, useAppStore.getState().variant)
		if (!(found instanceof Promise)) return setDeltas(found)
		let live = true
		setDeltas(null)
		void found.then(d => live && setDeltas(d))
		return () => {
			live = false
		}
	}, [base, other, nodeBase, nodeOther, change, flip])
	return deltas
}

function usePcbDeltas(base: DeltaSide | null, other: DeltaSide | null, change: FileChange | undefined, flip: boolean): Deltas {
	const [deltas, setDeltas] = useState<Deltas>(null)
	const dataBase = base?.data.status === "ready" ? base.data.data : null
	const dataOther = other?.data.status === "ready" ? other.data.data : null
	useEffect(() => {
		if (!base || !other) return
		if (!change) return setDeltas(NO_CHANGE)
		setDeltas(null)
		if (!dataBase || !dataOther) return
		let live = true
		void boardDeltas(() => pcbScene(base.parser, dataBase), () => pcbScene(other.parser, dataOther), flip, () => live).then(d => live && setDeltas(d))
		return () => {
			live = false
		}
	}, [base, other, dataBase, dataOther, change, flip])
	return deltas
}
