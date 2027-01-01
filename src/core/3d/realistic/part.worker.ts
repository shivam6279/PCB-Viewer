// The tree over one part of the triangles, and both packed for the shader. (its triangles' corners one after the other; own: their numbers on
// the whole board, below 0 for a mask)
import * as THREE from "three"
import { MeshBVH, MeshBVHUniformStruct, SAH } from "three-mesh-bvh"
self.onmessage = ev => {
	const t0 = performance.now()
	const { pos, own } = ev.data as { pos: Float32Array; own: Float32Array },
		ni = own.length,
		g = new THREE.BufferGeometry(),
		idx = new Uint32Array(ni)
	for (let i = 0; i < ni; i++) idx[i] = i
	g.setAttribute("position", new THREE.BufferAttribute(pos, 3))
	g.setIndex(new THREE.BufferAttribute(idx, 1))
	const bvh = new MeshBVH(g, { strategy: SAH, targetLeafSize: 4, maxDepth: 32 } as any),
		struct = new MeshBVHUniformStruct()
	struct.updateFrom(bvh)
	const bounds = (struct as any).bvhBounds.image.data as Float32Array,
		contents = (struct as any).bvhContents.image.data as Uint32Array,
		count = (bvh as any)._roots[0].byteLength / 32,
		order = g.index!.array
	const extra: number[][] = []
	let innerCount = 0
	const split = (from: number, n: number): number => {
		// -> its reference
		if (n <= 4) return (0x80000000 | (n << 27) | from) >>> 0
		const me = extra.length,
			half = n >> 1,
			node = new Array(16).fill(0)
		extra.push(node)
		for (const [a, c, at] of [
			[from, half, 0],
			[from + half, n - half, 8],
		] as const) {
			for (let x = 0; x < 3; x++) {
				let lo = Infinity,
					hi = -Infinity
				for (let i = a * 3; i < (a + c) * 3; i++) {
					const v = pos[order[i]! * 3 + x]!
					if (v < lo) lo = v
					if (v > hi) hi = v
				}
				node[at + x] = lo - 1e-6
				node[at + 4 + x] = hi + 1e-6
			}
			node[at + 3] = split(a, c)
		}
		return innerCount + me
	}
	const number = new Int32Array(count).fill(-1),
		inner: number[] = []
	for (let i = 0; i < count; i++)
		if (!(contents[i * 2]! & 0xffff0000)) {
			number[i] = inner.length
			inner.push(i)
		}
	innerCount = inner.length
	const ref = (i: number) => (number[i]! >= 0 ? number[i]! : split(contents[i * 2 + 1]!, contents[i * 2]! & 0xffff)),
		refs = new Uint32Array(inner.length * 2)
	inner.forEach((i, k) => {
		refs[k * 2] = ref(i + 1)
		refs[k * 2 + 1] = ref(i + contents[i * 2 + 1]!)
	})
	const root = innerCount ? 0 : ref(0),
		nodes = new Uint32Array((innerCount + extra.length) * 16),
		asFloat = new Float32Array(nodes.buffer)
	extra.forEach((n, i) =>
		n.forEach((v, x) => {
			if (x % 4 === 3) nodes[(innerCount + i) * 16 + x] = v
			else asFloat[(innerCount + i) * 16 + x] = v
		}),
	)
	inner.forEach((i, k) => {
		for (let s = 0; s < 2; s++) {
			const c = s ? i + contents[i * 2 + 1]! : i + 1,
				at = k * 16 + s * 8
			for (let a = 0; a < 3; a++) {
				asFloat[at + a] = bounds[c * 8 + a]!
				asFloat[at + 4 + a] = bounds[c * 8 + 4 + a]!
			}
			nodes[at + 3] = refs[k * 2 + s]!
		}
	})
	const tris = new Float32Array(ni * 4)
	for (let i = 0; i < ni; i += 3) {
		const a = order[i]! * 3
		for (let c = 0; c < 3; c++) {
			const q = order[i + c]!,
				k = (i + c) * 4
			for (let x = 0; x < 3; x++) tris[k + x] = c ? pos[q * 3 + x]! - pos[a + x]! : pos[a + x]!
			tris[k + 3] = c ? Math.abs(own[q]!) : own[q]!
		}
	}
	self.postMessage({ nodes, tris, root, ms: `${Math.round(t0)}+${Math.round(performance.now() - t0)}` }, { transfer: [nodes.buffer, tris.buffer] } as any)
}
