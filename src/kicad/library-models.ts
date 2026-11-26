// KiCad's standard 3D models. A footprint from KiCad's own libraries names its model by a variable that
// points into the KiCad install of whoever opens it (${KICAD9_3DMODEL_DIR}/Resistor_SMD.3dshapes/...),
// so the project never holds the file. They are read here from KiCad's published library
// (kicad-packages3D on GitLab, through its API: its plain file links refuse other sites), at the newest
// release of the KiCad version the variable names, so a board always gets the models of its own
// library version. Each file is kept in IndexedDB once fetched.
import { get, set } from "idb-keyval"

const PROJECT = "https://gitlab.com/api/v4/projects/kicad%2Flibraries%2Fkicad-packages3D"
const MAX_IN_FLIGHT = 6

// The library path of a model a footprint names, and the KiCad major version whose library it is in;
// null when it is not in KiCad's library. "${KICAD9_3DMODEL_DIR}/X.3dshapes/Y.wrl" -> 9, "X.3dshapes/Y.step".
// ${KISYS3DMOD} (KiCad 5 and 6) takes the version that saved the board.
export function libraryModel(path: string, boardMajor: number): { major: number; path: string } | null {
	const m = /^\$[{(](KICAD(\d+)_3DMODEL_DIR|KISYS3DMOD)[})][\\/](.+)$/.exec(path.trim())
	if (!m) return null
	const major = m[2] ? Number(m[2]) : Math.min(boardMajor || 6, 6)
	const rest = m[3]!.replaceAll("\\", "/").replace(/\.(wrl|stp|step|wings)$/i, "")
	if (!/\.3dshapes\//.test(rest)) return null
	return { major, path: `${rest}.step` }
}

// The newest release of each major version (9 -> "9.0.9"); x.y.z.w hotfix tags count, release candidates don't.
let releases: Promise<Map<number, string>> | null = null
function newestReleases(): Promise<Map<number, string>> {
	releases ??= (async () => {
		const out = new Map<number, string>()
		const byMajor = new Map<number, number[]>()
		try {
			for (let page = 1; page <= 5; page++) {
				const r = await fetch(`${PROJECT}/repository/tags?per_page=100&page=${page}`)
				if (!r.ok) break
				const tags = (await r.json()) as { name: string }[]
				for (const { name } of tags) {
					if (!/^\d+(\.\d+)+$/.test(name)) continue
					const parts = name.split(".").map(Number)
					const best = byMajor.get(parts[0]!)
					if (!best || compare(parts, best) > 0) {
						byMajor.set(parts[0]!, parts)
						out.set(parts[0]!, name)
					}
				}
				if (tags.length < 100) break
			}
		} catch {
			// Offline: each version's first release below.
		}
		return out
	})()
	return releases
}

function compare(a: number[], b: number[]): number {
	for (let k = 0; k < Math.max(a.length, b.length); k++) if ((a[k] ?? 0) !== (b[k] ?? 0)) return (a[k] ?? 0) - (b[k] ?? 0)
	return 0
}

let inFlight = 0
const waiting: (() => void)[] = []
async function limited<T>(fn: () => Promise<T>): Promise<T> {
	if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>(resolve => waiting.push(resolve))
	inFlight++
	try {
		return await fn()
	} finally {
		inFlight--
		waiting.shift()?.()
	}
}

const pending = new Map<string, Promise<Uint8Array | null>>()

// A library model's STEP file, from the cache or KiCad's library; null when it isn't there. Looked for
// in the library of the version its footprint names, then of the KiCad that saved the board, then the
// newest: a board saved by KiCad 9 can name a KiCad 8 path for a model the 8 library never had.
export function fetchLibraryModel(major: number, boardMajor: number, path: string): Promise<Uint8Array | null> {
	const id = `${major}:${boardMajor}:${path}`
	let p = pending.get(id)
	if (p) return p
	p = (async () => {
		const known = await newestReleases()
		const newest = Math.max(0, ...known.keys())
		const majors = [...new Set([major, ...(boardMajor > major ? [boardMajor] : []), ...(newest > Math.max(major, boardMajor) ? [newest] : [])])]
		for (const m of majors) {
			const bytes = await fromTag(known.get(m) ?? `${m}.0.0`, path)
			if (bytes) return bytes
		}
		return null
	})()
	pending.set(id, p)
	p.then(b => b || pending.delete(id))
	return p
}

async function fromTag(tag: string, path: string): Promise<Uint8Array | null> {
	const key = `kicadlib:${tag}:${path}`
	try {
		const cached = await get<Uint8Array>(key)
		if (cached) return cached
	} catch {
		// No IndexedDB: fetch every time.
	}
	const bytes = await limited(async () => {
		const r = await fetch(`${PROJECT}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(tag)}`)
		return r.ok ? new Uint8Array(await r.arrayBuffer()) : null
	}).catch(() => null)
	if (bytes) set(key, bytes).catch(() => {})
	return bytes
}
