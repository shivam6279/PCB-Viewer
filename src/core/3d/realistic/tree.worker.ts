// The tree over the triangles, for the shader: split here into a few parts where that costs rays least, each part's own tree built beside the
// others' (part.worker.ts), then joined. A good tree takes one thread many seconds on a large board.
type Part = { ids: Uint32Array; box: Float64Array } | { left: Part; right: Part; box: Float64Array }
const BINS = 32,
	pool: Worker[] = [] // (kept for the joints in view, which come again and again)
// (a failure is sent back as a message: one inside a promise never reaches the page's onerror, which would wait for ever)
self.onmessage = ev => void build(ev).catch(e => self.postMessage({ failed: String(e?.message || e) }))
async function build(ev: MessageEvent) {
	const {
			pos,
			idx,
			isMask,
			spare = [0, 0],
			base,
		} = ev.data as {
			pos: Float32Array
			idx: Uint32Array
			isMask: Uint8Array
			spare?: [nodes: number, tris: number]
			base?: { node: number; tri: number; corner: number }
		},
		n = idx.length / 3,
		mid = new Float32Array(n * 3),
		lo = new Float32Array(n * 3),
		hi = new Float32Array(n * 3)
	for (let i = 0; i < n; i++) {
		const a = idx[i * 3]! * 3,
			b = idx[i * 3 + 1]! * 3,
			c = idx[i * 3 + 2]! * 3
		for (let x = 0; x < 3; x++) {
			const p = pos[a + x]!,
				q = pos[b + x]!,
				r = pos[c + x]!,
				k = i * 3 + x
			lo[k] = Math.min(p, q, r)
			hi[k] = Math.max(p, q, r)
			mid[k] = (lo[k]! + hi[k]!) / 2
		}
	}
	const empty = () => Float64Array.of(Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity),
		grow = (b: Float64Array, o: Float64Array) => {
			for (let x = 0; x < 3; x++) {
				if (o[x]! < b[x]!) b[x] = o[x]!
				if (o[x + 3]! > b[x + 3]!) b[x + 3] = o[x + 3]!
			}
		}
	const area = (b: Float64Array) => {
		const x = b[3]! - b[0]!,
			y = b[4]! - b[1]!,
			z = b[5]! - b[2]!
		return x < 0 ? 0 : x * y + y * z + z * x
	}
	const boxOf = (ids: Uint32Array) => {
		const b = empty()
		for (const i of ids)
			for (let x = 0; x < 3; x++) {
				const k = i * 3 + x
				if (lo[k]! < b[x]!) b[x] = lo[k]!
				if (hi[k]! > b[x + 3]!) b[x + 3] = hi[k]!
			}
		return b
	}
	const cut = (ids: Uint32Array): [Uint32Array, Uint32Array] => {
		const some = ids.length > 50000 ? ids.filter((_, i) => i % 8 === 0) : ids // (where to cut shows from a share of them)
		const from = [Infinity, Infinity, Infinity],
			to = [-Infinity, -Infinity, -Infinity]
		for (const i of some)
			for (let x = 0; x < 3; x++) {
				const m = mid[i * 3 + x]!
				if (m < from[x]!) from[x] = m
				if (m > to[x]!) to[x] = m
			}
		let best = Infinity,
			axis = -1,
			at = 0
		for (let x = 0; x < 3; x++) {
			const k = BINS / (to[x]! - from[x]!)
			if (!Number.isFinite(k)) continue
			const count = new Uint32Array(BINS),
				box = Array.from({ length: BINS }, empty)
			for (const i of some) {
				const b = Math.min(BINS - 1, Math.max(0, (mid[i * 3 + x]! - from[x]!) * k) | 0),
					o = box[b]!
				count[b]!++
				for (let y = 0; y < 3; y++) {
					const j = i * 3 + y
					if (lo[j]! < o[y]!) o[y] = lo[j]!
					if (hi[j]! > o[y + 3]!) o[y + 3] = hi[j]!
				}
			}
			const right = new Float64Array(BINS),
				r = empty()
			let c = 0
			for (let b = BINS - 1; b > 0; b--) {
				grow(r, box[b]!)
				c += count[b]!
				right[b] = area(r) * c
			}
			const l = empty()
			c = 0
			for (let b = 1; b < BINS; b++) {
				grow(l, box[b - 1]!)
				c += count[b - 1]!
				const cost = area(l) * c + right[b]!
				if (c > some.length * 0.08 && c < some.length * 0.92 && cost < best) {
					best = cost
					axis = x
					at = b
				}
			} // (not a sliver: the parts are to be done at about the same time)
		}
		if (axis < 0) return [ids.slice(0, ids.length >> 1), ids.slice(ids.length >> 1)]
		const k = BINS / (to[axis]! - from[axis]!),
			left = new Uint32Array(ids.length),
			right = new Uint32Array(ids.length)
		let a = 0,
			b = 0
		for (const i of ids)
			if (Math.min(BINS - 1, ((mid[i * 3 + axis]! - from[axis]!) * k) | 0) < at) left[a++] = i
			else right[b++] = i
		return [left.slice(0, a), right.slice(0, b)]
	}
	const all = new Uint32Array(n)
	for (let i = 0; i < n; i++) all[i] = i
	const many = n < 40000 ? 1 : Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) >> 1)),
		leaves: any[] = [{ ids: all, box: boxOf(all) }],
		top: Part = leaves[0]
	while (leaves.length < many) {
		leaves.sort((a, b) => b.ids.length - a.ids.length)
		const p = leaves.shift(),
			[l, r] = cut(p.ids)
		p.left = { ids: l, box: boxOf(l) }
		p.right = { ids: r, box: boxOf(r) }
		delete p.ids
		leaves.push(p.left, p.right)
	}
	const built = await Promise.all(
		leaves.map(
			({ ids }) =>
				new Promise<{ nodes: Uint32Array; tris: Float32Array; root: number }>((done, fail) => {
					const p = new Float32Array(ids.length * 9),
						own = new Float32Array(ids.length * 3)
					let k = 0
					for (const i of ids)
						for (let c = 0; c < 3; c++, k++) {
							const q = idx[i * 3 + c]!
							p[k * 3] = pos[q * 3]!
							p[k * 3 + 1] = pos[q * 3 + 1]!
							p[k * 3 + 2] = pos[q * 3 + 2]!
							own[k] = isMask[q] ? -q : q
						}
					const w = pool.pop() ?? new Worker(new URL("./part.worker.ts", import.meta.url), { type: "module" })
					w.onerror = e => fail(new Error(e.message || "a tree worker did not start"))
					w.onmessage = e => {
						if (base) pool.push(w)
						else w.terminate()
						done(e.data)
					}
					w.postMessage({ pos: p, own }, [p.buffer, own.buffer])
				}),
		),
	)
	const sized = (texels: number) => 4096 * Math.ceil(texels / 4096),
		heads = leaves.length - 1
	let nn = heads,
		nt = 0
	for (const b of built) {
		nn += b.nodes.length / 16
		nt += b.tris.length / 12
	}
	const nodes = new Uint32Array((sized(nn * 4) + spare[0] * 4096) * 4),
		asFloat = new Float32Array(nodes.buffer),
		tris = new Float32Array((sized(nt * 3) + spare[1] * 4096) * 4),
		refs = new Map<unknown, number>()
	let node = heads,
		tri = 0
	built.forEach(({ nodes: a, tris: t, root }, i) => {
		const moved = (r: number) => (r >= 0x80000000 ? r + tri : r + node)
		nodes.set(a, node * 16)
		tris.set(t, tri * 12)
		for (let k = node * 16 + 3, end = node * 16 + a.length; k < end; k += 8) nodes[k] = moved(nodes[k]!)
		refs.set(leaves[i], moved(root))
		node += a.length / 16
		tri += t.length / 12
	})
	let head = 0
	const join = (p: any): number => {
		if (!p.left) return refs.get(p)!
		const me = head++
		;[p.left, p.right].forEach((c: any, s) => {
			for (let x = 0; x < 3; x++) {
				asFloat[me * 16 + s * 8 + x] = c.box[x] - 1e-6
				asFloat[me * 16 + s * 8 + 4 + x] = c.box[x + 3] + 1e-6
			}
			nodes[me * 16 + s * 8 + 3] = join(c)
		})
		return me
	}
	join(top)
	if (base) {
		for (let k = 3; k < nn * 16; k += 8) nodes[k] = nodes[k]! >= 0x80000000 ? nodes[k]! + base.tri : nodes[k]! + base.node
		for (let k = 3; k < nt * 12; k += 4) tris[k]! += base.corner
	}
	self.postMessage({ nodes, tris, rows: [sized(nn * 4) / 4096, sized(nt * 3) / 4096], box: top.box }, { transfer: [nodes.buffer, tris.buffer] } as any)
}
