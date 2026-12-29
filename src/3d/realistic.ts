// The Realistic look (View3dOptions.look), loaded only when it is asked for. The engine's scene stays as it
// is: for each frame every plain material is swapped for a physical counterpart and the even lights for a
// small studio, then swapped back, so picking, dimming, layer modes and the normal look know nothing of it.
//
// A frame: the scene into a picture of its own (in the canvas's own colours, so blending and dimming come
// out as in the normal look), darkened where little open space is left (ambient occlusion, from the depth),
// then onto the canvas. The lamps are fixed to the board: their shadows are drawn again only when a part,
// the side looked at or what is shown changes, never for a turn. Once the view rests, STILL_FRAMES more
// pictures are averaged, each with the camera and the occlusion moved a little: smooth edges, no grain. The
// lamps and their shadows are the same in every picture, moving or still, or the light would change each time
// the view comes to rest and jump back at the next move. Any change starts over.
import * as THREE from "three"
import type { Rgb } from "./board3d"
import { srgb } from "./materials"
import { finishes, partKind } from "./metal"
import { OpenAir, SOFT_MOST } from "./open-air"
import { BACKDROP, DARKEN, FLOOR, FULLSCREEN, OCCLUSION, SHOW, STUDIO, surfaceShader, type Surface, type SurfaceUniforms } from "./realistic-shaders"

export const STILL_FRAMES = 48
const JITTER_PX = 0.6 // how far apart the still pictures are taken
const SAMPLES = 4 // per pixel, of the drawn scene
const SHADOW_PX = 2048
const LAMP_HEIGHT = 67 // degrees above the board
const LAMP = 0.24 * Math.PI // each of the four, on the facing side
// A lamp's half width as seen from the board (tan). Wide: the four shadows of a pin melt into one soft halo round
// its foot; from narrow lamps those of a row of pins cross, a pattern of dark spots between them.
const LAMP_SPREAD = 0.3
const FILL = 0.2 // of the studio's own light on dull surfaces
const EDGE_LAMP = 0.5 * Math.PI // from the viewer, only as the board is seen from its edge: the others hardly reach its sides
const OCCLUSION_REACH = 2.6 // mm
const MASK_SHARE = 0.9 // of the mask's opacity: the copper under it shows a little more
const HOLE_FILM = 0.3 // of the mask's opacity, where it only spans a tented via's hole: the plating shows through
const FILM_LIFT = 0.003 // mm above the mask, under the silkscreen
const UNDER_MASK = 0.22 // the bare laminate, darker than the copper through the mask
const FLOOR_SHADOW = 0.62
const FLOOR_GAP = 0.06 // from the lowest part to the floor, of the board's diagonal
const BACK_TOP: Rgb = [0.8, 0.8, 0.9], BACK_BOTTOM: Rgb = [0.4, 0.4, 0.5]
const BACK_FALL = 0.5 // a host's own background, this much as bright at the bottom

const PHYSICAL: Record<Surface, { roughness: number; metalness: number }> = {
	copper: { roughness: 0.36, metalness: 0.55 },
	plating: { roughness: 0.5, metalness: 0 },
	mask: { roughness: 0.33, metalness: 0 },
	silk: { roughness: 0.7, metalness: 0 },
	laminate: { roughness: 0.75, metalness: 0 },
	part: { roughness: 0.48, metalness: 0 },
	solder: { roughness: 0.28, metalness: 0.8 },
	plain: { roughness: 0.6, metalness: 0 },
}

type Plain = THREE.MeshPhongMaterial | THREE.MeshBasicMaterial
type Drawn = THREE.Mesh<THREE.BufferGeometry, THREE.Material>

function surfaceOf(mesh: THREE.Object3D): Surface {
	const { role, kind, solder, component, layer } = mesh.userData as { role?: string; kind?: string; solder?: boolean; component?: number | null; layer?: string }
	if (role === "barrel" && kind === "via") return "plating"
	if (role === "copper" || role === "barrel") return "copper"
	if (role === "mask" || role === "silk") return role
	if (role === "paint") return layer === "TOPSOLDER" || layer === "BOTTOMSOLDER" ? "mask" : "copper"
	if (role === "dielectric") return "laminate"
	return solder ? "solder" : component !== undefined ? "part" : "plain"
}

