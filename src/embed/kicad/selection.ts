// The editor's selection (item uuids, or a net) <-> the view's, which knows a scene's parts and objects by
// index. Pure.
import type { Selection } from "../../app/store"
import type { PcbScene } from "../../pcb/scene"

export interface HostSelection {
	uuids: string[]
	net: string | null
}

export interface ViewSelection {
	selection: Selection | null
	several: { parts: Set<number>; objects: Set<number> } | null
}

export function toView(scene: PcbScene, host: HostSelection): ViewSelection {
	if (host.net) return { selection: { kind: "pcbNet", name: host.net }, several: null }
	const wanted = new Set(host.uuids)
	if (wanted.size === 0) return { selection: null, several: null }
	const parts = new Set<number>(), objects = new Set<number>()
	scene.components.forEach((c, i) => c.uuid && wanted.has(c.uuid) && parts.add(i))
	for (const o of scene.objects) if (o.uuid && wanted.has(o.uuid)) objects.add(o.id)
	if (parts.size === 1 && objects.size === 0) return { selection: { kind: "pcbComponent", index: [...parts][0]! }, several: null }
	if (parts.size === 0 && objects.size === 1) return { selection: { kind: "pcbObject", id: [...objects][0]! }, several: null }
	if (parts.size + objects.size === 0) return { selection: null, several: null }
	return { selection: null, several: { parts, objects } }
}

// What the editor should select; null: nothing to do with it (a measurement).
export function toHost(scene: PcbScene, selection: Selection | null): HostSelection | null {
	if (!selection) return { uuids: [], net: null }
	if (selection.kind === "pcbNet") return { uuids: [], net: selection.name }
	const uuid = selection.kind === "pcbComponent" ? scene.components[selection.index]?.uuid : selection.kind === "pcbObject" ? scene.objects[selection.id]?.uuid : undefined
	return uuid ? { uuids: [uuid], net: null } : null
}
