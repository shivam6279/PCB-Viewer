// The lights as studio lamps, shown while one of their sliders is held: a softbox on a stand for each, set up round the board and staying
// there however the view is turned (seen from below, the board lies turned over on the same table: as the picture itself is lit). In the view
// where they stand, and beside it the whole set in small, for near by they are out of the frame.
import * as THREE from "three"
import { lampsOf, type Light } from "./trace"

const UP = new THREE.Vector3(0, 0, 1),
	plastic = new THREE.MeshStandardMaterial({ color: 0x4b4f57, roughness: 0.55, side: THREE.DoubleSide }),
	steel = new THREE.MeshStandardMaterial({ color: 0xa9adb3, roughness: 0.35, metalness: 0.3 })
const box = new THREE.BoxGeometry(1, 1, 1),
	tube = new THREE.CylinderGeometry(1, 1, 1, 20),
	ball = new THREE.SphereGeometry(1, 16, 12)
const rod = (a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material = steel) => {
	const o = new THREE.Mesh(tube, m),
		d = b.clone().sub(a),
		l = Math.max(d.length(), 1e-6)
	o.scale.set(r, l, r)
	o.position.copy(a).addScaledVector(d, 0.5)
	o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.divideScalar(l))
	return o
}
const knob = (at: THREE.Vector3, r: number) => {
	const o = new THREE.Mesh(ball, plastic)
	o.position.copy(at)
	o.scale.setScalar(r)
	return o
}
// The four walls of a softbox: from its face (x by y, at 0) back to the lamp's ring
function shell(x: number, y: number, deep: number) {
	const n = 0.045,
		f = [
			[-x, -y],
			[x, -y],
			[x, y],
			[-x, y],
		],
		b = [
			[-n, -n],
			[n, -n],
			[n, n],
			[-n, n],
		],
		p: number[] = []
	for (let i = 0; i < 4; i++) {
		const j = (i + 1) % 4,
			A = [...f[i]!, 0],
			B = [...f[j]!, 0],
			C = [...b[j]!, deep],
			D = [...b[i]!, deep]
		p.push(...A, ...B, ...C, ...A, ...C, ...D)
	}
	const g = new THREE.BufferGeometry()
	g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3))
	g.computeVertexNormals()
	return g
}
// One lamp. All in shares of how far off it stands; the middle of the board is 0, the table's plane z = 0.
function lampModel(l: ReturnType<typeof lampsOf>[number], strength: number) {
	const all = new THREE.Group(),
		head = new THREE.Group(),
		x = 0.09 + 0.2 * Math.min(l.half[0], 0.8),
		y = 0.07 + 0.2 * Math.min(l.half[1], 0.6),
		at = l.w.clone(),
		glow = new THREE.Color(...(l.rgb as [number, number, number])).multiplyScalar(0.45 + 0.55 * strength)
	head.position.copy(at)
	head.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(l.u, l.v, l.w)) // (its face looks along -w, at the board)
	head.add(new THREE.Mesh(shell(x, y, 0.15), plastic))
	const face = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: glow }))
	face.scale.set(2 * x * 0.96, 2 * y * 0.96, 0.008)
	head.add(face)
	for (const s of [-1, 1]) {
		const a = new THREE.Mesh(box, plastic),
			b = new THREE.Mesh(box, plastic)
		a.scale.set(2 * x + 0.02, 0.014, 0.03)
		a.position.y = s * y
		b.scale.set(0.014, 2 * y + 0.02, 0.03)
		b.position.x = s * x
		head.add(a, b)
	}
	const z = (v: number) => new THREE.Vector3(0, 0, v)
	head.add(
		rod(z(0.14), z(0.16), 0.058),
		rod(z(0.16), z(0.3), 0.042, plastic),
		rod(z(0.3), z(0.308), 0.034),
		rod(new THREE.Vector3(0.03, 0.045, 0.24), new THREE.Vector3(-0.03, 0.045, 0.24), 0.008),
	)
	all.add(head)
	// the stand: under the lamp, or for one overhead beside the board, with an arm reaching over
	const neck = at.clone().addScaledVector(l.w, 0.23).addScaledVector(l.v, -0.05),
		way = new THREE.Vector3(l.w.x, l.w.y, 0),
		flat = way.length()
	way.normalize()
	if (flat < 0.25) way.applyAxisAngle(UP, 2.2) // (straight overhead: its stand goes behind, between the others)
	const over = flat < 0.7,
		foot = over ? way.clone().multiplyScalar(1.0) : new THREE.Vector3(neck.x, neck.y, 0),
		top = foot.clone().setZ(over ? neck.z * 0.92 : neck.z)
	all.add(
		rod(foot.clone().setZ(0.1), top, 0.011),
		rod(foot.clone().setZ(0.1), foot.clone().setZ(0.1 + (top.z - 0.1) * 0.55), 0.016),
		knob(top, 0.026),
		knob(foot.clone().setZ(0.1 + (top.z - 0.1) * 0.55), 0.024),
		knob(foot.clone().setZ(0.2), 0.024),
	)
	if (over) {
		const back = top.clone().sub(neck).setLength(0.22)
		all.add(rod(neck, top.clone().add(back), 0.011), rod(top.clone().add(back), top.clone().add(back.clone().setLength(0.3)), 0.034, plastic))
	} // (and a weight behind)
	for (let i = 0; i < 3; i++) {
		const a = Math.atan2(way.y, way.x) + (i * 2 * Math.PI) / 3,
			out = foot
				.clone()
				.add(new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(0.17))
				.setZ(0.008)
		all.add(rod(foot.clone().setZ(0.2), out, 0.009), knob(out, 0.014), rod(foot.clone().setZ(0.09), foot.clone().lerp(out, 0.5).setZ(0.104), 0.006))
	}
	// its beam
	const beam = new THREE.BufferGeometry(),
		c = [
			[-x, -y],
			[x, -y],
			[x, y],
			[-x, y],
		].map(([a, b]) => at.clone().addScaledVector(l.u, a!).addScaledVector(l.v, b!)),
		pos: number[] = [],
		col: number[] = []
	for (let i = 0; i < 4; i++)
		for (const [v, k] of [
			[c[i]!, 1],
			[c[(i + 1) % 4]!, 1],
			[new THREE.Vector3(), 0],
		] as const) {
			pos.push(v.x, v.y, v.z)
			col.push(...l.rgb, 0.4 * k * strength)
		}
	beam.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3))
	beam.setAttribute("color", new THREE.Float32BufferAttribute(col, 4))
	const ray = new THREE.Mesh(beam, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide }))
	ray.renderOrder = 2
	ray.layers.set(1)
	/* (in the small picture only: over the view it would hide the light itself) */ all.add(ray)
	return all
}

