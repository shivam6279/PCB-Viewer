// A converted STEP model and where it comes from: the board's embedded files, converted in a small
// pool of workers, each distinct file once (boards embed the same file many times), and cached in
// IndexedDB by content hash so a reopened board shows its parts at once.
import { wrap, type Remote } from "comlink"
import { get, set } from "idb-keyval"
import type { StepWorkerApi } from "./step.worker"

export interface StepMesh {
	positions: Float32Array // mm
	normals: Float32Array
	colors: Uint8Array // rgba per vertex; alpha 0 = no colour in the file
	index: Uint32Array
}

const CACHE_VERSION = 7
const pool: Remote<StepWorkerApi>[] = []
let next = 0
const POOL_SIZE = Math.max(1, Math.min(4, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1))

function worker(): Remote<StepWorkerApi> {
	if (pool.length < POOL_SIZE) pool.push(wrap<StepWorkerApi>(new Worker(new URL("./step.worker.ts", import.meta.url), { type: "module" })))
	return pool[next++ % pool.length]!
}

// The cache key's content hash. SHA-1 where the page has crypto.subtle; a page served over plain http from
// another machine (the PnP machine's web page, http://<pi>:8080) isn't a secure context and has none: every
// model then failed and the board showed bare outlines. There, FNV-1a (two 32-bit lanes) and the length: it
// only names a cache entry
export async function hash(bytes: Uint8Array): Promise<string> {
	if (globalThis.crypto?.subtle) {
		const digest = await crypto.subtle.digest("SHA-1", bytes as Uint8Array<ArrayBuffer>)
		return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("")
	}
	return fnv(bytes)
}

export function fnv(bytes: Uint8Array): string {
	let a = 0x811c9dc5, b = 0x01000193 ^ bytes.length
	for (let i = 0; i < bytes.length; i++) {
		a = Math.imul(a ^ bytes[i]!, 0x01000193)
		b = Math.imul(b ^ bytes[bytes.length - 1 - i]!, 0x01000193)
	}
	return `fnv-${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}-${bytes.length}`
}

const inFlight = new Map<string, Promise<StepMesh | null>>()

// Whether a file is STEP at all. Footprints can embed other CAD formats (a SolidWorks .sldprt, read by
// Altium through its own licensed import); those aren't converted, the part shows as missing.
export function isStep(bytes: Uint8Array): boolean {
	return new TextDecoder().decode(bytes.subarray(0, 64)).trimStart().startsWith("ISO-10303-21")
}

// One STEP file as a mesh: from the cache, or converted (and cached). Null when it can't be read.
export async function stepMesh(bytes: Uint8Array): Promise<StepMesh | null> {
	if (!isStep(bytes)) return null
	const key = `step:${CACHE_VERSION}:${await hash(bytes)}`
	let pending = inFlight.get(key)
	if (!pending) {
		pending = (async () => {
			try {
				const cached = await get<StepMesh>(key)
				if (cached) return cached
			} catch {
				// No IndexedDB (private window): convert every time.
			}
			const mesh = await worker().convert(bytes)
			if (mesh) set(key, mesh).catch(() => {})
			return mesh
		})()
		inFlight.set(key, pending)
	}
	return pending
}

// An assembly the STEP export wrote, coloured as it was written (see the worker's convertAssembly).
// Not cached: the export dialog's preview keeps its own. In a worker of its own, so the preview never
// holds up the board's part models in the pool.
let assemblyWorker: Remote<StepWorkerApi> | null = null
export function stepAssemblyMesh(bytes: Uint8Array, layers: Record<string, number[]>, models: Uint8Array[]): Promise<StepMesh | null> {
	assemblyWorker ??= wrap<StepWorkerApi>(new Worker(new URL("./step.worker.ts", import.meta.url), { type: "module" }))
	return assemblyWorker.convertAssembly(bytes, layers, models)
}
