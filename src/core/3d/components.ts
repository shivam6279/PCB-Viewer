// Component bodies as three.js meshes: STEP models placed by Altium's rule (see Board3dBody), and
// extruded outlines for bodies without a model. One group per component, so a click can find the
// component and a selection can grey out the others.
import * as THREE from "three"
import type { Board3d, Board3dBody, Rgb } from "./board3d"
import { MM, type BoardFrame } from "./frame"
import { desaturated, dimmable, srgb, type Dimmer } from "./materials"
import type { StepMesh } from "./step-mesh"

const DEG = Math.PI / 180

// Altium's placement of a body's model, in world mm (see Board3dBody).
export function bodyMatrix(b: Board3dBody, f: BoardFrame): THREE.Matrix4 {
	if (b.place) return new THREE.Matrix4().makeTranslation(-f.cx * MM, -f.cy * MM, 0).multiply(new THREE.Matrix4().fromArray(b.place))
	const model = new THREE.Matrix4().makeRotationZ(b.rz * DEG)
		.multiply(new THREE.Matrix4().makeRotationY(b.ry * DEG))
		.multiply(new THREE.Matrix4().makeRotationX(b.rx * DEG))
	const x = (b.x - f.cx) * MM, y = (b.y - f.cy) * MM
	if (b.side === "top") return new THREE.Matrix4().makeTranslation(x, y, b.dz * MM).multiply(model)
	return new THREE.Matrix4().makeTranslation(x, y, -f.thickness - b.dz * MM).multiply(new THREE.Matrix4().makeRotationX(Math.PI)).multiply(model)
}

// Geometry for one STEP mesh, its uncoloured faces painted in the body's colour (cached per colour).
const geometries = new WeakMap<StepMesh, Map<string, THREE.BufferGeometry>>()
export function stepGeometry(mesh: StepMesh, fallback: Rgb): THREE.BufferGeometry {
	let byColor = geometries.get(mesh)
	if (!byColor) geometries.set(mesh, (byColor = new Map()))
	const key = fallback.join(",")
	let g = byColor.get(key)
	if (g) return g
	g = new THREE.BufferGeometry()
	g.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3))
	g.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3))
	const n = mesh.positions.length / 3
	const colors = new Float32Array(n * 3)
	for (let i = 0; i < n; i++) {
		const own = mesh.colors[i * 4 + 3]! > 0
		// A STEP file's colours are taken as linear (an STM32 body of 0.07 shows as #4b4b4b, an
		// aluminium can of 0.50/0.56/0.60 as #bec9cf); body colours are sRGB.
		for (let c = 0; c < 3; c++) colors[i * 3 + c] = own ? mesh.colors[i * 4 + c]! / 255 : srgbToLinear(fallback[c]!)
	}
	g.setAttribute("color", new THREE.BufferAttribute(colors, 3))
	g.setIndex(new THREE.BufferAttribute(mesh.index, 1))
	g.computeBoundingSphere()
	byColor.set(key, g)
	return g
}

