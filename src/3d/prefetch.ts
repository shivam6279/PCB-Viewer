// Everything the 3D view needs, fetched once per compiled project and kept: the board scene, its 3D
// facts, the layered board geometry and every STEP model converted. Started in the background as soon
// as a project opens (no three.js here), so the 3D tab usually finds it all ready; the view shows its
// loading screen until it is, then shows the whole board at once. The heavy work runs in the 3D
// view's own worker (board.worker.ts), never in front of the schematic and PCB views.
import { proxy, wrap, type Remote } from "comlink"
import type { ReadBoard } from "./board-key"
import type { Parser } from "../parse/parser"
import type { ProjectData } from "../parse/project-data"
import type { PcbScene } from "../pcb/scene"
import { pcbScene } from "../pcb/use-scene"
import type { Board3d } from "./board3d"
import type { BoardGeometry, GeoMesh } from "./board-geometry"
import type { BoardWorkerApi } from "./board.worker"
import { exposeVias } from "./exposed-vias"
import { fitBoxesToModels } from "./model-outline"
import { useView3dOptions } from "./options"
import { stepMesh, type StepMesh } from "./step-mesh"
import type { StepEstimate, StepExportOptions, StepExportResult } from "./step-export/export-step"
import type { StepQuality } from "./step-export/options"

export interface Loaded3d {
	scene: PcbScene
	board: Board3d
	geometry: BoardGeometry
	models: Map<string, StepMesh | null> // null: the file could not be converted
	highlight(ids: number[]): Promise<GeoMesh[]> // a selection's copper, as geometry
	silkscreen(clearance: number): Promise<GeoMesh[] | null> // the silkscreen again, this far (mm) from bare copper, now in geometry too; null: another was asked for since
	silkClearance: number // the geometry's
	exportStep(name: string, options: StepExportOptions, skipParts?: number[]): Promise<StepExportResult> // the board as a STEP assembly
	exportPreview(options: StepExportOptions): Promise<GeoMesh[]> // the board's own solids in that export, for the view
	estimateStep(quality: StepQuality): Promise<StepEstimate> // what each export setting adds to the file
}

export interface Load3d {
	done: Promise<Loaded3d | null> // null: no board
	progress: { done: number; total: number } // models converted so far
}

// The open project, the commit compared with it, and the home screen's board preview (board-preview.ts).
export type Side = "primary" | "secondary" | "preview"

const loads = new WeakMap<ProjectData, Load3d>()
// One 3D worker per side: a newly opened project replaces the last one's; a compared commit (the
// secondary) has its own, so loading it doesn't end the primary's (whose highlights still need it).
// The export preview has a second one, started when first asked for, so a preview never waits behind
// the size estimate's exports.
const workers = new Map<string, { remote: Remote<BoardWorkerApi>; terminate(): void }>()
const previewWorkers = new Map<string, { remote: Remote<BoardWorkerApi>; terminate(): void }>()

// The part that needs only the board file: opened in the 3D worker, its geometry built and its part
// models converted. Started as soon as the project opens (startBoard3d), alongside the schematic, not
// after its compile; load3d joins it once the project's data is in.
interface Board3dLoad {
	remote: Remote<BoardWorkerApi>
	board: Promise<Board3d>
	geometry: Promise<BoardGeometry>
	silkClearance: number
	models: Promise<Map<string, StepMesh | null>>
	progress: { done: number; total: number }
	preview(): Promise<Remote<BoardWorkerApi>> // the export preview's worker, with the board open
}
const boards = new Map<string, { key: string; load: Board3dLoad }>() // per side

