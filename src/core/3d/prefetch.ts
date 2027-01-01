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
import { pcbScene } from "../pcb/scene-cache"
import type { Board3d } from "./board3d"
import type { BoardGeometry, GeoMesh } from "./board-geometry"
import type { BoardWorkerApi } from "./board-service"
import { exposeVias } from "./exposed-vias"
import { fitBoxesToModels } from "./model-outline"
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
	exportPreview(options: StepExportOptions, silkClearance: number): Promise<GeoMesh[]> // the board's own solids in that export, for the view
	estimateStep(quality: StepQuality): Promise<StepEstimate> // what each export setting adds to the file
}

export interface Load3d {
	done: Promise<Loaded3d | null> // null: no board
	progress: { done: number; total: number } // models converted so far
}

// The open project, the commit compared with it, and the home screen's board preview (board-preview.ts).
export type Side = "primary" | "secondary" | "preview"

export interface LoadOptions {
	side?: Side
	silkClearance: number // mm the silkscreen keeps from bare copper
	// The next version of the board that is up (an editor's edit): on the same worker, which then builds only what
	// changed. The one before must be loaded, or have failed.
	next?: boolean
	boardWorker?: () => Worker // a page's own, in place of board.worker.ts (boardService with hooks)
	readMesh?(bytes: Uint8Array): StepMesh | null // a model that is no STEP file
}

const defaultWorker = () => new Worker(new URL("./board.worker.ts", import.meta.url), { type: "module" })

const loads = new WeakMap<ProjectData, Load3d>()
// One 3D worker per side: a newly opened project replaces the last one's; a compared commit (the
// secondary) has its own, so loading it doesn't end the primary's (whose highlights still need it).
// The export preview has a second one, started when first asked for, so a preview never waits behind
// the size estimate's exports.
// (opened: boards opened on it one after the other; meshes: the last one's, by their number; models: its, by key and stamp)
const workers = new Map<string, { remote: Remote<BoardWorkerApi>; terminate(): void; opened: number; good: number; meshes: Map<number, GeoMesh>; models: Map<string, StepMesh | null> }>()
const previewWorkers = new Map<string, { remote: Remote<BoardWorkerApi>; terminate(): void }>()

// The part that needs only the board file: opened in the 3D worker, its geometry built and its part
// models converted. Started as soon as the project opens (startBoard3d), alongside the schematic, not
// after its compile; load3d joins it once the project's data is in.
interface Board3dLoad {
	highlight(ids: number[], ahead?: boolean): Promise<GeoMesh[]>
	remote: Remote<BoardWorkerApi>
	board: Promise<Board3d>
	geometry: Promise<BoardGeometry>
	build(clearance: number): Promise<BoardGeometry | null> // the geometry again; null: no longer this board's turn
	silkClearance: number
	models: Promise<Map<string, StepMesh | null>>
	progress: { done: number; total: number }
	preview(): Promise<Remote<BoardWorkerApi>> // the export preview's worker, with the board open
}
const boards = new Map<string, { key: string; load: Board3dLoad }>() // per side