// What a picture depends on, compared with the last one's.
class Fingerprint {
	private last: unknown[] = []
	private now: unknown[] = []
	add(...n: unknown[]) {
		for (const x of n) this.now.push(x)
	}
	changed(): boolean {
		const { last, now } = this
		const same = last.length === now.length && now.every((x, i) => x === last[i])
		this.last = now
		this.now = last
		this.now.length = 0
		return !same
	}
}

// Points spread evenly over 0..1 (Halton)
function spread(i: number, base: number) {
	let f = 1, r = 0
	for (let k = i; k > 0; k = Math.floor(k / base)) r += (f /= base) * (k % base)
	return r
}

// A tented via's hole at one side of the board, in the mask mesh's own place (mm)
export interface TentedHole {
	mask: THREE.Mesh
	x: number
	y: number
	r: number
}

export class RealisticLook {
	private readonly rig = new THREE.Group() // the studio in the scene, visible only while a frame is drawn
	private readonly lamps: THREE.DirectionalLight[] = []
	private readonly edgeLamp = new THREE.DirectionalLight(0xffffff, 0) // (casts no shadow)
	private readonly floor: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
	private readonly backdrop: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
	private readonly studio: THREE.WebGLRenderTarget
	private readonly counterparts = new Map<THREE.Material, THREE.MeshStandardMaterial>()
	private readonly faces: [number, number] = [0, 0] // the board's top and bottom, mm
	private readonly films = new Map<THREE.Object3D, Drawn>() // over the tented holes, by mask mesh
	private readonly filmMaterials = new Map<THREE.Material, THREE.MeshStandardMaterial>() // by the mask's
	private readonly platings = new Map<THREE.Material, THREE.MeshStandardMaterial>()
	private readonly uniforms: SurfaceUniforms = { uFill: { value: FILL }, uFace: { value: 0 } }
	private readonly air: OpenAir
	private readonly pictured = new Fingerprint()
	private readonly shadowed = new Fingerprint()
	private readonly box = new THREE.Box3() // of what casts shadows
	private readonly scene: THREE.WebGLRenderTarget // the drawn scene
	private readonly depth: THREE.WebGLRenderTarget // its depth, drawn on its own (see drawDepth)
	private readonly depthOnly = [THREE.FrontSide, THREE.BackSide, THREE.DoubleSide].map(side => new THREE.MeshBasicMaterial({ side, colorWrite: false }))
	private readonly absent = new THREE.MeshBasicMaterial({ visible: false })
	private readonly drawn: Drawn[] = [] // every mesh in this frame
	private readonly occlusion: THREE.WebGLRenderTarget
	private readonly moving: THREE.WebGLRenderTarget
	private readonly still: THREE.WebGLRenderTarget
	private readonly quad: { scene: THREE.Scene; camera: THREE.Camera; mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> }
	private readonly passes: Record<"occlusion" | "darken" | "show", THREE.ShaderMaterial>
	private frames = 0 // still pictures averaged so far

