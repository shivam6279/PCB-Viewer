// The space over the board's face looked at, for the Realistic look: from the heights of what stands there, a
// coarse grid of cells in 3D, each knowing how much of the open sky it sees and how far off what stands
// between it and each lamp is. It belongs to the board, not to the view: worked out when what stands on the
// board, or the side changes, never for a turn.
import * as THREE from "three"
import { AIR_LEVELS as LEVELS, FULLSCREEN } from "./realistic-shaders"

const HEIGHTS_PX = 1024
const CELL = 0.4 // mm, across the board
const CELLS_MOST = 288
const MARGIN = 1 // mm round the board
export const SOFT_MOST = 2.2 // mm, half the width of the softest shadow edge

const FIELD = /* glsl */ `
precision highp float;
uniform sampler2D tHeights; // over the board's face, mm; its smaller sizes hold the averages
uniform vec2 uSize; // of the field, mm
uniform float uTall; // from the lowest to the highest, mm
uniform float uFace; // the board's face, mm over the lowest
uniform float uLevel; // 0..1
varying vec2 vUv;
// The height over this place, averaged over so wide a square (mm).
float heightAt(vec2 at, float wide) {
	return uFace + textureLod(tHeights, at / uSize, log2(max(wide * ${HEIGHTS_PX}.0 / max(uSize.x, uSize.y), 1.0))).r;
}
// This cell's place; inside something solid, the place just over it, which then hardly counts: read between cells,
// the light on top of a pin or a wall would spread onto the floor beside it.
vec3 cell(out float counts) {
	vec2 at = vUv * uSize;
	float level = uFace + (uTall - uFace) * uLevel * uLevel, top = heightAt(at, 0.0);
	counts = top > level + 0.1 ? 0.01 : 1.0;
	return vec3(at, max(level, top) + 0.03);
}`

// The share of the sky a level face sees there: how high what stands round it reaches, each way. Heights averaged
// over what each look stands for: a thin pin hides as little of the sky as it is thin, wherever the looks fall.
const SKY = /* glsl */ `${FIELD}
void main() {
	float counts;
	vec3 p = cell(counts);
	float open = 0.0;
	for (int i = 0; i < 12; i++) {
		float a = 6.2831853 * (float(i) + 0.5) / 12.0, steep = 0.0, far = 0.3;
		vec2 way = vec2(cos(a), sin(a));
		for (int k = 0; k < 9; k++) {
			steep = max(steep, (heightAt(p.xy + way * far, 0.5 * far) - p.z) / far);
			far *= 1.55;
		}
		open += 1.0 / (1.0 + steep * steep);
	}
	gl_FragColor = vec4(counts * open / 12.0, counts, 0.0, 1.0);
}`

// The heights from the depth of what stands there seen straight on; nothing, or under the face: 0.
const RAISE = /* glsl */ `
precision highp float;
uniform sampler2D tDepth;
uniform float uTall;
uniform float uFace;
varying vec2 vUv;
void main() { gl_FragColor = vec4(max((1.0 - texture2D(tDepth, vUv).r) * uTall - uFace, 0.0), 0.0, 0.0, 1.0); }`

// How soft the shadow of each lamp is there: the farther what casts it, the softer.
const SOFTNESS = /* glsl */ `${FIELD}
uniform vec3 uLamp[4]; // towards each lamp, up being away from the board
uniform float uSpread; // a lamp's half width, as seen from the board (tan)
float softness(vec3 p, vec3 lamp) {
	vec3 u = normalize(vec3(-lamp.y, lamp.x, 0.0)), v = cross(lamp, u);
	float sum = 0.0, hits = 0.0, end = max(uTall - p.z, 0.0) / max(lamp.z, 0.05) + 0.5;
	for (int c = 0; c < 16; c++) {
		float a = 2.399963 * float(c), r = 1.3 * sqrt((float(c) + 0.5) / 16.0);
		vec3 way = lamp + r * uSpread * (u * cos(a) + v * sin(a));
		for (int k = 0; k < 14; k++) {
			float t = end * pow((float(k) + 0.7) / 14.0, 1.5);
			vec3 q = p + way * t;
			if (heightAt(q.xy, 0.0) > q.z) { sum += t; hits += 1.0; }
		}
	}
	return hits > 0.0 ? uSpread * sum / hits / ${SOFT_MOST.toFixed(2)} : 0.0;
}
void main() {
	float counts;
	vec3 p = cell(counts);
	gl_FragColor = counts * clamp(vec4(softness(p, uLamp[0]), softness(p, uLamp[1]), softness(p, uLamp[2]), softness(p, uLamp[3])), 0.0, 1.0);
}`

export interface AirUniforms {
	tSky: { value: THREE.Texture | null } // the open sky, and how much the cell counts (what is read is divided by it)
	tSoft: { value: THREE.Texture | null } // each lamp's softness, times the same
	uAirFrom: { value: THREE.Vector3 } // the field's corner and lowest height, world mm
	uAirSize: { value: THREE.Vector4 } // its size, the height of its top over the lowest, the face's
	uAirUp: { value: number } // 1: heights go up z, -1: down
}