// A model with see-through solids or faces of its own, in two: what is solid (null: nothing is) and what is not, whose
// colours carry how opaque they are. Null for a model that is solid all over (nearly every one).
const splits = new WeakMap<THREE.BufferGeometry, { solid: THREE.BufferGeometry | null; clear: THREE.BufferGeometry } | null>()
export function clearSplit(mesh: StepMesh, whole: THREE.BufferGeometry): { solid: THREE.BufferGeometry | null; clear: THREE.BufferGeometry } | null {
	const old = splits.get(whole)
	if (old !== undefined) return old
	const isClear = (i: number) => mesh.colors[i * 4 + 3]! > 0 && mesh.colors[i * 4 + 3]! < 255
	const solid: number[] = [], clear: number[] = []
	let any = false
	for (let i = 3; i < mesh.colors.length && !any; i += 4) any = mesh.colors[i]! > 0 && mesh.colors[i]! < 255
	if (any) for (let i = 0; i + 2 < mesh.index.length; i += 3) (isClear(mesh.index[i]!) ? clear : solid).push(mesh.index[i]!, mesh.index[i + 1]!, mesh.index[i + 2]!)
	if (!clear.length) {
		splits.set(whole, null)
		return null
	}
	const part = (index: number[], color: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
		const g = new THREE.BufferGeometry()
		g.setAttribute("position", whole.getAttribute("position"))
		g.setAttribute("normal", whole.getAttribute("normal"))
		g.setAttribute("color", color)
		g.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1))
		g.computeBoundingSphere()
		return g
	}
	const rgb = whole.getAttribute("color"), rgba = new Float32Array(rgb.count * 4)
	for (let i = 0; i < rgb.count; i++) rgba.set([rgb.getX(i), rgb.getY(i), rgb.getZ(i), isClear(i) ? mesh.colors[i * 4 + 3]! / 255 : 1], i * 4)
	const out = { solid: solid.length ? part(solid, rgb) : null, clear: part(clear, new THREE.BufferAttribute(rgba, 4)) }
	splits.set(whole, out)
	return out
}

const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))

// A body without a model: its outline extruded from the standoff to its height.
export function extrudedBody(b: Board3dBody, f: BoardFrame): THREE.BufferGeometry | null {
	const ring = b.contour[0]
	if (!ring || ring.length < 6) return null
	const shape = new THREE.Shape()
	for (let k = 0; k + 1 < ring.length; k += 2) {
		const x = (ring[k]! - f.cx) * MM, y = (ring[k + 1]! - f.cy) * MM
		if (k === 0) shape.moveTo(x, y)
		else shape.lineTo(x, y)
	}
	const depth = Math.max((b.height - b.standoff) * MM, 0.01)
	const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false })
	if (b.side === "top") g.translate(0, 0, b.standoff * MM)
	else g.translate(0, 0, -f.thickness - b.standoff * MM - depth)
	return g
}

export interface ComponentMaterials {
	dimmer: Dimmer
	solid: THREE.MeshPhongMaterial // vertex-coloured, dims with a selection elsewhere
	lit: THREE.MeshPhongMaterial // the same, never dimmed: the selected part
	flat: Map<string, THREE.MeshPhongMaterial> // extruded bodies, by colour + opacity + lit
	translucent: Map<string, THREE.MeshPhongMaterial> // STEP bodies with an opacity below 1
	faded: Map<string, THREE.MeshPhongMaterial> // desaturated bodies (embed: a part not placed yet), by colour + opacity
	fade: { value: number } // how desaturated they are (0..1)
	// Depth only, no colour: drawn first under a see-through faded body so only its outer surface shows (no inside
	// faces, back faces or overlapping shells blended in)
	prepass: THREE.MeshBasicMaterial
	// A part whose model couldn't be read: its space drawn as a dashed outline in "missing" magenta (it
	// has to stand out on gold pads and any mask colour; lit: selected, white), the
	// inside invisible but still picked.
	missing: { fill: THREE.MeshBasicMaterial; edge: THREE.LineDashedMaterial; edgeLit: THREE.LineDashedMaterial }
}

// The material for a STEP body: vertex-coloured, translucent at the body's 3D opacity (an LED lens
// at 0.5 shows its green die), dimmed by a selection elsewhere unless lit (selected).
// clear: what is see-through in the file itself, each corner as opaque as its colour says (clearSplit).
export function stepMaterial(mats: ComponentMaterials, opacity: number, lit: boolean, clear = false): THREE.MeshPhongMaterial {
	if (opacity >= 1 && !clear) return lit ? mats.lit : mats.solid
	const key = `${opacity}|${lit}`
	let m = mats.translucent.get(key)
	if (!m) {
		m = new THREE.MeshPhongMaterial({ vertexColors: true, specular: 0x000000, side: THREE.DoubleSide, transparent: true, opacity, depthWrite: false })
		if (!lit) dimmable(m, mats.dimmer)
		mats.translucent.set(key, m)
	}
	return m
}