	constructor(private readonly renderer: THREE.WebGLRenderer, private readonly world: THREE.Scene, private readonly dimmed: { value: number }[], tented: TentedHole[], private readonly designator: (component: number) => string) {
		const plane = new THREE.PlaneGeometry(2, 2)
		const pass = (fragmentShader: string, uniforms: Record<string, unknown>, more: THREE.ShaderMaterialParameters = {}) =>
			new THREE.ShaderMaterial({ vertexShader: FULLSCREEN, fragmentShader, uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])), depthTest: false, depthWrite: false, ...more })

		const room = new THREE.Scene()
		room.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), new THREE.ShaderMaterial({ ...STUDIO, side: THREE.BackSide })))
		const pmrem = new THREE.PMREMGenerator(renderer)
		this.studio = pmrem.fromScene(room, 0.02)
		pmrem.dispose()
		for (const m of room.children as THREE.Mesh[]) m.geometry.dispose(), (m.material as THREE.Material).dispose()

		this.air = new OpenAir(renderer)
		for (let i = 0; i < 4; i++) {
			const lamp = new THREE.DirectionalLight(0xffffff, 1)
			lamp.castShadow = true
			lamp.shadow.mapSize.set(SHADOW_PX, SHADOW_PX)
			lamp.shadow.normalBias = 0.12
			lamp.shadow.autoUpdate = false
			this.lamps.push(lamp)
			this.rig.add(lamp, lamp.target)
		}
		this.floor = new THREE.Mesh(
			new THREE.PlaneGeometry(1, 1),
			new THREE.ShaderMaterial({ ...FLOOR, lights: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights), uStrength: { value: FLOOR_SHADOW } } }),
		)
		this.floor.receiveShadow = true
		this.floor.renderOrder = -10
		this.backdrop = new THREE.Mesh(plane, new THREE.ShaderMaterial({ ...BACKDROP, depthTest: false, depthWrite: false, uniforms: { uTop: { value: new THREE.Vector3() }, uBottom: { value: new THREE.Vector3() } } }))
		this.backdrop.frustumCulled = false
		this.backdrop.renderOrder = -1000
		this.rig.add(this.edgeLamp, this.edgeLamp.target, this.floor, this.backdrop)
		this.addFilms(tented)
		this.rig.visible = false
		world.add(this.rig)
		this.setBackground(null)

		const target = (more: THREE.RenderTargetOptions = {}) => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, ...more })
		this.scene = target({ samples: SAMPLES, depthBuffer: true, stencilBuffer: true, resolveDepthBuffer: false, resolveStencilBuffer: false, colorSpace: THREE.SRGBColorSpace })
		this.depth = target({ type: THREE.UnsignedByteType, depthBuffer: true })
		this.depth.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType)
		// Materials write the canvas's own colours into it (three.js otherwise leaves a target's linear).
		;(this.scene as THREE.WebGLRenderTarget & { isXRRenderTarget: boolean }).isXRRenderTarget = true
		this.occlusion = target({ type: THREE.UnsignedByteType })
		this.moving = target()
		this.still = target({ type: renderer.extensions.has("EXT_float_blend") ? THREE.FloatType : THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })

		const depth = this.depth.depthTexture
		this.passes = {
			occlusion: pass(OCCLUSION, { tDepth: depth, uUnproject: new THREE.Matrix4(), uSize: new THREE.Vector2(), uReach: OCCLUSION_REACH, uPxPerMm: new THREE.Vector2(), uTurn: 0 }),
			darken: pass(DARKEN, { tColor: this.scene.texture, tDepth: depth, tOcclusion: this.occlusion.texture, uUnproject: new THREE.Matrix4(), uOcclusionSize: new THREE.Vector2(), uWeight: 1 }, { transparent: true }),
			show: pass(SHOW, { tMoving: this.moving.texture, tStill: this.still.texture, uStill: 0 }),
		}
		const mesh = new THREE.Mesh(plane, this.passes.show)
		mesh.frustumCulled = false
		const scene = new THREE.Scene()
		scene.add(mesh)
		this.quad = { scene, camera: new THREE.Camera(), mesh }
	}

	// The backdrop from a host's own background colour, or (null) its own.
	setBackground(color: Rgb | null) {
		const u = this.backdrop.material.uniforms
		u.uTop!.value.set(...(color ?? BACK_TOP))
		u.uBottom!.value.set(...(color ? (color.map(c => c * BACK_FALL) as Rgb) : BACK_BOTTOM))
	}

	// Its shaders compiled, away from the page: a first frame without this holds everything up for seconds.
	// The scene is as it was again when this returns; it can be drawn plainly until the promise is kept.
	async prepare(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): Promise<void> {
		const { renderer, quad, passes, scene, occlusion, moving, still } = this
		this.resize()
		const compiling: Promise<unknown>[] = []
		const back = this.enter(camera)
		try {
			this.pictured.changed()
			renderer.setRenderTarget(scene) // (a shader is made for the kind of picture it draws into)
			compiling.push(renderer.compileAsync(this.world, camera))
			for (const [material, into] of [[passes.occlusion, occlusion], [passes.darken, moving], [passes.darken, still], [passes.show, null]] as const) {
				quad.mesh.material = material
				renderer.setRenderTarget(into)
				compiling.push(renderer.compileAsync(quad.scene, quad.camera))
			}
		} finally {
			back()
		}
		await Promise.all(compiling)
	}

	// One frame onto the canvas; the still pictures so far are kept if nothing has changed since.
	render(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
		this.resize()
		const back = this.enter(camera)
		try {
			if (this.look(camera)) {
				this.frames = 0
				this.draw(camera, this.moving, 1, 0)
			}
		} finally {
			back()
		}
		this.show()
	}

	// Whether the picture can still be refined.
	get unfinished() {
		return this.frames < STILL_FRAMES
	}

	// One more still picture into the average, and the result onto the canvas. False: something changed since
	// the last render (that one comes first).
	refine(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera): boolean {
		const back = this.enter(camera)
		try {
			if (this.look(camera)) {
				this.pictured.add(NaN) // (seen here: still new to render)
				this.pictured.changed()
				return false
			}
			const i = ++this.frames
			const { width, height } = this.scene
			camera.setViewOffset(width, height, JITTER_PX * (spread(i, 2) - 0.5), JITTER_PX * (spread(i, 3) - 0.5), width, height)
			this.draw(camera, this.still, 1 / i, i / STILL_FRAMES)
			camera.clearViewOffset()
		} finally {
			back()
		}
		this.show()
		return true
	}

	dispose() {
		this.world.remove(this.rig)
		for (const lamp of this.lamps) lamp.dispose()
		for (const f of this.films.values()) f.geometry.dispose()
		for (const m of [...this.counterparts.values(), ...this.filmMaterials.values(), ...this.platings.values(), ...Object.values(this.passes), this.floor.material, this.backdrop.material]) m.dispose()
		this.air.dispose()
		this.counterparts.clear()
		this.floor.geometry.dispose()
		this.backdrop.geometry.dispose()
		this.depth.depthTexture?.dispose()
		for (const m of [...this.depthOnly, this.absent]) m.dispose()
		for (const t of [this.scene, this.depth, this.occlusion, this.moving, this.still, this.studio]) t.dispose()
	}

	// --- the scene dressed up -------------------------------------------------------------------------

	// The mask over a tented hole is a thin film, not the coat it is on the board: a disc of its own there, drawn
	// before the mask and hiding it, lets the hole's copper through.
	private addFilms(tented: TentedHole[]) {
		const byMask = new Map<THREE.Mesh, TentedHole[]>()
		for (const h of tented) byMask.set(h.mask, [...(byMask.get(h.mask) ?? []), h])
		const ray = new THREE.Raycaster()
		for (const [mask, holes] of byMask) {
			const { geometry } = mask
			if (!geometry.boundingBox) geometry.computeBoundingBox()
			const box = geometry.boundingBox!, up = mask.userData.layer === "TOPSOLDER" ? 1 : -1
			const z = up > 0 ? box.max.z : box.min.z
			const at: number[] = [], normals: number[] = [], index: number[] = []
			for (const { x, y, r } of holes) {
				// (a pad's opening round the hole leaves no mask over it)
				ray.set(new THREE.Vector3(x, y, z + up).applyMatrix4(mask.matrixWorld), new THREE.Vector3(0, 0, -up).transformDirection(mask.matrixWorld))
				if (!ray.intersectObject(mask, false).length) continue
				const first = at.length / 3, n = 24
				for (let i = 0; i < n; i++) {
					const a = (2 * Math.PI * i) / n
					at.push(x + r * Math.cos(a), y + r * Math.sin(a), z + up * FILM_LIFT)
					normals.push(0, 0, up)
					if (i > 1) index.push(first, first + (up > 0 ? i - 1 : i), first + (up > 0 ? i : i - 1))
				}
			}
			const g = new THREE.BufferGeometry()
			g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3))
			g.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3))
			g.setIndex(index)
			const film: Drawn = new THREE.Mesh(g, this.absent)
			film.receiveShadow = true
			film.renderOrder = -1
			film.matrixAutoUpdate = false
			this.films.set(mask, film)
			this.rig.add(film)
		}
	}

	// Physical materials and the studio in, for as long as a frame is drawn; the function given back undoes it.
	private enter(camera: THREE.Camera): () => void {
		const swapped: { mesh: Drawn; material: THREE.Material }[] = []
		this.world.updateMatrixWorld()
		const lights: THREE.Object3D[] = []
		for (const o of this.world.children) if ((o as THREE.Light).isLight && o.visible) lights.push(o)
		const casters: Drawn[] = []
		this.drawn.length = 0
		for (const film of this.films.values()) film.visible = false
		this.world.traverseVisible(o => {
			const mesh = o as Drawn
			if (!mesh.isMesh || !mesh.material || o.parent === this.rig) return
			const m = mesh.material
			const e = mesh.matrixWorld.elements
			// (not m.version: three.js itself raises it every frame on see-through two-sided materials)
			const { color } = m as Partial<Plain>
			this.pictured.add(mesh, m, color?.r, color?.g, color?.b, m.opacity, m.transparent, m.side, mesh.geometry, mesh.geometry.attributes.instanceColorStart, e[12], e[13], e[0], e[1])
			this.drawn.push(mesh)
			mesh.receiveShadow = true
			mesh.castShadow = this.casts(mesh)
			if (mesh.castShadow) casters.push(mesh)
			if (mesh.userData.role === "barrel") {
				if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
				this.faces[0] = mesh.geometry.boundingBox!.max.z
				this.faces[1] = mesh.geometry.boundingBox!.min.z
			}
			const real = this.counterpart(mesh)
			if (!real) return
			swapped.push({ mesh, material: m })
			mesh.material = real
			const film = this.films.get(mesh)
			if (!film) return
			film.visible = true
			film.matrix.copy(mesh.matrixWorld)
			film.material = this.dressed(m as Plain, "mask", this.filmMaterials)
			film.material.depthWrite = true
			film.material.transparent = true
			film.material.opacity = m.opacity * HOLE_FILM
			film.material.polygonOffset = true // (from afar the depth cannot tell it from the mask)
			film.material.polygonOffsetFactor = -1
			film.material.polygonOffsetUnits = -8
		})
		for (const l of lights) l.visible = false
		const { background } = this.world
		this.world.background = null
		const { enabled } = this.renderer.shadowMap
		this.renderer.shadowMap.enabled = true
		this.renderer.shadowMap.type = THREE.PCFShadowMap
		this.rig.visible = true
		this.light(camera, casters)
		return () => {
			for (const { mesh, material } of swapped) mesh.material = material
			for (const l of lights) l.visible = true
			this.world.background = background
			this.renderer.shadowMap.enabled = enabled
			this.rig.visible = false
			this.renderer.setRenderTarget(null)
		}
	}

	// Parts, solder and the board itself; nothing see-through.
	private casts(mesh: Drawn) {
		const { role, component } = mesh.userData as { role?: string; component?: number | null }
		if (mesh.material.opacity < 0.9 || !mesh.material.colorWrite) return false
		return role === undefined ? component !== undefined : role === "dielectric"
	}

	private counterpart(mesh: Drawn): THREE.MeshStandardMaterial | null {
		const m = mesh.material as Plain
		const barrel = mesh.userData.role === "barrel"
		if (!(m as THREE.MeshPhongMaterial).isMeshPhongMaterial && !(barrel && (m as THREE.MeshBasicMaterial).isMeshBasicMaterial)) return null
		// (a via's wall and a pad's share one plain material)
		const surface = surfaceOf(mesh)
		if (surface === "part") this.markMetal(mesh)
		const real = this.dressed(m, surface, surface === "plating" ? this.platings : this.counterparts)
		if (/^SURFACE/.test(mesh.userData.layer as string)) real.color.multiplyScalar(UNDER_MASK)
		return real
	}

	// Which of a model's colours are metal (metal.ts), written on its corners; once per model.
	private markMetal(mesh: Drawn) {
		const g = mesh.geometry, color = g.attributes.color, place = g.attributes.position
		if (!color || !place || g.attributes.metal) return
		const { component } = mesh.userData as { component?: number | null }
		const { index } = g, corners = index ? index.count : place.count
		const found = new Map<number, { rgb: [number, number, number]; share: number }>()
		// (as one number, a thousandth apart)
		const at = (i: number) => (Math.round(color.getX(i) * 1000) * 2048 + Math.round(color.getY(i) * 1000)) * 2048 + Math.round(color.getZ(i) * 1000)
		const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
		let whole = 0
		for (let i = 0; i + 2 < corners; i += 3) {
			const [p, q, r] = index ? [index.getX(i), index.getX(i + 1), index.getX(i + 2)] : [i, i + 1, i + 2]
			a.fromBufferAttribute(place, p)
			b.fromBufferAttribute(place, q).sub(a)
			c.fromBufferAttribute(place, r).sub(a)
			const area = b.cross(c).length(), key = at(p)
			let one = found.get(key)
			if (!one) found.set(key, (one = { rgb: [color.getX(p), color.getY(p), color.getZ(p)], share: 0 }))
			one.share += area
			whole += area
		}
		for (const one of found.values()) one.share /= whole || 1
		if (!g.boundingBox) g.computeBoundingBox()
		const as = finishes([...found.values()], partKind(typeof component === "number" ? this.designator(component) : ""), g.boundingBox!.getSize(a).length())
		const marks = new Map([...found.keys()].map((key, i) => [key, as[i] === "metal" ? 255 : as[i] === "gloss" ? 128 : 0]))
		const metal = new Uint8Array(color.count)
		for (let i = 0; i < metal.length; i++) metal[i] = marks.get(at(i)) ?? 0
		g.setAttribute("metal", new THREE.BufferAttribute(metal, 1, true))
	}

	// A plain material's physical one, as the plain one is now.
	private dressed(m: Plain, surface: Surface, made: Map<THREE.Material, THREE.MeshStandardMaterial>): THREE.MeshStandardMaterial {
		let real = made.get(m)
		if (!real) {
			real = new THREE.MeshStandardMaterial({ ...PHYSICAL[surface], envMap: this.studio.texture, vertexColors: m.vertexColors })
			for (const k of ["depthTest", "polygonOffset", "polygonOffsetFactor", "polygonOffsetUnits", "stencilWrite", "stencilRef", "stencilFunc", "stencilZPass"] as const) (real as unknown as Record<string, unknown>)[k] = m[k]
			real.shadowSide = m.side === THREE.DoubleSide ? THREE.DoubleSide : null
			real.onBeforeCompile = (shader, renderer) => {
				m.onBeforeCompile(shader, renderer) // (what it does with a selection)
				surfaceShader(shader, surface, { ...this.uniforms, ...this.air.uniforms })
			}
			const key = `${surface}|${Object.hasOwn(m, "customProgramCacheKey") ? m.customProgramCacheKey() : ""}`
			real.customProgramCacheKey = () => key
			real.userData = { surface }
			made.set(m, real)
			const gone = () => {
				m.removeEventListener("dispose", gone)
				made.get(m)?.dispose()
				made.delete(m)
			}
			m.addEventListener("dispose", gone)
		}
		if (real.transparent !== m.transparent || real.side !== m.side) real.needsUpdate = true
		real.transparent = m.transparent
		real.side = m.side
		real.depthWrite = m.depthWrite
		real.opacity = real.userData.surface === "mask" && m.transparent ? m.opacity * MASK_SHARE : m.opacity
		real.color.copy(m.color)
		return real
	}

	// The lamps on the side looked at, and the floor behind the board. Shadows are drawn again only when what
	// casts them, or the side, changed.
	private light(camera: THREE.Camera, casters: Drawn[]) {
		// Towards the viewer. In perspective that is where the camera stands, not where it looks: a board off the
		// middle still shows its top while the camera looks a little upwards.
		const back = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion)
		if ("isPerspectiveCamera" in camera && !this.box.isEmpty()) back.copy(camera.position).sub(this.box.getCenter(new THREE.Vector3())).normalize()
		const side = back.z >= 0 ? 1 : -1
		this.uniforms.uFace.value = side > 0 ? this.faces[0] : this.faces[1]
		this.shadowed.add(side)
		for (const m of casters) this.shadowed.add(m, m.geometry, ...m.matrixWorld.elements)
		if (this.shadowed.changed()) {
			this.box.makeEmpty()
			for (const m of casters) {
				if (!m.geometry.boundingBox) m.geometry.computeBoundingBox()
				this.box.union(m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld))
			}
			if (this.box.isEmpty()) this.box.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))
			const ways = this.lamps.map((_, i) => this.aimLamp(i, side))
			this.air.update(casters, this.box, side, this.uniforms.uFace.value, ways, LAMP_SPREAD)
			const size = this.box.getSize(new THREE.Vector3()), centre = this.box.getCenter(new THREE.Vector3())
			const across = Math.hypot(size.x, size.y)
			this.floor.position.set(centre.x, centre.y, side > 0 ? this.box.min.z - FLOOR_GAP * across : this.box.max.z + FLOOR_GAP * across)
			this.floor.scale.setScalar(across * 1.5 + size.z * 2)
		}
		this.edgeLamp.position.copy(back)
		this.edgeLamp.intensity = EDGE_LAMP * (1 - THREE.MathUtils.smoothstep(Math.abs(back.z), 0.05, 0.5))
		// The four change sides while they are out.
		for (const lamp of this.lamps) lamp.intensity = LAMP * THREE.MathUtils.smoothstep(Math.abs(back.z), 0, 0.12)
		// Seen from its edge there is no floor to see: it changes sides unnoticed.
		this.floor.material.uniforms.uStrength!.value = FLOOR_SHADOW * THREE.MathUtils.smoothstep(Math.abs(back.z), 0.08, 0.4)
	}

	// A lamp at its place on this side of the board, its shadow drawn anew; the direction towards it.
	private aimLamp(k: number, side: number): THREE.Vector3 {
		const lamp = this.lamps[k]!
		const around = ((45 + 90 * k) * Math.PI) / 180, up = (LAMP_HEIGHT * Math.PI) / 180
		const dir = new THREE.Vector3(side * Math.cos(around) * Math.cos(up), Math.sin(around) * Math.cos(up), side * Math.sin(up))
		const { sphere } = this
		this.box.getBoundingSphere(sphere)
		lamp.target.position.copy(sphere.center)
		lamp.position.copy(sphere.center).addScaledVector(dir, sphere.radius * 1.5)
		// The shadow's picture just round what casts one, seen from the lamp; square, so an edge is as soft both ways.
		const seen = new THREE.Matrix4().lookAt(lamp.position, lamp.target.position, new THREE.Vector3(0, 1, 0)).setPosition(lamp.position).invert()
		const b = this.box.clone().applyMatrix4(seen)
		const c = lamp.shadow.camera
		const half = Math.max(b.max.x - b.min.x, b.max.y - b.min.y) / 2 + 2 * SOFT_MOST
		const x = (b.min.x + b.max.x) / 2, y = (b.min.y + b.max.y) / 2
		c.left = x - half
		c.right = x + half
		c.bottom = y - half
		c.top = y + half
		lamp.shadow.radius = (SOFT_MOST * SHADOW_PX) / (2 * half) // (the softest: open-air.ts says how much of it, place by place)
		c.near = Math.max(-b.max.z - 1, 0.01)
		c.far = -b.min.z + 1 + (3 * FLOOR_GAP * sphere.radius) / Math.sin(up) // (the floor is behind it all)
		lamp.shadow.bias = -0.03 / (c.far - c.near) // 0.03 mm
		c.updateProjectionMatrix()
		lamp.shadow.needsUpdate = true
		return dir
	}
	private readonly sphere = new THREE.Sphere()

	// Whether the picture would come out different from the last one.
	private look(camera: THREE.Camera): boolean {
		const f = this.pictured
		f.add(...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, this.scene.width, this.scene.height)
		for (const u of this.dimmed) f.add(u.value)
		const b = this.backdrop.material.uniforms
		f.add(...(b.uTop!.value as THREE.Vector3).toArray(), ...(b.uBottom!.value as THREE.Vector3).toArray())
		return f.changed()
	}

	// --- drawing -------------------------------------------------------------------------------------

	private resize() {
		const { width, height } = this.renderer.getDrawingBufferSize(new THREE.Vector2())
		if (this.scene.width === width && this.scene.height === height) return
		for (const t of [this.scene, this.depth, this.moving, this.still]) t.setSize(width, height)
		this.occlusion.setSize(Math.ceil(width / 2), Math.ceil(height / 2))
		this.passes.occlusion.uniforms.uSize!.value.set(width, height)
		this.passes.darken.uniforms.uOcclusionSize!.value.set(this.occlusion.width, this.occlusion.height)
	}

	// The dressed scene, darkened, into a target: mixed in with this weight.
	private draw(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera, into: THREE.WebGLRenderTarget, weight: number, turn: number) {
		const { renderer, passes } = this
		renderer.setRenderTarget(this.scene)
		renderer.render(this.world, camera)
		this.drawDepth(camera)
		const ao = passes.occlusion.uniforms, scale = (camera.projectionMatrix.elements[5]! * this.scene.height) / 2
		ao.uUnproject!.value.copy(camera.projectionMatrixInverse)
		passes.darken.uniforms.uUnproject!.value.copy(camera.projectionMatrixInverse)
		ao.uPxPerMm!.value.set("isPerspectiveCamera" in camera ? scale : 0, "isPerspectiveCamera" in camera ? 0 : scale)
		ao.uTurn!.value = turn
		this.pass(passes.occlusion, this.occlusion)
		passes.darken.uniforms.uWeight!.value = weight
		this.pass(passes.darken, into)
	}

	// The depth for the occlusion, drawn a second time without multisampling: resolving a multisampled depth
	// takes Direct3D many times longer than drawing it (25 ms of a 4K frame).
	private drawDepth(camera: THREE.Camera) {
		const { renderer, drawn, rig } = this
		const materials = drawn.map(m => m.material)
		for (const m of drawn) {
			const { depthWrite, side } = m.material
			const surface = "isLineSegments2" in m ? false : depthWrite
			m.material = surface ? this.depthOnly[side]! : this.absent
		}
		rig.visible = false
		renderer.setRenderTarget(this.depth)
		renderer.render(this.world, camera)
		rig.visible = true
		drawn.forEach((m, i) => (m.material = materials[i]!))
	}

	private show() {
		this.passes.show.uniforms.uStill!.value = Math.min(1, this.frames / 12)
		this.pass(this.passes.show, null)
	}

	private pass(material: THREE.ShaderMaterial, into: THREE.WebGLRenderTarget | null) {
		const { renderer, quad } = this
		const { autoClear } = renderer
		quad.mesh.material = material
		renderer.autoClear = false
		renderer.setRenderTarget(into)
		renderer.render(quad.scene, quad.camera)
		renderer.autoClear = autoClear
	}
}