export class OpenAir {
	readonly uniforms: AirUniforms = { tSky: { value: null }, tSoft: { value: null }, uAirFrom: { value: new THREE.Vector3() }, uAirSize: { value: new THREE.Vector4(1, 1, 1, 0) }, uAirUp: { value: 1 } }
	private readonly seen: THREE.WebGLRenderTarget
	private readonly heights: THREE.WebGLRenderTarget
	private sky: THREE.WebGL3DRenderTarget | null = null
	private soft: THREE.WebGL3DRenderTarget | null = null
	private readonly only = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, colorWrite: false })
	private readonly passes: { raise: THREE.ShaderMaterial; sky: THREE.ShaderMaterial; soft: THREE.ShaderMaterial }
	private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
	private readonly quadScene = new THREE.Scene()
	private readonly quadCamera = new THREE.Camera()

	constructor(private readonly renderer: THREE.WebGLRenderer) {
		this.seen = new THREE.WebGLRenderTarget(HEIGHTS_PX, HEIGHTS_PX, { depthTexture: new THREE.DepthTexture(HEIGHTS_PX, HEIGHTS_PX, THREE.UnsignedIntType) })
		this.heights = new THREE.WebGLRenderTarget(HEIGHTS_PX, HEIGHTS_PX, { format: THREE.RedFormat, type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter })
		const field = { tHeights: { value: this.heights.texture }, uSize: { value: new THREE.Vector2() }, uTall: { value: 1 }, uFace: { value: 0 }, uLevel: { value: 0 } }
		const pass = (fragmentShader: string, uniforms = {}) => new THREE.ShaderMaterial({ vertexShader: FULLSCREEN, fragmentShader, uniforms: { ...field, ...uniforms }, depthTest: false, depthWrite: false })
		this.passes = { raise: pass(RAISE, { tDepth: { value: this.seen.depthTexture } }), sky: pass(SKY), soft: pass(SOFTNESS, { uLamp: { value: [0, 1, 2, 3].map(() => new THREE.Vector3()) }, uSpread: { value: 0.1 } }) }
		this.quad.frustumCulled = false
		this.quadScene.add(this.quad)
	}

	// casters: what stands there, within box (world mm); side 1: seen from above, -1: from below; face: the
	// board's face on that side; lamps: the directions towards them.
	update(casters: readonly THREE.Mesh[], box: THREE.Box3, side: number, face: number, lamps: readonly THREE.Vector3[], spread: number) {
		const { renderer } = this
		const width = box.max.x - box.min.x + 2 * MARGIN, height = box.max.y - box.min.y + 2 * MARGIN, tall = Math.max(box.max.z - box.min.z, 0.1)
		const middle = box.getCenter(new THREE.Vector3())
		const before = renderer.getRenderTarget(), { autoClear } = renderer
		// The heights: what stands there seen straight on, x to the right and y up from either side.
		const camera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0, tall)
		camera.position.set(middle.x, middle.y, side > 0 ? box.max.z : box.min.z)
		if (side < 0) camera.rotation.y = Math.PI // (x is mirrored from below: turned back when read)
		const scene = new THREE.Scene()
		for (const m of casters) {
			const copy = new THREE.Mesh(m.geometry, this.only)
			copy.matrixAutoUpdate = false
			copy.matrix.copy(m.matrixWorld)
			scene.add(copy)
		}
		renderer.autoClear = true
		renderer.setRenderTarget(this.seen)
		renderer.render(scene, camera)

		const nx = Math.min(CELLS_MOST, Math.ceil(width / CELL)), ny = Math.min(CELLS_MOST, Math.ceil(height / CELL))
		if (!this.sky || !this.soft || this.sky.width !== nx || this.sky.height !== ny) {
			this.sky?.dispose()
			this.soft?.dispose()
			const grid = () => new THREE.WebGL3DRenderTarget(nx, ny, LEVELS, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping })
			this.sky = grid()
			this.soft = grid()
		}
		const over = Math.max(0, Math.min(side > 0 ? face - box.min.z : box.max.z - face, tall))
		const u = this.passes.soft.uniforms
		u.uSize!.value.set(width, height)
		u.uTall!.value = tall
		u.uFace!.value = over
		u.uSpread!.value = spread
		lamps.forEach((l, i) => (u.uLamp!.value as THREE.Vector3[])[i]!.set(l.x * side, l.y, l.z * side)) // (in the field's own axes)
		renderer.autoClear = false
		this.quad.material = this.passes.raise
		renderer.setRenderTarget(this.heights)
		renderer.render(this.quadScene, this.quadCamera)
		for (const [grid, material] of [[this.sky, this.passes.sky], [this.soft, this.passes.soft]] as const) {
			this.quad.material = material
			for (let k = 0; k < LEVELS; k++) {
				u.uLevel!.value = k / (LEVELS - 1)
				renderer.setRenderTarget(grid, k)
				renderer.render(this.quadScene, this.quadCamera)
			}
		}
		renderer.setRenderTarget(before)
		renderer.autoClear = autoClear
		const out = this.uniforms
		out.tSky.value = this.sky.texture
		out.tSoft.value = this.soft.texture
		out.uAirFrom.value.set(side > 0 ? middle.x - width / 2 : middle.x + width / 2, middle.y - height / 2, side > 0 ? box.min.z : box.max.z)
		out.uAirSize.value.set(width, height, tall, over)
		out.uAirUp.value = side
	}

	dispose() {
		this.seen.depthTexture?.dispose()
		for (const t of [this.seen, this.heights, this.sky, this.soft]) t?.dispose()
		for (const m of [this.only, ...Object.values(this.passes)]) m.dispose()
		this.quad.geometry.dispose()
	}
}
