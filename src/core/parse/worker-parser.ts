import { wrap, type Remote } from "comlink"
import type { Parser } from "./parser"
import type { WorkerApi } from "./parse-service"

// (a page's own parse worker in its place: parseService with hooks)
const parseWorker = () => new Worker(new URL("./parse.worker.ts", import.meta.url), { type: "module" })

const parserOn = (api: () => Remote<WorkerApi>): Parser => ({
	parseProjectFile: bytes => api().parseProjectFile(bytes),
	parseSheetLinks: bytes => api().parseSheetLinks(bytes),
	renderSheetSvg: (bytes, options) => api().renderSheetSvg(bytes, options),
	buildProjectData: input => api().buildProjectData(input),
	getPcbScene: () => api().getPcbScene(),
})

// A parser on a worker of its own, for a second project held at the same time (the worker keeps one
// project's compiled state). dispose() ends the worker.
export function separateWorkerParser(makeWorker = parseWorker): Parser & { dispose(): void } {
	const worker = makeWorker()
	const own = wrap<WorkerApi>(worker)
	return { ...parserOn(() => own), dispose: () => worker.terminate() }
}

let remote: Remote<WorkerApi> | null = null

export function workerParser(): Parser {
	return parserOn(() => (remote ??= wrap<WorkerApi>(parseWorker())))
}