export function componentMaterials(dimmer: Dimmer): ComponentMaterials {
	const make = () => new THREE.MeshPhongMaterial({ vertexColors: true, specular: 0x000000, side: THREE.DoubleSide })
	const edge = (color: number) => new THREE.LineDashedMaterial({ color, dashSize: 0.5, gapSize: 0.3 })
	const missing = { fill: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }), edge: edge(0xff3fd2), edgeLit: edge(0xffffff) }
	return { dimmer, solid: dimmable(make(), dimmer), lit: make(), flat: new Map(), translucent: new Map(), faded: new Map(), fade: { value: 0.85 }, prepass: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, transparent: true, side: THREE.DoubleSide }), missing }
}

// A body drawn desaturated: a STEP model's own colours (color null) or an extruded body's colour, washed out
export function fadedMaterial(mats: ComponentMaterials, color: Rgb | null, opacity: number): THREE.MeshPhongMaterial {
	const key = `${color ? color.join(",") : "step"}|${opacity}`
	let m = mats.faded.get(key)
	if (!m) {
		m = color
			? new THREE.MeshPhongMaterial({ color: srgb(color), specular: 0x000000, transparent: opacity < 1, opacity })
			: new THREE.MeshPhongMaterial({ vertexColors: true, specular: 0x000000, side: THREE.DoubleSide, transparent: opacity < 1, opacity })
		// See-through: drawn over its own depth pre-pass (prepass), so only the nearest surface passes the depth test
		if (opacity < 1) m.depthWrite = false
		desaturated(m, mats.fade)
		mats.faded.set(key, m)
	}
	return m
}

export function flatMaterial(mats: ComponentMaterials, color: Rgb, opacity: number, lit: boolean): THREE.MeshPhongMaterial {
	const key = `${color.join(",")}|${opacity}|${lit}`
	let m = mats.flat.get(key)
	if (!m) {
		m = new THREE.MeshPhongMaterial({ color: srgb(color), specular: 0x000000, transparent: opacity < 1, opacity })
		if (!lit) dimmable(m, mats.dimmer)
		mats.flat.set(key, m)
	}
	return m
}

export interface PlacedBody {
	body: Board3dBody
	mesh: THREE.Mesh
}

// The mesh for a body (STEP when its model is ready, else the extruded outline); a second one, userData.clear, for what is
// see-through in the model itself. None while there is nothing to draw.
export function bodyMeshes(b: Board3dBody, f: BoardFrame, mats: ComponentMaterials, step: StepMesh | null): THREE.Mesh[] {
	if (b.model && step) {
		const placed = (g: THREE.BufferGeometry, clear: boolean) => {
			const mesh = new THREE.Mesh(g, stepMaterial(mats, b.opacity, false, clear))
			mesh.userData.clear = clear
			mesh.matrixAutoUpdate = false
			mesh.matrix.copy(bodyMatrix(b, f))
			return mesh
		}
		const whole = stepGeometry(step, b.color), split = clearSplit(step, whole)
		if (!split) return [placed(whole, false)]
		return [...(split.solid ? [placed(split.solid, false)] : []), placed(split.clear, true)]
	}
	if (b.model) return [] // waiting for the model (or it couldn't be read: see missingBody)
	const g = extrudedBody(b, f)
	return g ? [new THREE.Mesh(g, flatMaterial(mats, b.color, b.opacity, false))] : []
}

// A model that couldn't be read (not STEP, or a STEP the converter fails on): nothing is drawn in its
// place but the space the board gives the part (its outline and height), as a dashed outline.
export function missingBody(b: Board3dBody, f: BoardFrame, mats: ComponentMaterials): THREE.Mesh | null {
	const g = extrudedBody(b, f)
	if (!g) return null
	const mesh = new THREE.Mesh(g, mats.missing.fill)
	const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 20), mats.missing.edge)
	edges.computeLineDistances()
	edges.raycast = () => {}
	mesh.add(edges)
	return mesh
}

export type { Board3d }