export function startBoard3d(key: string, readBoard: ReadBoard, side: Side = "primary"): Board3dLoad {
	const known = boards.get(side)
	if (known?.key === key) return known.load
	workers.get(side)?.terminate()
	previewWorkers.get(side)?.terminate()
	previewWorkers.delete(side)
	const w = new Worker(new URL("./board.worker.ts", import.meta.url), { type: "module" })
	const remote = wrap<BoardWorkerApi>(w)
	workers.set(side, { remote, terminate: () => w.terminate() })
	const progress = { done: 0, total: 0 }
	const files = readBoard.files
	const bytes = readBoard()
	const board = bytes.then(async bytes =>
		files ? remote.open(bytes, { boardPath: files.boardPath, files: await files.list(), resolved: files.resolved }, proxy((path: string) => files.read(path))) : remote.open(bytes),
	)
	const { silkClearance } = useView3dOptions.getState()
	const geometry = board.then(() => remote.geometry(silkClearance))
	const models = board.then(async b => {
		progress.total = b.models.length
		const out = new Map<string, StepMesh | null>()
		await Promise.all(
			b.models.map(async m => {
				const mesh = await remote
					.stepModel(m.key)
					.then(bytes => (bytes ? stepMesh(bytes) : null))
					.catch(() => null)
				out.set(m.key, mesh)
				progress.done++
			}),
		)
		return out
	})
	let preview: Promise<Remote<BoardWorkerApi>> | null = null
	const load = {
		remote,
		board,
		geometry,
		silkClearance,
		models,
		progress,
		preview: () =>
			(preview ??= bytes.then(async b => {
				const pw = new Worker(new URL("./board.worker.ts", import.meta.url), { type: "module" })
				const r = wrap<BoardWorkerApi>(pw)
				previewWorkers.set(side, { remote: r, terminate: () => pw.terminate() })
				await r.open(b)
				return r
			})),
	}
	boards.set(side, { key, load })
	board.catch(() => boards.get(side)?.load === load && boards.delete(side))
	return load
}

// The last few selections' copper, kept: selecting one of them again shows it at once.
const HIGHLIGHTS_KEPT = 8
const HEAVY_NETS = 2 // built ahead once the board is loaded, and kept
function keepLast(build: (ids: number[]) => Promise<GeoMesh[]>, ahead: number[][]) {
	const kept = new Map<string, Promise<GeoMesh[]>>()
	const heavy = new Map<string, Promise<GeoMesh[]>>()
	const keyOf = (ids: number[]) => [...ids].sort((a, b) => a - b).join()
	for (const ids of ahead) {
		const key = keyOf(ids), job = build(ids)
		heavy.set(key, job)
		job.catch(() => heavy.delete(key))
	}
	return (ids: number[]) => {
		const key = keyOf(ids)
		const ready = heavy.get(key)
		if (ready) return ready
		const job = kept.get(key) ?? build(ids)
		kept.delete(key)
		kept.set(key, job)
		job.catch(() => kept.delete(key))
		if (kept.size > HIGHLIGHTS_KEPT) kept.delete(kept.keys().next().value!)
		return job
	}
}

// The nets with the most copper outline to work through (a ground pour's), as object ids.
function heaviestNets(scene: PcbScene): number[][] {
	const nets = new Map<string, { ids: number[]; points: number }>()
	for (const o of scene.objects) {
		if (!o.net) continue
		let n = nets.get(o.net)
		if (!n) nets.set(o.net, (n = { ids: [], points: 0 }))
		n.ids.push(o.id)
		for (const p of o.prims) n.points += p.t === "poly" ? p.rings.reduce((sum, r) => sum + r.length / 2, 0) : 1
	}
	return [...nets.values()].sort((a, b) => b.points - a.points).slice(0, HEAVY_NETS).map(n => n.ids)
}

export function load3d(parser: Parser, data: ProjectData, boardKey: string, readBoard: ReadBoard, side: Side = "primary"): Load3d {
	let load = loads.get(data)
	if (load) return load
	const early = startBoard3d(boardKey, readBoard, side)
	const { remote, progress } = early
	const done = (async (): Promise<Loaded3d | null> => {
		const [drawn, board] = await Promise.all([pcbScene(parser, data), early.board])
		if (!drawn || !board) return null
		const scene = exposeVias(drawn)
		const [geometry, models] = await Promise.all([early.geometry, early.models])
		// The PCB view's part boxes, fitted to the models now that they are in (it redraws on view3dPrepared).
		fitBoxesToModels(scene, board, models)
		let asked = 0
		const loaded: Loaded3d = {
			scene,
			board,
			geometry,
			models,
			silkClearance: early.silkClearance,
			async silkscreen(clearance) {
				const mine = ++asked
				const silk = await remote.silkscreen(clearance)
				if (mine !== asked) return null
				geometry.meshes = [...geometry.meshes.filter(m => m.role !== "silk"), ...silk]
				loaded.silkClearance = clearance
				return silk
			},
			highlight: keepLast(ids => remote.highlight(ids), side === "primary" ? heaviestNets(scene) : []),
			exportStep: (name, options, skipParts) => remote.exportStep(name, options, skipParts),
			exportPreview: async options => (await early.preview()).exportPreview(options, useView3dOptions.getState().silkClearance),
			estimateStep: quality => remote.estimateStep(quality),
		}
		return loaded
	})()
	load = { done, progress }
	done.catch(() => loads.delete(data))
	loads.set(data, load)
	return load
}
