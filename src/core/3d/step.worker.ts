// STEP file -> triangle mesh, with the model's own face colours, in a worker (OpenCascade WASM via
// occt-import-js). Lengths come back in mm.
import { expose, transfer } from "comlink"
import occtFactory from "occt-import-js"
import wasmUrl from "occt-import-js/dist/occt-import-js.wasm?url"
import type { StepMesh } from "./step-mesh"
import { repairFaces } from "./step-repair"
import { pairSolids, stepStyles } from "./step-styles"

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))

let occt: Promise<any> | null = null
const load = () => (occt ??= occtFactory({ locateFile: () => wasmUrl }))

// A STEP file read by occt, with each face's colour: occt's own, else the file's styles read from its
// text (StepStyles: the importer misses some files' styles and resolves part-vs-solid colours
// inconsistently), each mesh paired with the solid it is drawn from (pairSolids: by order, or by face
// count where a sub-part is placed more than once). occt-import-js reports colours linearised; the
// file's own values are sRGB. Curves: a small one (a pin, a fillet) is cut by the angle, in radians, at least 32
// sides to the circle; a larger one by how far its sides stray, a thousandth of the model's size.
async function read(bytes: Uint8Array) {
	const o = await load()
	const r = o.ReadStepFile(bytes, { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.001, angularDeflection: 0.2 })
	if (!r?.success) return null
	const text = new TextDecoder().decode(bytes)
	const styles = stepStyles(text)
	const meshes = r.meshes as any[]
	repairFaces(meshes, text) // (a face the mesher lost the middle of: again from the file's surface)
	const solidOf = styles ? pairSolids(meshes.map(m => (m.brep_faces ?? []).length), styles.solids) : []
	// A mesh's colour, and its faces' (undefined: none of their own).
	const meshColour = (meshIndex: number): number[] | undefined =>
		lin(solidOf[meshIndex]?.color) ?? meshes[meshIndex].color ?? (styles?.colors.length === 1 ? lin(styles.colors[0]) : undefined)
	const faceColour = (meshIndex: number, faceIndex: number): number[] | undefined => {
		const f = (meshes[meshIndex].brep_faces ?? [])[faceIndex]
		if (f?.color) return f.color
		const faces = solidOf[meshIndex]?.faces
		return faces && faces.length === (meshes[meshIndex].brep_faces ?? []).length ? lin(faces[faceIndex]) : undefined
	}
	// How opaque a mesh is, and a face with a style of its own (undefined: as its mesh).
	const meshOpacity = (meshIndex: number): number => solidOf[meshIndex]?.opacity ?? 1
	const faceOpacity = (meshIndex: number, faceIndex: number): number | undefined => {
		const s = solidOf[meshIndex]
		if (!s || s.faces.length !== (meshes[meshIndex].brep_faces ?? []).length || !s.faces[faceIndex]) return undefined
		return s.faceOpacity?.[faceIndex] ?? 1
	}
	return { root: r.root, meshes, meshColour, faceColour, meshOpacity, faceOpacity }
}
const lin = (c: number[] | null | undefined) => (c ? c.map(srgbToLinear) : undefined)

// Meshes into one StepMesh, each painted with its colour and, over it, its faces' own.
function merge({ meshes, meshColour, faceColour, meshOpacity, faceOpacity }: NonNullable<Awaited<ReturnType<typeof read>>>): StepMesh {
	let vertices = 0, indices = 0
	for (const m of meshes) {
		vertices += m.attributes.position.array.length / 3
		indices += m.index.array.length
	}
	const positions = new Float32Array(vertices * 3)
	const normals = new Float32Array(vertices * 3)
	const colors = new Uint8Array(vertices * 4) // alpha 0 = no colour in the file: use the body's; else how opaque
	const index = new Uint32Array(indices)
	let v = 0, i = 0
	for (const [meshIndex, m] of meshes.entries()) {
		const p = m.attributes.position.array as number[]
		const n = m.attributes.normal?.array as number[] | undefined
		positions.set(p, v * 3)
		if (n) normals.set(n, v * 3)
		const count = p.length / 3
		const paint = (from: number, to: number, c: number[] | undefined, opacity: number) => {
			if (!c) return
			const a = Math.max(1, Math.round(opacity * 255))
			for (let k = from; k < to; k++) colors.set([c[0]! * 255, c[1]! * 255, c[2]! * 255, a], (v + k) * 4)
		}
		const whole = meshColour(meshIndex), opaque = meshOpacity(meshIndex)
		paint(0, count, whole, opaque)
		const idx = m.index.array as number[]
		for (let k = 0; k < idx.length; k++) index[i + k] = idx[k]! + v
		// Per-face colours override the mesh colour: paint the vertices of each face's triangles.
		for (const [faceIndex, f] of ((m.brep_faces ?? []) as any[]).entries()) {
			const color = faceColour(meshIndex, faceIndex), own = faceOpacity(meshIndex, faceIndex) ?? opaque
			if (!color) continue
			for (let t = f.first; t <= f.last; t++) for (let c = 0; c < 3; c++) paint(idx[t * 3 + c]!, idx[t * 3 + c]! + 1, color, own)
		}
		v += count
		i += idx.length
	}
	return { positions, normals, colors, index }
}

async function convert(bytes: Uint8Array): Promise<StepMesh | null> {
	const r = await read(bytes)
	return r && merge(r)
}

const api = {
	async convert(bytes: Uint8Array) {
		const mesh = await convert(bytes)
		return mesh ? transfer(mesh, [mesh.positions.buffer, mesh.normals.buffer, mesh.colors.buffer, mesh.index.buffer]) : null
	},
}
export type StepWorkerApi = typeof api
expose(api)