export function startBoard3d(key: string, readBoard: ReadBoard, { side = "primary", silkClearance, next = false, boardWorker = defaultWorker, readMesh }: LoadOptions): Board3dLoad {
	const known = boards.get(side)
	if (known?.key === key) return known.load
	previewWorkers.get(side)?.terminate()
	previewWorkers.delete(side)
	let own = next ? workers.get(side) : undefined
	if (!own) {
		workers.get(side)?.terminate()
		const w = boardWorker()
		own = { remote: wrap<BoardWorkerApi>(w), terminate: () => w.terminate(), opened: 0, good: 0, meshes: new Map(), models: new Map() }
		workers.set(side, own)
	}
	const worker = own, { remote } = own, number = ++own.opened
	const progress = { done: 0, total: 0 }
	const files = readBoard.files
	const bytes = readBoard()
	const board = bytes.then(async bytes =>
		files ? remote.open(bytes, { boardPath: files.boardPath, files: await files.list(), extra: files.extra }, proxy((path: string) => files.read(path)), number) : remote.open(bytes, undefined, undefined, number),
	)
	// A version that can not be read leaves the one before on the worker.
	board.then(
		() => (worker.good = number),
		() => worker.opened === number && (worker.opened = worker.good),
	)
	const build = async (clearance: number) => {
		const meshes = new Map((await remote.geometry(clearance)).map(b => [b.id, b.mesh ?? worker.meshes.get(b.id)!]))
		worker.meshes = meshes
		return { meshes: [...meshes.values()] }
	}
	const geometry = board.then(() => build(silkClearance))
	const models = board.then(async b => {
		progress.total = b.models.length
		const stamps = await remote.modelStamps()
		const out = new Map<string, StepMesh | null>(), stamped = new Map<string, StepMesh | null>()
		await Promise.all(
			b.models.map(async (m, i) => {
				const stamp = stamps[i] === null ? null : `${m.key} ${stamps[i]}`
				const mesh =
					(stamp && worker.models.get(stamp)) ||
					(await remote
						.stepModel(m.key)
						.then(async bytes => bytes && ((await stepMesh(bytes)) ?? readMesh?.(bytes) ?? null))
						.catch(() => null))
				out.set(m.key, mesh)
				if (stamp && mesh) stamped.set(stamp, mesh)
				progress.done++
			}),
		)
		worker.models = stamped
		return out
	})
	let preview: Promise<Remote<BoardWorkerApi>> | null = null
	const load: Board3dLoad = {
		highlight: (ids, ahead = false) => (ahead ? remote.highlightAhead(ids, number) : remote.highlight(ids, number)),
		remote,
		board,
		geometry,
		build: async clearance => (number === worker.opened ? build(clearance) : null),
		silkClearance,
		models,
		progress,
		preview: () =>
			(preview ??= (async () => {
				// (an edit's bytes are not a whole board: the worker has that)
				if (next) await board
				const b = (next && (await remote.boardBytes())) || (await bytes)
				if (workers.get(side) !== worker || worker.opened !== number) throw new Error("Another board is open")
				previewWorkers.get(side)?.terminate()
				const pw = boardWorker()
				const r = wrap<BoardWorkerApi>(pw)
				previewWorkers.set(side, { remote: r, terminate: () => pw.terminate() })
				await r.open(b)
				return r
			})()),
	}
	boards.set(side, { key, load })
	board.catch(() => boards.get(side)?.load === load && boards.delete(side))
	return load
}

// The last few selections' copper, kept: selecting one of them again shows it at once.
const HIGHLIGHTS_KEPT = 8
const AHEAD_AFTER = 4000 // ms
const HEAVY_NETS = 2 // built ahead once the board is loaded, and kept
function keepLast(build: (ids: number[], ahead?: boolean) => Promise<GeoMesh[]>, ahead: number[][], after = 0) {
	const kept = new Map<string, Promise<GeoMesh[]>>()
	const heavy = new Map<string, Promise<GeoMesh[]>>()
	const keyOf = (ids: number[]) => [...ids].sort((a, b) => a - b).join()
	const buildAhead = () => {
		for (const ids of ahead) {
			const key = keyOf(ids), job = kept.get(key) ?? build(ids, true)
			heavy.set(key, job)
			job.catch(() => heavy.delete(key))
		}
	}
	if (after) setTimeout(buildAhead, after)
	else buildAhead()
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

export function load3d(parser: Parser, data: ProjectData, boardKey: string, readBoard: ReadBoard, options: LoadOptions): Load3d {
	const { side = "primary", next = false } = options
	let load = loads.get(data)
	if (load) return load
	const early = startBoard3d(boardKey, readBoard, options)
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
				const next = await early.build(clearance)
				if (!next || mine !== asked) return null
				geometry.meshes = next.meshes
				loaded.silkClearance = clearance
				return next.meshes.filter(m => m.role === "silk")
			},
			// (while a board is being edited, not before the edits pause: the next one would wait behind it)
			highlight: keepLast(early.highlight, side === "primary" ? heaviestNets(scene) : [], next ? AHEAD_AFTER : 0),
			exportStep: (name, options, skipParts) => remote.exportStep(name, options, skipParts),
			exportPreview: async (options, silkClearance) => (await early.preview()).exportPreview(options, silkClearance),
			estimateStep: quality => remote.estimateStep(quality),
		}
		return loaded
	})()
	load = { done, progress }
	done.catch(() => loads.delete(data))
	loads.set(data, load)
	return load
}