const scene = new THREE.Scene(),
	set = new THREE.Group(),
	sun = [0, 1, 2, 3].map(() => new THREE.DirectionalLight()),
	sky = new THREE.HemisphereLight(0xffffff, 0x9a9da3, 2.2)
const clay = new THREE.MeshStandardMaterial({ color: 0x9da2a9, roughness: 0.9, flatShading: true, side: THREE.DoubleSide }),
	unseen = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide }),
	board = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(new THREE.BufferGeometry(), clay)
const table = new THREE.Mesh(new THREE.CircleGeometry(1, 96), new THREE.MeshStandardMaterial({ color: 0x55595f, roughness: 1 }))
board.frustumCulled = false
for (const s of sun) {
	set.add(s, s.target)
}
scene.add(set, sky, board)
set.add(table)
const frame = Object.assign(document.createElement("div"), { className: "light-set" })
frame.setAttribute("aria-hidden", "true")

let on = false,
	held = false,
	hush = 0,
	models: THREE.Object3D[] = [],
	redraw = () => {}
export const rigOn = () => on
export function onRig(f: () => void) {
	redraw = f
}
export function hideRig() {
	held = false
	clearTimeout(hush)
	if (!on) return
	on = false
	frame.remove()
	redraw()
}
export function holdRig(is: boolean) {
	held = is
	clearTimeout(hush)
	if (!is) hideRig()
}
// How the lights stand now; held: till let go, else (the keyboard) for a moment
export function setRig(light: Light, bright: number) {
	for (const m of models) {
		set.remove(m)
		m.traverse(o => {
			const q = o as THREE.Mesh
			if (!q.isMesh) return
			if (![box, tube, ball].includes(q.geometry as never)) q.geometry.dispose()
			if (q.material !== plastic && q.material !== steel) (q.material as THREE.Material).dispose()
		})
	}
	const lamps = lampsOf(light),
		most = Math.max(...lamps.map(l => l.power))
	models = []
	sun.forEach((s, i) => {
		const l = lamps[i]
		s.visible = !!l
		if (l) {
			s.position.copy(l.w)
			s.color.setRGB(...(l.rgb as [number, number, number]))
			s.intensity = 2.4 * (l.power / most) * 2 ** bright
		}
	})
	for (const l of lamps) {
		const m = lampModel(l, Math.min(1, Math.sqrt(l.power / most) * 2 ** (bright * 0.4)))
		models.push(m)
		set.add(m)
	}
	on = true
	clearTimeout(hush)
	if (!held) hush = window.setTimeout(hideRig, 1200)
	redraw()
}
// Over the picture just drawn. solid: the board and its parts as the picture has them; up, floor: the side it lies on and the table's height
export function drawRig(e: any, solid: THREE.BufferGeometry, up: number, floor: number) {
	const r = e.renderer as THREE.WebGLRenderer,
		w = e.canvas.clientWidth,
		h = e.canvas.clientHeight,
		b = [0, 1, 2, 3].map(i =>
			e.scene.objects.reduce((m: number, o: any) => Math[i < 2 ? "min" : "max"](m, o.bbox[i]), i < 2 ? Infinity : -Infinity),
		) as number[]
	const cx = ((b[0]! + b[2]!) / 2 - e.frame.cx) * 0.0254,
		cy = ((b[1]! + b[3]!) / 2 - e.frame.cy) * 0.0254,
		half = Math.hypot(b[2]! - b[0]!, b[3]! - b[1]!) * 0.0127,
		R = 1.55 * half
	set.position.set(cx, cy, floor)
	set.rotation.set(0, up > 0 ? 0 : Math.PI, 0)
	set.scale.setScalar(R)
	table.scale.setScalar(1.45)
	board.geometry = solid
	const { autoClear } = r,
		view = r.getViewport(new THREE.Vector4()),
		scissor = r.getScissor(new THREE.Vector4()),
		test = r.getScissorTest(),
		clear = r.getClearColor(new THREE.Color()),
		alpha = r.getClearAlpha()
	r.setRenderTarget(null)
	r.autoClear = false
	// where they stand, in the view itself
	const own = e.camera.clone() as THREE.PerspectiveCamera,
		far = own.position.distanceTo(set.position)
	own.near = own.isPerspectiveCamera ? Math.max(far * 0.01, 0.05) : -20 * R
	own.far = far + 6 * R
	own.updateProjectionMatrix()
	own.updateMatrixWorld()
	table.visible = false
	board.material = unseen
	board.renderOrder = -1
	r.clearDepth()
	r.render(scene, own)
	// the whole set in small, from the same quarter but never straight down or flat along the table
	const W = Math.round(Math.min(420, w * 0.36)),
		H = Math.round(W * 0.7),
		eye = new THREE.PerspectiveCamera(30, W / H, R * 0.1, R * 30),
		m = e.camera.matrixWorld.elements,
		back = new THREE.Vector3(m[8], m[9], 0),
		lift = new THREE.Vector3(m[4], m[5], 0),
		side = (back.length() > 0.25 ? back : lift.negate()).normalize(),
		tilt = Math.min(1.15, Math.max(0.85, Math.acos(Math.min(1, Math.abs(m[10])))))
	eye.layers.enable(1)
	eye.up.set(0, 0, up)
	const mid = set.position.clone().addScaledVector(UP, up * R * 0.36)
	eye.position
		.copy(mid)
		.addScaledVector(side, Math.sin(tilt) * R * 4.5)
		.addScaledVector(UP, up * Math.cos(tilt) * R * 4.5)
	eye.lookAt(mid)
	const parent = e.canvas.parentElement as HTMLElement
	if (frame.parentElement !== parent) parent.append(frame)
	frame.style.width = `${W + 2}px`
	frame.style.height = `${H + 2}px`
	r.setScissorTest(true)
	r.setViewport(w - 13 - W, 13, W, H)
	r.setScissor(w - 13 - W, 13, W, H)
	r.setClearColor(0x2b2e33, 1)
	r.clear(true, true, false)
	table.visible = true
	board.material = clay
	r.render(scene, eye)
	r.setViewport(view)
	r.setScissor(scissor)
	r.setScissorTest(test)
	r.setClearColor(clear, alpha)
	r.autoClear = autoClear
}
