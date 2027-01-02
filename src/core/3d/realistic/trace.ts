// A path tracer over the engine's scene, in fragment shaders (main.glsl and the passes below): the board's and the
// parts' triangles in textures with a tree over them (tree.worker.ts), lit by a set of studio lamps, cleaned by a
// denoiser. e, all through, is the BoardEngine, its private parts too.
import * as THREE from "three"
import main from "./main.glsl?raw"
import detail from "./detail.glsl?raw"
import hit from "./hit.glsl?raw"
import { MM } from "../frame"
import { finishes, partKind } from "../metal"
import type { SetupName } from "../look-state"

// The board's meshes as they are shown, the parts and their solder also while Z hides them (that needs no new picture: Tracer.bare)
export const partsHidden = (e: any): boolean => e.hiddenKinds.has("body") && !e.exportView && !e.bare && e.layerView.mode !== "only"
export function eachShown(e: any, f: (o: any) => void) {
	const was = [e.parts.visible, e.solder.visible]
	if (partsHidden(e)) {
		e.parts.visible = true
		e.solder.visible = !e.hiddenKinds.has("solder")
	}
	try {
		e.world.traverseVisible(f)
	} finally {
		;[e.parts.visible, e.solder.visible] = was
	}
}
const M = { plastic: 0, chip: 1, metal: 2, solder: 3, copper: 4, mask: 5, silk: 6, laminate: 7, barrel: 8, fill: 10, clear: 11 } // (fill: a via's hole closed, at the copper's face; 9 is the floor)
type V3 = [number, number, number]
const SOLDER_ROUGH = 0.3 // satin, as lead-free solder sets (its grain and waves: main.glsl)
const ENOUGH = 0.0105,
	FLAT = 0.5 // how far off a pixel may still be before the denoiser, of the screen's 0..1; how much of that is left where all is alike
// The light: up to four soft panels round the board, what comes from everywhere else (from low to high), and the backdrop (bottom, top)
// at: the middle of a panel (towards it), half its width and height, how soft its border is, its light
interface Panel {
	at: V3
	half: [number, number]
	soft: number
	light: V3
}
interface Setup {
	panels: Panel[]
	low: V3
	high: V3
	back: [V3, V3]
}
const SETUPS: Record<SetupName, Setup> = {
	studio: {
		low: [0.09, 0.093, 0.1],
		high: [0.56, 0.565, 0.58],
		back: [
			[0.23, 0.235, 0.245],
			[0.62, 0.63, 0.65],
		],
		panels: [
			{ at: [-0.55, 0.75, 0.72], half: [0.5, 0.34], soft: 0.2, light: [3.3, 3.24, 3.14] },
			{ at: [0.95, 0.25, 0.45], half: [0.5, 0.12], soft: 0.06, light: [3.6, 3.7, 4.0] },
			{ at: [0.05, -0.12, 1.0], half: [0.3, 0.16], soft: 0.25, light: [0.75, 0.75, 0.75] },
			{ at: [-0.95, -0.55, 0.4], half: [0.5, 0.14], soft: 0.05, light: [2.2, 2.2, 2.2] },
		],
	},
	// one large light overhead, much of it coming back from all round
	soft: {
		low: [0.2, 0.2, 0.204],
		high: [0.6, 0.6, 0.61],
		back: [
			[0.5, 0.505, 0.515],
			[0.8, 0.805, 0.815],
		],
		panels: [{ at: [-0.3, -0.35, 1.0], half: [0.8, 0.6], soft: 0.5, light: [1.5, 1.49, 1.465] }],
	},
	// one light lying low, so that everything standing off the board shows by its shadow; a little back from the other side
	side: {
		low: [0.05, 0.052, 0.056],
		high: [0.24, 0.244, 0.254],
		back: [
			[0.13, 0.134, 0.142],
			[0.4, 0.407, 0.424],
		],
		panels: [
			{ at: [-1.0, 0.28, 0.4], half: [0.2, 0.15], soft: 0.05, light: [66, 64.8, 62.4] },
			{ at: [0.95, -0.35, 0.5], half: [0.4, 0.12], soft: 0.2, light: [1.0, 1.02, 1.08] },
		],
	},
	// strips round the board, drawn along its edges against a dark ground
	dark: {
		low: [0.012, 0.0125, 0.014],
		high: [0.06, 0.061, 0.065],
		back: [
			[0.012, 0.0125, 0.014],
			[0.05, 0.052, 0.057],
		],
		panels: [
			{ at: [-0.95, 0.35, 0.5], half: [0.8, 0.09], soft: 0.05, light: [7.5, 7.5, 7.6] },
			{ at: [0.95, 0.3, 0.55], half: [0.8, 0.09], soft: 0.05, light: [6.2, 6.3, 6.6] },
			{ at: [0.0, 1.0, 0.75], half: [0.7, 0.07], soft: 0.05, light: [5.0, 5.0, 5.0] },
			{ at: [0.1, -0.2, 1.0], half: [0.28, 0.16], soft: 0.3, light: [0.7, 0.7, 0.72] },
		],
	},
}
const smooth = (a: number, b: number, x: number) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
	return t * t * (3 - 2 * t)
}
const framed = (p: Panel, turn = 0) => {
	const w = new THREE.Vector3(...p.at).normalize().applyAxisAngle(new THREE.Vector3(0, 0, 1), turn),
		u = new THREE.Vector3(0, 0, 1).cross(w).normalize()
	return { w, u, v: w.clone().cross(u), weight: 4 * (p.half[0] + p.soft) * (p.half[1] + p.soft) * p.light[1] * Math.max(w.z, 0.2) }
}
// The light an open floor gets, over pi: a floor of colour c looks c times this (turning the lights changes nothing of it)
const opens = new Map<SetupName, number>()
function openTo(name: SetupName): number {
	const had = opens.get(name)
	if (had !== undefined) return had
	const { panels, low, high } = SETUPS[name],
		own = panels.map(p => ({ ...p, ...framed(p) })),
		n = 200000,
		d = new THREE.Vector3()
	let s = 0
	for (let i = 0; i < n; i++) {
		const a = i * 2.399963,
			r = Math.sqrt((i + 0.5) / n)
		d.set(r * Math.cos(a), r * Math.sin(a), Math.sqrt(1 - r * r))
		s += low[1] + (high[1] - low[1]) * smooth(0, 0.8, d.z)
		for (const p of own) {
			const f = d.dot(p.w)
			if (f <= 0) continue
			const x = Math.abs(d.dot(p.u) / f) - p.half[0],
				y = Math.abs(d.dot(p.v) / f) - p.half[1]
			s += p.light[1] * (1 - smooth(-p.soft, p.soft, Math.hypot(Math.max(x, 0), Math.max(y, 0)) + Math.min(Math.max(x, y), 0)))
		}
	}
	opens.set(name, s / n)
	return s / n
}
// The colour of light of so many kelvin beside that of 5500 (which changes nothing), as a camera shows it that has got half used to it
function tint(kelvin: number): V3 {
	const at = (k: number): V3 => {
		const t = k / 100,
			line = (x: number) => {
				const c = Math.min(Math.max(x / 255, 0.001), 1)
				return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
			}
		return [
			line(t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332),
			line(t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755),
			line(t >= 66 ? 255 : 138.52 * Math.log(t - 10) - 305.04),
		]
	}
	const a = at(kelvin),
		b = at(5500),
		c = a.map((x, i) => (x / b[i]!) ** 0.36) as V3,
		l = 0.3 * c[0] + 0.6 * c[1] + 0.1 * c[2]
	return c.map(x => x / l) as V3
}
export interface Light {
	setup: SetupName
	turn: number
	warmth: number
} // turn: degrees round the board, warmth: kelvin
// The panels as they stand, to be shown: the way to each, along it, up it; how strong; the light's colour (0..1, a little stronger than it is)
export function lampsOf({ setup, turn, warmth }: Light) {
	const c = tint(warmth).map(x => x ** 1.2),
		top = Math.max(...c)
	return SETUPS[setup].panels.map(p => {
		const { w, u, v } = framed(p, (turn * Math.PI) / 180)
		return { w, u, v, half: p.half, power: p.light[1], rgb: c.map(x => x / top) }
	})
}
const lights = () => ({
	uLampW: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 1, 0)),
	uLampU: [0, 1, 2, 3].map(() => new THREE.Vector4(1, 0, 0, 0)),
	uLampV: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 1, 0, 1)),
	uLampC: [0, 1, 2, 3].map(() => new THREE.Vector4()),
	uLow: new THREE.Vector3(),
	uHigh: new THREE.Vector3(),
	uBackLow: new THREE.Vector3(),
	uBackHigh: new THREE.Vector3(),
	uOpen: new THREE.Vector3(1, 1, 1),
})
function setLights(to: ReturnType<typeof lights>, { setup, turn, warmth }: Light) {
	const { panels, low, high, back } = SETUPS[setup],
		c = tint(warmth),
		own = panels.map(p => framed(p, (turn * Math.PI) / 180)),
		all = own.reduce((a, p) => a + p.weight, 0),
		by = (v: V3) => [v[0] * c[0], v[1] * c[1], v[2] * c[2]] as V3
	for (let i = 0; i < 4; i++) {
		const p = panels[i],
			f = own[i]
		if (!p || !f) {
			to.uLampC[i]!.set(0, 0, 0, 0)
			continue
		}
		to.uLampW[i]!.set(f.w.x, f.w.y, f.w.z, p.half[0])
		to.uLampU[i]!.set(f.u.x, f.u.y, f.u.z, p.half[1])
		to.uLampV[i]!.set(f.v.x, f.v.y, f.v.z, p.soft)
		to.uLampC[i]!.set(...by(p.light), f.weight / all)
	}
	to.uLow.set(...by(low))
	to.uHigh.set(...by(high))
	const half = (v: V3) => v.map((x, i) => x * Math.sqrt(c[i]!)) as V3
	to.uBackLow.set(...half(back[0]))
	to.uBackHigh.set(...half(back[1]))
	/* (the backdrop takes half of it) */ const open = openTo(setup)
	to.uOpen.set(open * c[0], open * c[1], open * c[2])
}

// What the traced picture and the drawn one share of the surfaces
const SURFACE = `float hash3(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
float noise(vec3 p) { // (all eight corners at once: written one by one it took the compiler many seconds)
	vec3 c = floor(p), f = p - c, k = vec3(0.1031, 0.1030, 0.0973), a = fract(c * k), b = fract((c + 1.0) * k); f = f * f * (3.0 - 2.0 * f);
	vec4 x = vec4(a.x, b.x, a.x, b.x), y = vec4(a.yy, b.yy), xy = x * (y + 33.33), s0 = xy + y * (a.z + 33.33) + a.z * (x + 33.33), s1 = xy + y * (b.z + 33.33) + b.z * (x + 33.33);
	vec4 h = mix(fract((x + s0 + y + s0) * (a.z + s0)), fract((x + s1 + y + s1) * (b.z + s1)), f.z); vec2 e = mix(h.xz, h.yw, f.x);
	return mix(e.x, e.y, f.y) * 2.0 - 1.0; }
uniform int uFour; vec4 noise4(vec3 a, vec3 b, vec3 c, vec3 d) { vec4 r = vec4(0.0); for (int i = 0; i < uFour; i++) { float n = noise(i == 0 ? a : i == 1 ? b : i == 2 ? c : d); r += n * vec4(i == 0, i == 1, i == 2, i == 3); } return r; }
// The glass cloth under a finished board's surface, as measured on a real one: straight ridges 0.75 mm apart (34 threads an inch), and
// fainter ones across them 0.58 mm apart (44 an inch). lean: the slope of its waves for a height of 1, per mm. -> how light the glass looks there
uniform bool uAlongY; // which way the stronger ridges run
const float ACROSS = 0.22; // the fainter ones' share of the slope
float weave(vec2 p, out vec2 lean) {
	if (uAlongY) p = p.yx;
	vec2 w = mat2(0.9999, 0.012, -0.012, 0.9999) * p, v = w.yx; // (cloth never lies quite square to the board)
	vec4 n = noise4(vec3(w.x / 9.0, w.y / (1.4 * 0.747), 7.0), vec3(w * 0.06, 9.0), vec3(v.x / 9.0, v.y / (1.4 * 0.577), 27.0), vec3(v * 0.06, 29.0)); float hair = noise(vec3(w.x / 0.6, w.y / 0.025, 3.0));
	w.y += 0.747 * (0.16 * n.x + 0.4 * n.y); v.y += 0.577 * (0.16 * n.z + 0.4 * n.w); // each thread wanders a little by itself
	n = noise4(vec3(w.x * 0.12, w.y * 0.35, 4.0), vec3(w.x / 5.0, w.y / 0.747, 11.0), vec3(v.x * 0.12, v.y * 0.35, 24.0), vec3(v.x / 5.0, v.y / 0.577, 31.0));
	vec2 deep = max(vec2(0.3), 1.0 + 0.35 * n.xz + 0.3 * n.yw), turn = 6.2831853 * vec2(w.y / 0.747, v.y / 0.577), slope = -sin(turn) * deep, crown = cos(turn) * deep;
	lean = 0.5 * 6.2831853 / 0.747 * vec2(ACROSS * slope.y, slope.x); if (uAlongY) lean = lean.yx;
	return 0.14 * crown.x + 0.06 * crown.y + 0.10 * hair;
}
// The board's side: a look into clear FR4. The line of sight bends in and runs through the glass layers, each a plain weave of
// threads as in weave() and laid as it fell, until it meets a copper layer or is lost in the haze. What copper lies behind the side tints the haze.
uniform sampler2D tCuA, tCuB, tPly; uniform float uCu[8]; uniform int uCuN; uniform vec4 uPlyAt, uCuAt; // copper by layer; the glass layer at a height: its middle, thickness, two chances
float copperAt(vec2 p, int i) { vec2 at = (p - uCuAt.xy) / uCuAt.zw; vec4 c = i < 4 ? textureLod(tCuA, at, 0.0) : textureLod(tCuB, at, 0.0); return c[i & 3]; }
vec2 threads(vec3 q, vec3 g, float fine) { // how light the glass is here, how much of it there is
	vec4 ply = texelFetch(tPly, ivec2(clamp((q.z + 0.004 * noise(vec3(q.xy * 0.9, 3.0)) - uPlyAt.x) / uPlyAt.y, 0.0, 0.9999) * uPlyAt.z, 0), 0); // (pressed together, the layers wander)
	vec2 at = q.xy, face = abs(g.xy); if (!uAlongY) { at = at.yx; face = face.yx; } float seed = ply.z * 91.0;
	at = at / vec2(0.747, 0.577) * (0.96 + 0.08 * ply.wz) + ply.zw * 37.0; vec4 some = noise4(vec3(at.x * 0.45, at.y * 0.06, seed), vec3(at.x * 0.06, at.y * 0.45, seed + 9.0), vec3(q.x / 0.13, q.y / 0.13, q.z / 0.03), vec3(q.x * 2.2, q.y * 2.2, q.z / 0.014)); at += 0.3 * some.xy;
	vec2 k = floor(at + 0.5), r = at - k, odd = 1.0 - 2.0 * mod(k, 2.0); float z = (q.z - ply.x) / ply.y; // threads' middles at whole numbers
	vec4 own = 0.5 + 0.5 * noise4(vec3(k.y * 5.3, seed, 0.5), vec3(k.x * 5.3, seed, 7.5), vec3(k * 3.7, seed), vec3(k.yx * 4.1, seed + 5.0)); // no two threads, no two crossings alike
	float ragged = 0.12 * some.z, alongX = length(vec2(r.y / 0.52, (z - (0.02 + 0.02 * own.z) * odd.y * cos(3.1415927 * at.x)) / (0.2 + 0.05 * own.x))) + ragged, alongY = length(vec2(r.x / (0.5 + 0.12 * own.w), (z + 0.1 + (0.02 + 0.02 * own.z) * odd.x * cos(3.1415927 * at.y)) / (0.13 + 0.05 * own.y))) + ragged;
	float hx = 1.0 - smoothstep(0.55, 1.15, alongX), hy = 1.0 - smoothstep(0.45, 1.2, alongY); vec2 lit = mix(vec2(1.08), vec2(0.7), face * face) * (0.85 + 0.3 * own.xy); // a thread cut across takes the light in; one lying along the side gives it back
	float hair = (1.0 - smoothstep(0.02, 0.09, fine)) * 0.3; lit += hair * lit * vec2(some.w, noise(vec3(q.x * 2.2, q.y * 2.2, q.z / 0.014 + 40.0)));
	vec2 cut = face * vec2(hx, hy); float all = hx + hy; // (what is cut across lies on top of what runs by)
	return vec2(all < 1e-3 ? 0.9 : (lit.x * hx * (1.0 + 2.0 * cut.x) + lit.y * hy * (1.0 + 2.0 * cut.y)) / (hx * (1.0 + 2.0 * cut.x) + hy * (1.0 + 2.0 * cut.y)), min(all, 1.0));
}
vec3 side(vec3 p, vec3 d, vec3 g, vec3 lam, float fine) {
	vec3 in_ = refract(d, g, 1.0 / 1.5), across = vec3(-g.y, g.x, 0.0); float far = 0.9, met = 0.0, sum = 0.0, all = 0.0;
	vec4 own = noise4(p * vec3(1.5, 1.5, 5.0), p * 14.0, vec3(p.xy * 0.8, p.z * 3.0), vec3(p.xy * 5.0, 1.0)); vec2 blur_ = across.xy * (0.2 * own.x + 0.1 * own.y); // (haze has no sharp edge)
	for (int i = 0; i < uCuN; i++) { // the tint, and the first copper in sight
		float w = exp(-abs(p.z - uCu[i]) / 0.7), t = (uCu[i] - p.z) / (abs(in_.z) < 1e-4 ? 1e-4 : in_.z); vec2 a = p.xy - g.xy * 0.55 + blur_ * 0.6, b = p.xy - g.xy * 0.95 + blur_; // (copper keeps clear of the edge, and glows through what is left)
		sum += w * (0.35 * (copperAt(a + across.xy * 0.15, i) + copperAt(a - across.xy * 0.15, i)) + 0.15 * (copperAt(b + across.xy * 0.3, i) + copperAt(b - across.xy * 0.3, i))); all += w;
		if (t > 0.0 && t < far && copperAt(p.xy + in_.xy * t, i) > 0.5) { far = t; met = 1.0; }
	}
	float tint = smoothstep(0.05, 0.7, sum / max(all, 1e-3)), left = 1.0, light = 0.0, t = 0.004, step_ = 0.022, sharp = 1.0 - smoothstep(0.1, 0.35, fine);
	for (int i = 0; i < uFour * 2 + 1; i++) { if (t > far) break; vec2 h = threads(p + in_ * t, g, fine); float a = mix(0.09, 0.42, h.y) * step_ / 0.03; a = min(a, 0.8); light += left * a * mix(0.86, h.x, h.y) ; left *= 1.0 - a; t += step_; step_ *= 1.35; }
	light = mix(0.86, light + left * 0.8, sharp); float l = dot(lam, vec3(0.3, 0.6, 0.1)); vec3 haze = l * mix(vec3(0.43, 0.45, 0.31), vec3(0.62, 0.39, 0.265), tint) * pow(max(lam / max(l, 1e-3), vec3(1e-3)), vec3(0.4)) * (1.0 + 0.10 * own.z); // (as on a real board's cut: olive glass where nothing is behind, brown where copper is)
	vec3 c = haze * light; c = mix(c, vec3(0.56, 0.32, 0.20), met * left * 0.5 * exp(-far / 0.5));
	float rim = min(uPlyAt.x + uPlyAt.y - p.z, p.z - uPlyAt.x); // the cut's raw lip under the mask
	return c * (1.0 + 0.5 * (1.0 - smoothstep(0.0, 0.035, rim)) * (0.6 + 0.6 * own.w));
}
// A drilled via under the mask, as real ones look: the ink breaks over the hole and sinks into it, some more than others; the drill's burr stands
// up as a thin lip, bare of most of its ink; round it the surface dips and the ink pools darker.
// What bare copper is finished with: 0 HASL (tin, smooth, bulging a little on every pad and never quite even), 1 ENIG (gold, flat), 2 OSP (clear film: the copper itself)
uniform int uFinish; uniform sampler2D tPads, tHeight, tNearPads, tNearHeight; uniform vec4 uHeightAt, uNearAt; // the board's maps, and finer ones of the part in view (uNearAt: where; no size: none)
bool closeBy(vec2 p, out vec2 uv) { uv = (p - uNearAt.xy) / max(uNearAt.zw, 1e-6); return uNearAt.z > 0.0 && uv == clamp(uv, 0.005, 0.995); }
vec2 slope(sampler2D whole, sampler2D near, vec2 p, float e, bool top) { // how much the map changes over 2 e, along x and y
	vec2 uv; vec4 dx, dy;
	if (closeBy(p, uv)) { vec2 s = e / uNearAt.zw; dx = textureLod(near, uv + vec2(s.x, 0.0), 0.0) - textureLod(near, uv - vec2(s.x, 0.0), 0.0); dy = textureLod(near, uv + vec2(0.0, s.y), 0.0) - textureLod(near, uv - vec2(0.0, s.y), 0.0); }
	else { uv = (p - uHeightAt.xy) / uHeightAt.zw; vec2 s = e / uHeightAt.zw; dx = textureLod(whole, uv + vec2(s.x, 0.0), 0.0) - textureLod(whole, uv - vec2(s.x, 0.0), 0.0); dy = textureLod(whole, uv + vec2(0.0, s.y), 0.0) - textureLod(whole, uv - vec2(0.0, s.y), 0.0); }
	return top ? vec2(dx.r, dy.r) : vec2(dx.g, dy.g);
}
// How much of a part's metal is under a skin of solder there. high: how far up it drew (mm over the board; 5: all over)
float coated(vec3 p, vec3 g, float high, vec2 faces) {
	if (high <= 0.0) return 0.0;
	bool top = p.z > 0.5 * (faces.x + faces.y); float h = top ? p.z - faces.x : faces.y - p.z, own = noise(p / 0.17 + 4.0);
	if (high > 4.0) return (0.86 + 0.14 * own) * (1.0 - 0.65 * smoothstep(0.6, 0.95, abs(g.z)));
	vec2 uv; vec4 b = closeBy(p.xy, uv) ? textureLod(tNearPads, uv, 0.0) : textureLod(tPads, (p.xy - uHeightAt.xy) / uHeightAt.zw, 0.0);
	vec4 w = noise4(p / 0.31, p / 0.1 + 5.0, p / 0.034 + 9.0, p / 0.013 + 2.0); float end = high + min(high, 0.4) * (0.26 * w.x + 0.13 * w.y + 0.05 * w.z + 0.02 * w.w), soft = 0.012; // (its edge is ragged, from large to small)
	return 0.92 * (1.0 - smoothstep(-soft, soft, h - end)) * smoothstep(0.1, 0.5, top ? b.r : b.g);
}
// On an end cap coated all over the skin thins upwards: it goes on where the joint leaves off, leaning a little less all the way to the top
float thinning(vec3 p, vec3 g, float high, vec2 faces) { if (high <= 4.0 || abs(g.z) > 0.5) return 0.0; bool top = p.z > 0.5 * (faces.x + faces.y); float h = (top ? p.z - faces.x : faces.y - p.z) / (high - 5.0); return 0.24 * (1.0 - 0.45 * smoothstep(0.3, 0.85, h)) * (1.0 - smoothstep(0.86, 1.0, h)); }
vec3 finishColor() { return uFinish == 0 ? vec3(0.80, 0.79, 0.765) : uFinish == 1 ? vec3(0.95, 0.68, 0.33) : vec3(0.91, 0.53, 0.345); }
float finishRough() { return uFinish == 0 ? 0.13 : uFinish == 1 ? 0.27 : 0.36; }
vec2 finishLean(vec3 p, vec3 g) {
	if (uFinish != 0) return vec2(0.0);
	vec3 q = vec3(p.xy / 0.9, g.z > 0.0 ? 3.0 : 8.0);
	return slope(tPads, tNearPads, p.xy, 0.05, g.z > 0.0) * 0.016 / 0.1 + 0.011 * vec2(sin(5.1 * q.x + 2.3 * q.y + q.z) + sin(3.7 * q.y - 1.9 * q.x), sin(4.7 * q.y - 2.9 * q.x + q.z) + sin(3.1 * q.x + 1.3 * q.y));
}
uniform int uVia; // 0 tented, 1 plugged with the mask's ink, 2 filled and capped with copper
uniform sampler2D tVia; uniform vec4 uViaAt; // the nearest via's middle, drill radius, sides (1 top, 2 bottom; + 4, 8 where it shows in a mask opening)
struct Via { float hole, dark, lip; vec2 lean; vec3 col; float calm, fill; }; // calm: where the copper's own relief is not to show; fill: over the closed hole
vec4 nearVia(vec3 p) {
	vec2 uv = (p.xy - uViaAt.xy) / uViaAt.zw; if (uViaAt.z <= 0.0 || uv != clamp(uv, 0.0, 1.0)) return vec4(0.0);
	ivec2 size = textureSize(tVia, 0), c = ivec2(floor(uv * vec2(size) - 0.5)); vec4 at = vec4(0.0); float best = 1e9; // (of the four places round this one the nearest via, or the line between two vias has steps)
	for (int i = 0; i < uFour; i++) { vec4 o = texelFetch(tVia, clamp(c + ivec2(i & 1, i >> 1), ivec2(0), size - 1), 0); float far = o.z > 0.0 ? distance(p.xy, o.xy) - o.z : 1e8; if (far < best) { best = far; at = o; } }
	return at;
}
// A cap's copper follows the resin under it, ground flush but never quite: most end up a dish 4 to 15 um deep, one in five up to 5 um proud
vec2 capLean(vec3 p, vec4 at) {
	if (at.z <= 0.0) return vec2(0.0); float own = hash3(vec3(at.xy * 7.3, 1.0)), sunk = own < 0.2 ? -0.025 * own : 0.001 + 0.014 * own, R = at.z + 0.01; vec2 q = (p.xy - at.xy) / R; float k = dot(q, q);
	return k >= 1.0 ? vec2(0.0) : q * 4.0 * sunk / R * (1.0 - k);
}
bool closedOver(int packed_, bool top) { return uVia == 2 || uVia == 1 && (packed_ & (top ? 4 : 8)) == 0; }
float holeEdge(vec4 at, vec2 q) { // the ink's edge round a hole left open: never quite round, just inside the barrel
	float own = hash3(vec3(at.xy * 7.3, 1.0)), two = hash3(vec3(at.yx * 5.1, 2.0)), turn = atan(q.y, q.x);
	return at.z * (0.95 + 0.028 * sin(2.0 * turn + own * 40.0) + 0.016 * sin(3.0 * turn + two * 40.0) + 0.006 * sin(9.0 * turn + own * 90.0));
}
bool openHole(vec3 p, vec3 g) { // in the mask, over a hole one looks down
	vec4 at = nearVia(p); if (at.z <= 0.0) return false; int packed_ = int(at.w + 0.5); bool top = g.z > 0.0; vec2 q = p.xy - at.xy;
	return (packed_ & (top ? 1 : 2)) != 0 && !closedOver(packed_, top) && length(q) < holeEdge(at, q);
} // (open)
Via viaAt(vec3 p, vec3 d, vec3 g, vec3 ink, float fine) {
	Via v = Via(0.0, 1.0, 0.0, vec2(0.0), vec3(0.0), 0.0, 0.0); vec4 at = nearVia(p); if (at.z <= 0.0) return v;
	int packed_ = int(at.w + 0.5), sides = packed_ & 3; float half_ = float(packed_ >> 4) / 1000.0; if ((g.z > 0.0 ? sides & 1 : sides & 2) == 0) return v;
	float own = hash3(vec3(at.xy * 7.3, 1.0)), two = hash3(vec3(at.yx * 5.1, 2.0)), R = at.z; vec2 q = p.xy - at.xy; float r = length(q); vec2 out_ = q / max(r, 1e-4);
	if (closedOver(packed_, g.z > 0.0)) { // closed: capped, the ink evens out part of the cap's dish; plugged, the ink has sunk in a little as it dried
		v.calm = 1.0 - smoothstep(0.05, 0.09, r - R); v.fill = 1.0 - smoothstep(-max(0.006, 0.6 * fine), max(0.006, 0.6 * fine), r - R);
		if (uVia == 1) { float k = min(r / (R + 0.02), 1.0), sunk = 0.003 + 0.007 * own; v.lean = out_ * 4.0 * sunk / R * k * (1.0 - k * k); v.dark = 1.0 - (0.10 + 0.08 * two) * (1.0 - k * k); }
		if (uVia == 2) v.lean = 0.7 * capLean(p, at);
		return v;
	}
	float turn = atan(q.y, q.x), edge = holeEdge(at, q), e = r - edge, soft = max(0.006, 0.6 * fine), near = min(1.0, 0.12 / max(fine, 1e-3)); // near: seen from afar the small things go first
	v.hole = 1.0 - smoothstep(-soft, soft, e);
	float dip = exp(-max(e, 0.0) / (0.13 + 0.07 * two)) * (1.0 - smoothstep(0.35, 0.95, e / half_)), burr = (0.5 + 0.5 * own) * (0.75 + 0.3 * sin(turn + two * 60.0) + 0.15 * sin(4.0 * turn + own * 70.0));
	v.lean = -out_ * (0.17 + 0.12 * own) * dip * smoothstep(0.02, 0.07, e); // (towards the hole it goes down)
	v.lean += out_ * near * 0.45 * burr * ((1.0 - smoothstep(0.0, 0.016, abs(e - 0.045))) - (1.0 - smoothstep(0.0, 0.016, abs(e - 0.012)))); // the lip: up, then down
	v.lip = near * burr * (1.0 - smoothstep(0.012, 0.034, abs(e - 0.026)));
	v.dark = 1.0 - (0.58 + 0.05 * two) * (1.0 - 0.75 * dot(ink, vec3(0.3, 0.6, 0.1))) * /* (more of a light ink is no darker) */ exp(-max(e - 0.03, 0.0) / 0.13) * smoothstep(0.0, 0.05, e);
	return v;
}
vec3 through(vec3 c) { float most = max(c.r, max(c.g, c.b)); return mix(vec3(1.0), (c + 0.012) / (most + 0.03), 0.85) * mix(0.22, 1.0, smoothstep(0.0, 0.12, most)); } // the light a mask lets by
uniform vec3 uBackLow, uBackHigh;
vec3 backdrop(vec2 uv) { return mix(uBackLow, uBackHigh, smoothstep(-0.05, 1.05, uv.y)); }`
// A tented via's barrel: the ink ran in at the mouth and lines it there, further down it is plain copper
const LINED = /* glsl */ `
uniform vec3 uInkTop, uInkLow;
vec3 lined(vec3 p, vec3 bare_) {
	vec4 at = nearVia(p); if (uVia != 0 || at.z <= 0.0 || distance(p.xy, at.xy) > at.z * 1.1) return bare_; int s = int(at.w + 0.5);
	float a = (s & 1) != 0 ? 1.0 - smoothstep(0.2, 1.1, uInner.x - p.z) : 0.0, b = (s & 2) != 0 ? 1.0 - smoothstep(0.2, 1.1, p.z - uInner.y) : 0.0;
	return (s & 3) == 0 ? bare_ : mix(bare_, a > b ? uInkTop : uInkLow, max(a, b));
}`
const STUDIO = /* glsl */ `vec3 side_(vec3 d) { return vec3(d.x * uUp, d.y, d.z * uUp); } // the same studio seen from below
float panelAt(vec3 d, vec3 w, vec3 u, vec3 v, vec2 h, float soft) {
	float f = dot(d, w); if (f <= 0.0) return 0.0;
	vec2 p = abs(vec2(dot(d, u), dot(d, v)) / f) - h;
	return 1.0 - smoothstep(-soft, soft, length(max(p, 0.0)) + min(max(p.x, p.y), 0.0));
}
uniform vec4 uLampW[4], uLampU[4], uLampV[4], uLampC[4]; // the panels: the way to each, along it, up it, its light; w: half its width, half its height, how soft, its share of the looks
uniform vec3 uLow, uHigh, uOpen;
vec3 base(vec3 d) { return mix(uLow, uHigh, smoothstep(0.0, 0.8, d.z)); }
vec3 panels(vec3 d, float more) { vec3 c = vec3(0.0);
	for (int i = 0; i < 4; i++) if (uLampC[i].w > 0.0) c += uLampC[i].rgb * panelAt(d, uLampW[i].xyz, uLampU[i].xyz, uLampV[i].xyz, vec2(uLampW[i].w, uLampU[i].w), uLampV[i].w + more);
	return c; }
vec3 panels(vec3 d) { return panels(d, 0.0); }
`
const program = (body: string) => {
	const MAIN = Object.entries({
		...Object.fromEntries(Object.entries(M).map(([k, v]) => [k.toUpperCase(), `${v}`])),
		GOLD: "vec3(0.95, 0.68, 0.33)",
		PLUG: "(uBoardCopper * 0.5)",
	}).reduce((t, [k, v]) => t.replace(new RegExp(`\\b${k}\\b`, "g"), v), body)
	return /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D; precision highp usampler2D; 
uniform usampler2D tNodes; // 4 texels a node: the two children's boxes, and where they are
uniform vec2 uFill; // these corners are not there either (the vias' fillings, when their holes are open)
uniform float uEnd; // from this corner on nothing is there (the parts and their solder, hidden)
uniform sampler2D tTris; // 3 texels a triangle: a corner and two edges; w: its corners' numbers
ivec2 at4096(uint i) { return ivec2(i & 4095u, i >> 12u); }
vec4 texelFetch1D(sampler2D t, uint i) { return texelFetch(t, at4096(i), 0); }
float box(vec3 lo, vec3 hi, vec3 o, vec3 inv, float far) { vec3 a = (lo - o) * inv, b = (hi - o) * inv, n = min(a, b), f = max(a, b); float t0 = max(max(n.x, n.y), max(n.z, 0.0)), t1 = min(min(f.x, f.y), min(f.z, far)); return t0 <= t1 ? t0 : -1.0; }
bool walk(vec3 o, vec3 d, float far, bool any_, out float t, out vec2 bary, out uint tri) {
	vec3 inv = 1.0 / (abs(d) + 1e-9) * vec3(d.x < 0.0 ? -1.0 : 1.0, d.y < 0.0 ? -1.0 : 1.0, d.z < 0.0 ? -1.0 : 1.0);
	uint stack[40]; float dist[40]; int top = 1; uint cur = 0u; bool hit = false; t = far; bary = vec2(0.0); tri = 0u; stack[0] = 0u; dist[0] = -1.0;
	while (top > 0) {
		if ((cur & 0x80000000u) == 0u) {
			ivec2 p = at4096(cur * 4u); uvec4 a = texelFetch(tNodes, p, 0), b = texelFetch(tNodes, p + ivec2(1, 0), 0), c = texelFetch(tNodes, p + ivec2(2, 0), 0), e = texelFetch(tNodes, p + ivec2(3, 0), 0);
			float l = box(uintBitsToFloat(a.xyz), uintBitsToFloat(b.xyz), o, inv, t), r = box(uintBitsToFloat(c.xyz), uintBitsToFloat(e.xyz), o, inv, t);
			bool left = r < 0.0 || (l >= 0.0 && l <= r);
			if (l >= 0.0 && r >= 0.0) { stack[top] = left ? c.w : a.w; dist[top] = left ? r : l; top++; }
			if (l >= 0.0 || r >= 0.0) { cur = left ? a.w : c.w; continue; }
		} else {
			uint i = cur & 0x07ffffffu, end = i + ((cur >> 27u) & 15u);
			while (i < end) {
				vec4 v = texelFetch1D(tTris, i * 3u); vec3 e1 = texelFetch1D(tTris, i * 3u + 1u).xyz, e2 = texelFetch1D(tTris, i * 3u + 2u).xyz, q = cross(d, e2);
				float k = 1.0 / dot(e1, q); vec3 s = o - v.xyz, w = cross(s, e1); float u = dot(s, q) * k, vv = dot(d, w) * k, tt = dot(e2, w) * k;
				if (u >= -1e-5 && vv >= -1e-5 && u + vv <= 1.00001 && tt > 0.0 && tt < t && abs(v.w) < uEnd && !(abs(v.w) >= uFill.x && abs(v.w) < uFill.y) && !(any_ && v.w < 0.0)) { t = tt; bary = vec2(u, vv); tri = i; hit = true; }
				i++;
			}
			if (hit && any_) break;
		}
		top--;
		while (top > 0 && dist[top] > t) top--;
		cur = stack[top];
	}
	return hit;
}
uniform usampler2D tDetail, tHit; uniform usampler2D tList; uniform bool uPick; // the pixels still worth a pass, once they have been picked
uniform sampler2D tNormal; // xyz, material
uniform sampler2D tColor;
uniform mat4 uView, uUnproject;
uniform vec2 uSize, uPart; // uPart: where this picture is in a larger one (snapshot), up it
uniform uint uFrame;
uniform float uFloor, uUp, uLens, uFocus, uMaskOpacity;
uniform vec3 uBoardCopper;
uniform vec2 uInner; uniform float uRise; // copper under the masks (r: top, g: bottom), where; the masks' inner faces
uniform float uPixelSize; uniform bool uPlain; uniform bool uGold; uniform float uTexture, uWeave; uniform int uRays, uBounces; uniform uint uTurn;
in vec2 vUv;
layout(location = 0) out highp uvec4 outPacked; // (one output: the browser compiles for that ahead of time; for four it does it all again at the first draw, with the page held up)
uvec4 packed_(vec3 sum, vec3 albedo, vec3 normal, float away) {
	vec3 n = normal / max(abs(normal.x) + abs(normal.y) + abs(normal.z), 1e-9); vec2 q = n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x < 0.0 ? -1.0 : 1.0, n.y < 0.0 ? -1.0 : 1.0); uvec2 o = uvec2(round((q * 0.5 + 0.5) * 8190.0));
	uvec3 a = uvec3(round(sqrt(clamp(albedo * 0.25, 0.0, 1.0)) * 1023.0)); uint w = floatBitsToUint(away) >> 8u;
	return uvec4(packHalf2x16(sum.rg), (packHalf2x16(vec2(sum.b, 0.0)) & 65535u) | (a.x << 16u) | ((o.x & 63u) << 26u), a.y | (a.z << 10u) | ((o.x >> 6u) << 20u) , w | ((o.y & 255u) << 24u)) | uvec4(0u, 0u, (o.y >> 8u) << 27u, 0u);
}
#define PI 3.14159265
uint uPixel, uDim;
uint mixed(uint x) { x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
uint flip(uint x) { x = (x << 16u) | (x >> 16u); x = ((x & 0x00ff00ffu) << 8u) | ((x & 0xff00ff00u) >> 8u); x = ((x & 0x0f0f0f0fu) << 4u) | ((x & 0xf0f0f0f0u) >> 4u); x = ((x & 0x33333333u) << 2u) | ((x & 0xccccccccu) >> 2u); return ((x & 0x55555555u) << 1u) | ((x & 0xaaaaaaaau) >> 1u); }
uint owen(uint x, uint k) { x += k; x ^= x * 0x6c50b47cu; x ^= x * 0xb82f1e52u; x ^= x * 0xc7afe638u; x ^= x * 0x8d22f6e6u; return x; } // (on flipped bits)
vec2 rnd2() { uint k = mixed(uPixel + 0x9e3779b9u * ++uDim), i = flip(owen(flip(uFrame + uTurn), k)), y = i;
	y ^= (y >> 1u) & 0x55555555u; y ^= (y >> 2u) & 0x33333333u; y ^= (y >> 4u) & 0x0f0f0f0fu; y ^= (y >> 8u) & 0x00ff00ffu; y ^= y >> 16u;
	return vec2(flip(owen(i, mixed(k + 1u))) >> 8u, flip(owen(y, mixed(k + 2u))) >> 8u) / 16777216.0; }
float rnd() { return rnd2().x; }
void eyeRay(uvec2 at, out vec2 uv, out vec3 o, out vec3 d) { // through somewhere in this pixel, by its first chance
	vec2 j = rnd2(); j = vec2(j.x < 0.5 ? sqrt(2.0 * j.x) - 1.0 : 1.0 - sqrt(2.0 - 2.0 * j.x), j.y < 0.5 ? sqrt(2.0 * j.y) - 1.0 : 1.0 - sqrt(2.0 - 2.0 * j.y)); uv = (vec2(at) + 0.5 + j * 0.75) / uSize;
	vec4 a = uUnproject * vec4(uv * 2.0 - 1.0, -1.0, 1.0), z = uUnproject * vec4(uv * 2.0 - 1.0, 1.0, 1.0); a /= a.w; z /= z.w; o = (uView * a).xyz; d = normalize(mat3(uView) * (z.xyz - a.xyz)); }
${STUDIO}${SURFACE}${LINED}
void frame(vec3 n, out vec3 t, out vec3 b) { float s = n.z >= 0.0 ? 1.0 : -1.0, a = -1.0 / (s + n.z), c = n.x * n.y * a; t = vec3(1.0 + s * n.x * n.x * a, s * c, -s * n.x); b = vec3(c, s + n.y * n.y * a, -n.y); }
vec3 cosine(vec3 n) { vec2 q = rnd2(); float a = 2.0 * PI * q.x, r = q.y; vec3 t, b; frame(n, t, b); return normalize((t * cos(a) + b * sin(a)) * sqrt(r) + n * sqrt(1.0 - r)); }
vec3 facet(vec3 n, vec3 v, float rough) { // a visible facet of a rough surface (GGX)
	float a = max(rough * rough, 0.001); vec3 t, b; frame(n, t, b);
	vec3 ve = normalize(vec3(a * dot(v, t), a * dot(v, b), dot(v, n)));
	float l = dot(ve.xy, ve.xy); vec3 T1 = l > 0.0 ? vec3(-ve.y, ve.x, 0.0) / sqrt(l) : vec3(1.0, 0.0, 0.0), T2 = cross(ve, T1);
	vec2 q = rnd2(); float r = sqrt(q.x), p = 2.0 * PI * q.y, t1 = r * cos(p), t2 = r * sin(p), s = 0.5 * (1.0 + ve.z);
	t2 = (1.0 - s) * sqrt(1.0 - t1 * t1) + s * t2;
	vec3 nh = t1 * T1 + t2 * T2 + sqrt(max(0.0, 1.0 - t1 * t1 - t2 * t2)) * ve;
	vec3 h = normalize(vec3(a * nh.xy, max(0.0, nh.z)));
	return normalize(t * h.x + b * h.y + n * h.z);
}
// Light straight from one of the panels on a dull surface facing n
vec3 lamp(vec3 n, out vec3 there) {
	float pick = rnd(), odds = 1.0; int k = 0; vec2 r = rnd2() * 2.0 - 1.0; vec3 w, u, v, light; vec2 h; float soft;
	for (int i = 0; i < 3; i++) { if (pick < uLampC[k].w || uLampC[k + 1].w <= 0.0) break; pick -= uLampC[k].w; k++; }
	odds = uLampC[k].w; w = uLampW[k].xyz; u = uLampU[k].xyz; v = uLampV[k].xyz; h = vec2(uLampW[k].w, uLampU[k].w); soft = uLampV[k].w; light = uLampC[k].rgb;
	vec2 p = r * (h + soft); vec3 d = normalize(w + u * p.x + v * p.y); float c = dot(d, w);
	there = side_(d); float facing = dot(n, there);
	if (facing <= 0.0) return vec3(0.0);
	vec3 give = light * panelAt(d, w, u, v, h, soft) * 4.0 * (h.x + soft) * (h.y + soft) * c * c * c * facing / PI / odds;
	return give;
}
${MAIN}`
}
export const FRAG = program(main),
	DETAIL = program(detail),
	HIT = program(hit).replace("!(any_ && v.w < 0.0)", "!(v.w < 0.0 && k < 0.0)") // (a mask's triangles have numbers below 0; k below 0: seen from behind)

const CLEAN = /* glsl */ `
precision highp float; precision highp sampler2D; uniform sampler2D tLight, tAlbedo, tNormal, tMoment, tSeen; uniform int uStep; uniform float uFrames; out vec4 outColor;
void main() { ivec2 at = ivec2(gl_FragCoord.xy), top = textureSize(tAlbedo, 0) - 1; vec3 alb = texelFetch(tAlbedo, at, 0).rgb, n = texelFetch(tNormal, at, 0).xyz; float z = texelFetch(tMoment, at, 0).z;
	if (uStep == 0) { float v = 0.0, w = 0.0, m1 = 0.0, m2 = 0.0, mw = 0.0; // the light without the surface's own colour, and how uncertain it is
		for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { ivec2 q = clamp(at + ivec2(x, y), ivec2(0), top); vec3 m = texelFetch(tMoment, q, 0).xyz, dn = texelFetch(tNormal, q, 0).xyz - n; float k = exp(-float(x * x + y * y) / 3.0), g = k * exp(-dot(dn, dn) * 30.0) + 1e-4; v += k * max(m.y - m.x * m.x, 0.0); w += k; m1 += g * m.x; m2 += g * m.x * m.x; mw += g; }
		float many = max(texelFetch(tLight, at, 0).a, 1.0); v = v / w / many; if (many < 6.0) v = max(v, max(m2 / mw - m1 * m1 / mw / mw, 0.0));
		outColor = vec4(texelFetch(tLight, at, 0).rgb / (alb + 0.05), v); return; }
	vec4 c = texelFetch(tLight, at, 0); float l = dot(c.rgb, vec3(0.3, 0.6, 0.1)), v = 0.0, vw = 0.0;
	for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { float k = float((2 - abs(x)) * (2 - abs(y))); v += k * texelFetch(tLight, clamp(at + ivec2(x, y), ivec2(0), top), 0).a; vw += k; }
	float grain = 3.0 * sqrt(v / vw) + 0.004 * l + 1e-4; float few = uStep == 1 && uFrames <= 0.0 ? clamp(1.0 - texelFetch(tSeen, at, 0).a / 5.0, 0.0, 1.0) : 0.0, own = 0.140625 * (1.0 - 0.85 * few); vec4 sum = c * vec4(vec3(own), own * own); float w = own;
	for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) { if (x == 0 && y == 0) continue; ivec2 q = at + ivec2(x, y) * uStep; if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, top))) continue;
		vec4 e = texelFetch(tLight, q, 0); vec3 da = texelFetch(tAlbedo, q, 0).rgb - alb, dn = texelFetch(tNormal, q, 0).xyz - n; float dz = abs(texelFetch(tMoment, q, 0).z - z) / (float(uStep) * z * 0.02 + 1e-4);
		float hx = abs(x) == 0 ? 0.375 : abs(x) == 1 ? 0.25 : 0.0625, hy = abs(y) == 0 ? 0.375 : abs(y) == 1 ? 0.25 : 0.0625;
		float k = hx * hy * exp(-abs(dot(e.rgb, vec3(0.3, 0.6, 0.1)) - l) / grain - dot(da, da) / (0.0004 + 0.01 * dot(alb, alb)) - dot(dn, dn) * 30.0 - dz * 0.2) + hx * hy * 0.04 * few;
		sum += e * vec4(vec3(k), k * k); w += k; }
	outColor = sum / vec4(vec3(w), w * w); }`
const CARRY = /* glsl */ `
precision highp float; precision highp sampler2D; uniform sampler2D tLight, tAlbedo, tNormal, tMoment, oLight, oAlbedo, oNormal, oMoment; uniform mat4 uView, uUnproject, oUnproject, oClip, oView; uniform bool uAny; in vec2 vUv;
layout(location = 0) out vec4 light; layout(location = 1) out vec4 albedo; layout(location = 2) out vec4 normal; layout(location = 3) out vec4 moment;
vec3 near(mat4 un, mat4 view, vec2 uv, out vec3 d) { vec4 a = un * vec4(uv * 2.0 - 1.0, -1.0, 1.0), z = un * vec4(uv * 2.0 - 1.0, 1.0, 1.0); a /= a.w; z /= z.w; d = normalize(mat3(view) * (z.xyz - a.xyz)); return (view * a).xyz; }
void main() { ivec2 at = ivec2(gl_FragCoord.xy); light = vec4(texelFetch(tLight, at, 0).rgb, 1.0); albedo = texelFetch(tAlbedo, at, 0); normal = texelFetch(tNormal, at, 0); moment = texelFetch(tMoment, at, 0);
	if (!uAny || moment.z <= 0.0) return;
	vec3 d, e, p = near(uUnproject, uView, vUv, d) + d * moment.z; p += 0.0; vec4 c = oClip * vec4(p, 1.0); vec2 uv = c.xy / c.w * 0.5 + 0.5; if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return;
	float lo = moment.z, hi = lo; vec3 a0 = albedo.rgb, a1 = a0, s1 = vec3(0.0), s2 = vec3(0.0); for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { ivec2 i = clamp(at + ivec2(x, y), ivec2(0), textureSize(tMoment, 0) - 1); float o = texelFetch(tMoment, i, 0).z; vec3 al = texelFetch(tAlbedo, i, 0).rgb, li = texelFetch(tLight, i, 0).rgb; a0 = min(a0, al); a1 = max(a1, al); s1 += li / 9.0; s2 += li * li / 9.0; if (o > 0.0) { lo = min(lo, o); hi = max(hi, o); } } // (an edge: either side of it will do)
	float was = distance(near(oUnproject, oView, uv, e), p), slack = 0.01 * was + 0.02; bool edge = hi - lo > 4.0 * slack; lo += was - moment.z - slack; hi += was - moment.z + slack; ivec2 top = textureSize(oLight, 0) - 1; vec2 q = uv * vec2(top + 1) - 0.5, f = fract(q); vec4 l = vec4(0.0), a = vec4(0.0), n = vec4(0.0), m = vec4(0.0); float w = 0.0;
	for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) { ivec2 i = clamp(ivec2(floor(q)) + ivec2(x, y), ivec2(0), top); vec4 mm = texelFetch(oMoment, i, 0), nn = texelFetch(oNormal, i, 0); vec3 dn = nn.xyz - normal.xyz; float k = (x == 0 ? 1.0 - f.x : f.x) * (y == 0 ? 1.0 - f.y : f.y);
		if (mm.z < lo || mm.z > hi || (!edge && dot(dn, dn) > 0.35)) continue; l += k * texelFetch(oLight, i, 0); a += k * texelFetch(oAlbedo, i, 0); n += k * nn; m += k * mm; w += k; }
	if (w < 0.2) return;
	l /= w; a /= w; n /= w; m /= w; vec3 out_ = max(a0 - 0.03 - a.rgb, a.rgb - a1 - 0.03); float wrong = max(out_.r, max(out_.g, out_.b)); if (wrong > 0.05 + 0.15 * max(a1.r, max(a1.g, a1.b))) return;
	if (edge || wrong > 0.0) { vec3 sd = 1.25 * sqrt(max(s2 - s1 * s1, vec3(0.0))) + 0.01; l.rgb = clamp(l.rgb, s1 - sd, s1 + sd); l.a = min(l.a, 4.0); } a.rgb = clamp(a.rgb, a0 - 0.03, a1 + 0.03);
	{ vec3 sd = sqrt(max(s2 - s1 * s1, vec3(0.0))), off = abs(l.rgb - s1) - 1.2 * sd - 0.1 * s1 - 0.004; if (max(off.r, max(off.g, off.b)) > 0.0) l.a = min(l.a, 7.0); } // (what it mirrors has changed: forget the old sooner)
	float count = min(l.a + 1.0, 28.0), k = 1.0 / count;
	light = vec4(mix(l.rgb, light.rgb, k), count); albedo = mix(a, albedo, k); normal = mix(n, normal, k); moment = vec4(mix(m.xy, moment.xy, 1.0 / count), moment.z, 1.0); }`
const SHOW = /* glsl */ `
precision highp float; precision highp sampler2D; uniform sampler2D tSum, tAlbedo; uniform float uExposure, uFilm, uSeed; in vec2 vUv; out vec4 outColor;
vec3 toScreen(vec3 c) { float x = min(c.r, min(c.g, c.b)), off = x < 0.08 ? x - 6.25 * x * x : 0.04; c -= off; float peak = max(c.r, max(c.g, c.b)), start = 0.76;
	if (peak > start) { float d = 1.0 - start, top = 1.0 - d * d / (peak + d - start); c *= top / peak; c = mix(c, vec3(top), 1.0 - 1.0 / (0.15 * (peak - top) + 1.0)); }
	return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() { ivec2 at = ivec2(gl_FragCoord.xy); float d = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5; vec2 size = vec2(textureSize(tAlbedo, 0)), p = vUv * size - 0.5, f = fract(p); ivec2 c = ivec2(floor(p)), top = ivec2(size) - 1; vec3 sum = vec3(0.0);
	for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) { ivec2 q = clamp(c + ivec2(x, y), ivec2(0), top); sum += (x == 0 ? 1.0 - f.x : f.x) * (y == 0 ? 1.0 - f.y : f.y) * toScreen(texelFetch(tSum, q, 0).rgb * (texelFetch(tAlbedo, q, 0).rgb + 0.05) * uExposure); }
	vec2 g = floor(gl_FragCoord.xy) + uSeed * vec2(37.0, 17.0); vec3 h = fract(vec3(g.xyx) * 0.1031); h += dot(h, h.yzx + 33.33); vec3 h2 = fract(vec3(g.yxy + 71.0) * 0.1031); h2 += dot(h2, h2.yzx + 33.33);
	float grain = fract((h.x + h.y) * h.z) + fract((h2.x + h2.y) * h2.z) - 1.0, l = dot(sum, vec3(0.3, 0.6, 0.1)); // (most in the middle tones, like film)
	sum += grain * uFilm * 0.2 * (0.25 + 3.0 * l * (1.0 - l));
	outColor = vec4(sum + d / 255.0, 1.0); }`
export const VERT = "out vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }"

// The dark grey most of a part has: its other dark greys are what is written on it
// Which of a model's colours are metal, by the app's own rules (metal.ts): 1 metal, 0.5 a connector's yellow; for each of its corners, once per model.
const marked = new WeakMap<THREE.BufferGeometry, Float32Array>()
function metalOf(g: THREE.BufferGeometry, designator: string, over: (i: number) => number): Float32Array | null {
	const old = marked.get(g),
		c = g.attributes.color,
		p = g.attributes.position!
	if (old || !c) return old ?? null
	const at = (i: number) => (Math.round(c.getX(i) * 1000) * 2048 + Math.round(c.getY(i) * 1000)) * 2048 + Math.round(c.getZ(i) * 1000),
		found = new Map<number, { rgb: [number, number, number]; share: number }>(),
		n = g.index?.count ?? p.count
	const u = new THREE.Vector3(),
		v = new THREE.Vector3(),
		w = new THREE.Vector3()
	let whole = 0
	for (let i = 0; i + 2 < n; i += 3) {
		const [x, y, z] = g.index ? [g.index.getX(i), g.index.getX(i + 1), g.index.getX(i + 2)] : [i, i + 1, i + 2],
			k = at(x!)
		u.fromBufferAttribute(p, x!)
		v.fromBufferAttribute(p, y!).sub(u)
		w.fromBufferAttribute(p, z!).sub(u)
		const area = v.cross(w).length()
		let one = found.get(k)
		if (!one) found.set(k, (one = { rgb: [c.getX(x!), c.getY(x!), c.getZ(x!)], share: 0 }))
		one.share += area
		whole += area
	}
	for (const one of found.values()) one.share /= whole || 1
	if (!g.boundingBox) g.computeBoundingBox()
	const down = new Map<number, [number, number]>(),
		main = [...found.values()].reduce((a, b) => (b.share > a.share ? b : a), { rgb: [1, 1, 1], share: 0 })
	if (partKind(designator) === "other" && Math.max(...main.rgb) < 0.25)
		for (let i = 0; i < p.count; i++) {
			const z = over(i),
				k = at(i),
				d = down.get(k)
			if (!d) down.set(k, [z, z])
			else ((d[0] = Math.min(d[0], z)), (d[1] = Math.max(d[1], z)))
		}
	const leads = (k: number) => {
		const d = down.get(k),
			c = found.get(k)?.rgb
		return !!d && !!c && Math.max(...c) > 0.32 && Math.max(...c) - Math.min(...c) < 0.15 * Math.max(...c) && d[0] < 0.1 && d[1] - d[0] > 0.2
	} // (a pale colour standing on the board beside a dark body is its leads', whatever its shade)
	const as = finishes([...found.values()], partKind(designator), g.boundingBox!.getSize(u).length()),
		is = new Map([...found.keys()].map((k, i) => [k, as[i] === "metal" || leads(k) ? 1 : as[i] === "gloss" ? 0.5 : 0])),
		out = new Float32Array(p.count)
	for (let i = 0; i < out.length; i++) out[i] = is.get(at(i)) ?? 0
	marked.set(g, out)
	return out
}
function bodyOf(g: THREE.BufferGeometry, m: any): number {
	const p = g.attributes.position!,
		c = m.vertexColors ? g.attributes.color : undefined,
		n = g.index?.count ?? p.count,
		share = new Map<number, number>(),
		a = new THREE.Vector3(),
		b = new THREE.Vector3(),
		d = new THREE.Vector3()
	for (let i = 0; i < n; i += 3) {
		const [x, y, z] = [0, 1, 2].map(k => (g.index ? g.index.getX(i + k) : i + k)) as [number, number, number]
		const lum = 0.3 * m.color.r * (c ? c.getX(x) : 1) + 0.6 * m.color.g * (c ? c.getY(x) : 1) + 0.1 * m.color.b * (c ? c.getZ(x) : 1)
		if (lum >= 0.16) continue
		a.fromBufferAttribute(p, x)
		b.fromBufferAttribute(p, y).sub(a)
		d.fromBufferAttribute(p, z).sub(a)
		const k = Math.round(lum * 1000)
		share.set(k, (share.get(k) ?? 0) + b.cross(d).length())
	}
	let best = 0,
		most = -1
	for (const [k, v] of share)
		if (v > most) {
			most = v
			best = k
		}
	return best / 1000
}

// While the view moves: shapes, colours and print drawn at full size, only the light on them from the coarse traced picture
const DRAW_VERT = /* glsl */ `
precision highp sampler2D; uniform sampler2D tNormal, tColor; uniform int uVia; centroid out vec3 vAt; centroid out vec3 vN; centroid out vec4 vC; flat out int vM;
void main() { ivec2 i = ivec2(gl_VertexID & 4095, gl_VertexID >> 12); vec4 n = texelFetch(tNormal, i, 0); vN = n.xyz; vM = int(n.w + 0.5); vC = texelFetch(tColor, i, 0); vAt = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); if (vM == ${M.fill}) { if (uVia == 0 || uVia == 1 && vC.a < 0.13) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vM = uVia == 2 ? ${M.copper} : ${M.plastic}; } }`
const ADD = /* glsl */ `
precision highp float; precision highp usampler2D; uniform usampler2D tPacked;
layout(location = 0) out vec4 outColor; layout(location = 1) out vec4 outAlbedo; layout(location = 2) out vec4 outNormal; layout(location = 3) out vec4 outMoment;
void main() { // a pass, unpacked, into the sum of all
	uvec4 v = texelFetch(tPacked, ivec2(gl_FragCoord.xy), 0); vec3 sum = vec3(unpackHalf2x16(v.x), unpackHalf2x16(v.y & 65535u).x), a = vec3(uvec3(v.y >> 16u, v.z, v.z >> 10u) & 1023u) / 1023.0, albedo = a * a * 4.0; float away = uintBitsToFloat(v.w << 8u);
	vec2 q = vec2((v.y >> 26u) | (((v.z >> 20u) & 127u) << 6u), (v.w >> 24u) | ((v.z >> 27u) << 8u)) / 8190.0 * 2.0 - 1.0; vec3 n = vec3(q, 1.0 - abs(q.x) - abs(q.y)); if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * vec2(n.x < 0.0 ? -1.0 : 1.0, n.y < 0.0 ? -1.0 : 1.0); n = away == 0.0 ? vec3(0.0) : normalize(n);
	float l = dot(sum / (albedo + 0.05), vec3(0.3, 0.6, 0.1)), all = dot(sum, vec3(0.3, 0.6, 0.1)); outColor = vec4(sum, 1.0); outAlbedo = vec4(albedo, 1.0); outNormal = vec4(n, all * all); outMoment = vec4(l, l * l, away, 1.0); // (light's alpha: how many; normal's: how far they differ)
}`
// The same for the picked pixels: each a point, back where it belongs. (Packed 1024 wide, by blocks of 8 x 8: neighbours stay neighbours)
const FINE = 600000 // room for so many triangles of the joints in view, made as fine as they are seen (Tracer.finer)
const PACK = 1024
const BACK_VERT =
	"precision highp usampler2D; uniform usampler2D tList; uniform vec2 uSize; flat out ivec2 vFrom; void main() { int i = gl_VertexID, b = i >> 6; vFrom = ivec2((b & 127) * 8 + (i & 7), (b >> 7) * 8 + ((i >> 3) & 7)); vec2 to = vec2(texelFetch(tList, vFrom, 0).xy); gl_PointSize = 1.0; gl_Position = vec4((to + 0.5) / uSize * 2.0 - 1.0, 0.0, 1.0); }"
const BACK = ADD.replace("uniform usampler2D tPacked;", "uniform usampler2D tPacked; flat in ivec2 vFrom;").replace("ivec2(gl_FragCoord.xy)", "vFrom")
// The sum as a mean (with its counts), and which pixels are not clean yet: by how far off, on the screen, the mean may still be
const MEAN = /* glsl */ `
precision highp float; precision highp sampler2D; uniform sampler2D tLight, tAlbedo, tNormal, tMoment;
layout(location = 0) out vec4 light; layout(location = 1) out vec4 albedo; layout(location = 2) out vec4 normal; layout(location = 3) out vec4 moment;
void main() { ivec2 at = ivec2(gl_FragCoord.xy); vec4 l = texelFetch(tLight, at, 0); float k = 1.0 / max(l.a, 1.0); light = vec4(l.rgb * k, l.a); albedo = texelFetch(tAlbedo, at, 0) * k; normal = texelFetch(tNormal, at, 0) * k; moment = texelFetch(tMoment, at, 0) * k; }`
const BUSY = /* glsl */ `
precision highp float; precision highp sampler2D; uniform sampler2D tLight, tBefore, tNormal, tAlbedo; uniform float uEnough, uFlat; out vec4 outColor;
void main() { ivec2 at = ivec2(gl_FragCoord.xy), top = textureSize(tLight, 0) - 1; float sum = 0.0, w = 0.0, like = 0.0, all = 0.0; vec3 alb = texelFetch(tAlbedo, at, 0).rgb, n = texelFetch(tNormal, at, 0).xyz;
	for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) { ivec2 q = clamp(at + ivec2(x, y), ivec2(0), top); vec4 c = texelFetch(tLight, q, 0), b = texelFetch(tBefore, q, 0); float k = exp(-float(x * x + y * y) / 6.0);
		vec3 da = texelFetch(tAlbedo, q, 0).rgb - alb, dn = texelFetch(tNormal, q, 0).xyz - n; like += k * exp(-dot(da, da) / (0.0004 + 0.01 * dot(alb, alb)) - dot(dn, dn) * 30.0); all += k;
		if (c.a <= b.a) continue; vec3 d = (c.rgb - b.rgb) * 0.44 * pow(max(c.rgb, vec3(0.004)), vec3(-0.583)); sum += k * dot(d, d) / 3.0 * b.a / (c.a - b.a); w += k; } // (what the passes since have changed tells how far off it may still be)
	float far = mix(1.0, uFlat, smoothstep(0.3, 0.9, like / all)); outColor = vec4(w > 0.0 ? step(uEnough * uEnough, sum / w * far * far) : 0.0); }` // (where all round it is alike the denoiser does the rest)
const COPY = "precision highp float; uniform sampler2D t; out vec4 c; void main() { c = texelFetch(t, ivec2(gl_FragCoord.xy), 0); }"
const DRAW_FRAG = /* glsl */ `
precision highp float; precision highp sampler2D; uniform sampler2D tUnder, tNearUnder; uniform vec2 uInner; uniform vec3 uBoardCopper; uniform float uMaskOpacity, uTexture, uWeave, uNear; uniform bool uGold;
centroid in vec3 vAt; centroid in vec3 vN; centroid in vec4 vC; flat in int vM; out vec4 outAlbedo; uniform float uRise, uUp;
${STUDIO}${SURFACE}${LINED}
float bright(vec3 d) { vec3 e = side_(d); return dot(base(e) + panels(e, 0.2), vec3(0.3, 0.6, 0.1)); }
void main() {
	vec3 p = vAt, d = isOrthographic ? -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : normalize(p - cameraPosition), g = normalize(cross(dFdx(p), dFdy(p))); if (dot(g, d) > 0.0) g = -g;
	vec3 n = dot(vN, vN) < 1e-6 ? g : normalize(vN); if (dot(n, g) < 0.0) n = -n; if (dot(n, g) < 0.3) n = g;
	vec3 col = vC.rgb; bool flat_ = abs(g.z) > 0.9, glass = false; if (vM == ${M.mask} && (!gl_FrontFacing || flat_ && openHole(p, g))) discard;
	Via via = Via(0.0, 1.0, 0.0, vec2(0.0), vec3(0.0), 0.0, 0.0); if (flat_ && vM == ${M.mask}) via = viaAt(p, d, g, vC.rgb, max(length(dFdx(p.xy)), length(dFdy(p.xy))));
	if (vM == ${M.copper} || vM == ${M.barrel}) { col = uGold ? finishColor() : uBoardCopper; if (abs(g.z) < 0.5) col = lined(p, col); }
	else if (vM == ${M.mask}) {
		vec2 at = p.xy + d.xy / max(abs(d.z), 0.15) * 0.03; vec2 uv; vec4 u = closeBy(at, uv) ? textureLod(tNearUnder, uv, 0.0) : textureLod(tUnder, (at - uHeightAt.xy) / uHeightAt.zw, 0.0); float cu = mix(g.z > 0.0 ? u.r : u.g, 1.0, via.fill);
		glass = cu < 0.5 && u.b > 0.5; vec3 below = mix(mix(uBoardCopper * 0.5, uLaminate, u.b), uBoardCopper * 0.8, cu); if (uVia == 1) below = mix(below, vC.rgb, via.fill);
		col = col * uMaskOpacity + (1.0 - uMaskOpacity) * through(col) * below;
	}
	if (vM == ${M.clear}) col = vec3(1.0); // (what is seen in it is all in the light: see main.glsl)
	if (vM == ${M.metal}) col = mix(col, vec3(0.74, 0.745, 0.75), coated(p, g, vC.a, uInner));
	if ((vM == ${M.chip} || vM == ${M.plastic}) && uTexture > 0.0) col *= max(0.2, 1.0 + uTexture * (vM == ${M.chip} ? 1.0 : 0.12) * (0.7 * noise(p / 0.009) + 0.5 * noise(p.zxy / 0.0036 + 3.0)));
	if (flat_ && uWeave > 0.0 && (glass || vM == ${M.laminate})) { vec2 lean; col *= 1.0 + min(uWeave / 7.0, 1.5) * (vM == ${M.laminate} ? 0.8 : 0.34) * weave(p.xy, lean); }
	if (flat_ && vM == ${M.mask}) { col = mix(col, col * 1.5 + vec3(0.034, 0.031, 0.027), 0.8 * via.lip); }
	if (vM == ${M.laminate} && abs(g.z) < 0.5) col = side(p, d, g, vC.rgb, max(length(dFdx(p)), length(dFdy(p))));
	float sheen = 1.0;
	if (flat_ && (vM == ${M.mask} || vM == ${M.copper})) {
		float fine = max(length(dFdx(p.xy)), length(dFdy(p.xy))); vec2 lean; weave(p.xy, lean); lean *= 1.0 - smoothstep(0.12, 0.3, fine); vec3 m = n - vec3(lean * uWeave * 0.001 * (vM == ${M.mask} ? 0.8 : 0.7), 0.0);
		if (vM == ${M.mask}) { m -= vec3(slope(tHeight, tNearHeight, p.xy, 0.03, g.z > 0.0), 0.0) * uRise / 0.06 * (1.0 - smoothstep(0.08, 0.25, fine)) * (1.0 - smoothstep(0.1, 0.35, via.dark < 0.999 ? 1.0 - via.dark : 0.0)) * (1.0 - via.calm); m -= vec3(via.lean * (1.0 - via.hole), 0.0); }
		if (vM == ${M.copper}) { if (uGold) m -= vec3(finishLean(p, g), 0.0); if (uVia == 2) m -= vec3(capLean(p, nearVia(p)), 0.0); }
		m = normalize(m); float c0 = 1.0 - max(dot(-d, n), 0.0), c1 = 1.0 - max(dot(-d, m), 0.0), l = dot(col, vec3(0.3, 0.6, 0.1)) * uOpen.g, a = bright(reflect(d, n)), b = bright(reflect(d, m));
		if (vM == ${M.mask}) { a = l + (0.04 + 0.96 * pow(c0, 5.0)) * a; b = l + (0.04 + 0.96 * pow(c1, 5.0)) * b; }
		sheen = clamp(b / a, 0.35, 2.8);
	}
	outAlbedo = vec4((col + 0.05) * sheen * via.dark, 1.0);
}`.replace("uniform bool uGold;", "uniform bool uGold; uniform vec3 uLaminate;")
// (the way each surface faces and how far off it is: drawn apart, for one program with two outputs is compiled all over again at its first use, with the page held up)
const FACE_FRAG = /* glsl */ `
precision highp float; precision highp sampler2D; uniform float uNear; uniform int uFour; centroid in vec3 vAt; centroid in vec3 vN; flat in int vM; out vec4 outNormal;
${SURFACE.slice(SURFACE.indexOf("float hash3("), SURFACE.indexOf("\n") + 1)}${SURFACE.slice(SURFACE.indexOf("uniform int uVia;"), SURFACE.indexOf("// A cap's copper"))}${SURFACE.slice(SURFACE.indexOf("bool closedOver"), SURFACE.indexOf("// (open)"))}
void main() {
	vec3 p = vAt, d = isOrthographic ? -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : normalize(p - cameraPosition), g = normalize(cross(dFdx(p), dFdy(p))); if (dot(g, d) > 0.0) g = -g;
	if (vM == ${M.mask} && (!gl_FrontFacing || abs(g.z) > 0.9 && openHole(p, g))) discard;
	vec3 n = dot(vN, vN) < 1e-6 ? g : normalize(vN); if (dot(n, g) < 0.0) n = -n; if (dot(n, g) < 0.3) n = g;
	float deep = -(viewMatrix * vec4(p, 1.0)).z, away = isOrthographic ? deep - uNear : distance(p, cameraPosition) * (1.0 - uNear / deep); outNormal = vec4(n, away);
}`
const JOIN = /* glsl */ `
precision highp float; precision highp sampler2D; uniform sampler2D tSum, tNormal, tMoment, dAlbedo, dNormal; uniform mat4 uView, uUnproject; uniform float uExposure, uFilm, uSeed, uFloor, uUp; in vec2 vUv; out vec4 outColor;
${SURFACE}
${SHOW.slice(SHOW.indexOf("vec3 toScreen"), SHOW.indexOf("void main"))}
void main() {
	ivec2 at = ivec2(gl_FragCoord.xy); vec4 al = texelFetch(dAlbedo, at, 0), nn = texelFetch(dNormal, at, 0); float cover = al.a; vec3 back = backdrop(vUv), albedo = al.rgb + (1.0 - cover) * (back + 0.05), n; float away;
	if (cover > 0.5) { n = normalize(nn.xyz + 1e-6); away = nn.w / cover; }
	else { vec4 a = uUnproject * vec4(vUv * 2.0 - 1.0, -1.0, 1.0), z = uUnproject * vec4(vUv * 2.0 - 1.0, 1.0, 1.0); a /= a.w; z /= z.w; vec3 o = (uView * a).xyz, d = normalize(mat3(uView) * (z.xyz - a.xyz)); float t = (uFloor - o.z) / d.z; bool on = d.z * uUp < 0.0 && t > 0.0; away = on ? t : 0.0; n = on ? vec3(0.0, 0.0, uUp) : vec3(0.0); }
	vec2 size = vec2(textureSize(tSum, 0)), q = vUv * size - 0.5; ivec2 c = ivec2(floor(q)), top = ivec2(size) - 1; vec3 sum = vec3(0.0), plain = vec3(0.0); float w = 0.0, pw = 0.0;
	for (int y = -1; y <= 2; y++) for (int x = -1; x <= 2; x++) { ivec2 i = clamp(c + ivec2(x, y), ivec2(0), top); vec2 r = vec2(c + ivec2(x, y)) - q; vec3 l = texelFetch(tSum, i, 0).rgb, dn = texelFetch(tNormal, i, 0).xyz - n; float dz = abs(texelFetch(tMoment, i, 0).z - away) / (0.01 * away + 0.05), k = exp(-1.4 * dot(r, r)), j = k * exp(-6.0 * dot(dn, dn) - min(dz, 20.0));
		sum += j * l; w += j; plain += k * l; pw += k; }
	vec3 light = w > 1e-3 ? sum / w : mix(plain / pw, sum / max(w, 1e-9), w / 1e-3); sum = toScreen(light * albedo * uExposure);
	${SHOW.slice(SHOW.indexOf("vec2 g = floor(gl_FragCoord.xy)"), SHOW.indexOf("	outColor"))}
	outColor = vec4(sum, 1.0); }`

// Everything that decides a program, so that they can be made before there is a board
const OPT = { glslVersion: THREE.GLSL3, vertexShader: VERT, depthTest: false, depthWrite: false } as const
const MADE = {
	trace: { ...OPT, fragmentShader: FRAG, blending: THREE.NoBlending },
	detail: { ...OPT, fragmentShader: DETAIL, blending: THREE.NoBlending },
	hit: { ...OPT, fragmentShader: HIT, blending: THREE.NoBlending },
	add: { ...OPT, fragmentShader: ADD, transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor },
	back: {
		...OPT,
		vertexShader: BACK_VERT,
		fragmentShader: BACK,
		transparent: true,
		blending: THREE.CustomBlending,
		blendSrc: THREE.OneFactor,
		blendDst: THREE.OneFactor,
	},
	mean: { ...OPT, fragmentShader: MEAN, blending: THREE.NoBlending },
	busy: { ...OPT, fragmentShader: BUSY, blending: THREE.NoBlending },
	copy: { ...OPT, fragmentShader: COPY, blending: THREE.NoBlending },
	carry: { ...OPT, fragmentShader: CARRY },
	clean: { ...OPT, fragmentShader: CLEAN },
	shown: { ...OPT, fragmentShader: SHOW },
	join: { ...OPT, fragmentShader: JOIN },
	solid: { glslVersion: THREE.GLSL3, vertexShader: DRAW_VERT, fragmentShader: DRAW_FRAG, side: THREE.DoubleSide, blending: THREE.NoBlending },
	face: { glslVersion: THREE.GLSL3, vertexShader: DRAW_VERT, fragmentShader: FACE_FRAG, side: THREE.DoubleSide, blending: THREE.NoBlending },
}
const near = { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter } as const
const TARGET = {
	packed: () => new THREE.WebGLRenderTarget(1, 1, { ...near, format: THREE.RGBAIntegerFormat, internalFormat: "RGBA32UI", type: THREE.UnsignedIntType }),
	four: () => new THREE.WebGLRenderTarget(1, 1, { ...near, count: 4, type: THREE.FloatType }),
	one: () => new THREE.WebGLRenderTarget(1, 1, { ...near, type: THREE.FloatType }),
	mask: () => new THREE.WebGLRenderTarget(1, 1, near),
	drawn: () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }),
}
const INTO: Record<keyof typeof MADE, keyof typeof TARGET | null> = {
	trace: "packed",
	detail: "packed",
	hit: "packed",
	add: "four",
	back: "four",
	mean: "four",
	busy: "mask",
	copy: "one",
	carry: "four",
	clean: "one",
	shown: null,
	join: null,
	solid: "drawn",
	face: "drawn",
}
// The programs of a renderer, made once and kept (three shares them with every material alike)
const programs = new WeakMap<THREE.WebGLRenderer, Promise<unknown>>()
function programsOf(r: THREE.WebGLRenderer) {
	let all = programs.get(r)
	if (all) return all
	const was = r.getRenderTarget(),
		camera = new THREE.PerspectiveCamera(),
		shape = new THREE.PlaneGeometry(2, 2),
		bare = new THREE.BufferGeometry()
	bare.setAttribute("position", shape.attributes.position!) // (what a shape has decides the program too: each as it is drawn later)
	all = Promise.all(
		(Object.keys(MADE) as (keyof typeof MADE)[]).map(k => {
			const scene = new THREE.Scene(),
				to = INTO[k]
			const m = new THREE.ShaderMaterial(MADE[k] as THREE.ShaderMaterialParameters)
			scene.add(k === "back" ? new THREE.Points(new THREE.BufferGeometry(), m) : new THREE.Mesh(k === "solid" || k === "face" ? bare : shape, m))
			r.setRenderTarget(to ? TARGET[to]() : null)
			return r.compileAsync(scene, camera)
		}),
	)
	r.setRenderTarget(was)
	programs.set(r, all)
	return all
}
// Ahead of any board: on a canvas of its own. The browser keeps what it compiled, and gives it to the view's canvas at once.
let ahead: Promise<unknown> | null = null
export function warm() {
	return (ahead ??= (async () => {
		const r = new THREE.WebGLRenderer({ canvas: document.createElement("canvas") })
		try {
			await programsOf(r)
		} finally {
			r.dispose()
			r.forceContextLoss()
		}
	})().catch(e => console.error("warm", e)))
}

const listed = (d: Uint16Array<ArrayBuffer>, w: number, h: number) => {
	const t = new THREE.DataTexture(d, w, h, THREE.RGIntegerFormat, THREE.UnsignedShortType)
	t.internalFormat = "RG16UI"
	t.needsUpdate = true
	return t
}

let fineWorker: Worker | null = null
export class Tracer {
	private readonly drawn = [TARGET.drawn(), TARGET.drawn()] as const // colour, and normal with distance
	private readonly drawAs: THREE.ShaderMaterial[]
	private readonly solid: THREE.Mesh
	private readonly solidScene = new THREE.Scene()
	private readonly join: THREE.ShaderMaterial
	frames = 0
	triangles = 0
	gone = false
	readonly ready: Promise<void>
	// The joints of the parts in view, made anew as fine as they are seen, in a tree of their own behind the board's (which keeps its own, coarser ones, put out meanwhile)
	private readonly spare = { corner: 0, index: 0, nodeRow: 0, triRow: 0 }
	private readonly joints = new Map<number, { corners: [number, number]; put: number; index: Uint32Array; rows?: Map<number, Float32Array>; out?: boolean }>()
	private first: Uint32Array | null = null // the board's tree as it began
	fineTriangles = 0
	private rows(name: string, from: number, count: number, data?: ArrayBufferView, width = 4096) {
		// some rows of one of the board's textures, sent to the card
		const r = this.e.renderer as THREE.WebGLRenderer,
			gl = r.getContext() as WebGL2RenderingContext,
			t = this.trace.uniforms[name]!.value as THREE.DataTexture,
			id = (r.properties.get(t) as any).__webglTexture,
			whole = t.type === THREE.UnsignedIntType
		const all = t.image.data as Uint32Array | Float32Array,
			d = data ?? all.subarray(from * 16384, (from + count) * 16384)
		;(r.state as any).activeTexture(gl.TEXTURE0)
		r.state.bindTexture(gl.TEXTURE_2D, id)
		gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
		gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
		gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0)
		gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
		gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0)
		gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, from, width, count, whole ? gl.RGBA_INTEGER : gl.RGBA, whole ? gl.UNSIGNED_INT : gl.FLOAT, d)
		r.state.unbindTexture()
	}
	async finer(meshes: { component: number; positions: Float32Array; index: Uint32Array; normals: Float32Array }[]): Promise<boolean> {
		let nv = 0,
			ni = 0
		for (const m of meshes) {
			nv += m.positions.length / 3
			ni += m.index.length
		}
		const { spare } = this,
			tn = this.trace.uniforms.tNormal!.value as THREE.DataTexture,
			tc = this.trace.uniforms.tColor!.value as THREE.DataTexture,
			nor = tn.image.data as Float32Array,
			col = tc.image.data as Float32Array
		if (!ni || ni / 3 > FINE || (spare.corner + nv) * 4 > nor.length) return false
		const pos = new Float32Array(nv * 3),
			idx = new Uint32Array(ni)
		let at = 0,
			ai = 0
		for (const m of meshes) {
			pos.set(m.positions, at * 3)
			for (const i of m.index) idx[ai++] = at + i
			at += m.positions.length / 3
		}
		const shapePos = pos.slice(),
			shapeIdx = idx.map(i => i + spare.corner),
			base = { node: (spare.nodeRow + 1) * 1024, tri: (spare.triRow * 4096) / 3, corner: spare.corner }
		const w = (fineWorker ??= new Worker(new URL("./tree.worker.ts", import.meta.url), { type: "module" }))
		const data = await new Promise<any>((done, fail) => {
			w.onmessage = e => (e.data.failed ? fail(new Error(e.data.failed)) : done(e.data))
			w.onerror = e => fail(new Error(e.message))
			w.postMessage({ pos, idx, isMask: new Uint8Array(nv), base }, [pos.buffer, idx.buffer])
		})
		if (this.gone) return false
		const nodes = this.trace.uniforms.tNodes!.value.image.data as Uint32Array,
			tris = this.trace.uniforms.tTris!.value.image.data as Float32Array
		if (base.node * 16 + data.nodes.length > nodes.length || base.tri * 12 + data.tris.length > tris.length) return false
		nodes.set(data.nodes, base.node * 16)
		tris.set(data.tris, base.tri * 12)
		this.rows("tNodes", spare.nodeRow + 1, data.rows[0])
		this.rows("tTris", spare.triRow, data.rows[1])
		let v = spare.corner
		for (const m of meshes)
			for (let i = 0; i < m.normals.length; i += 3, v++) {
				nor[v * 4] = m.normals[i]!
				nor[v * 4 + 1] = m.normals[i + 1]!
				nor[v * 4 + 2] = m.normals[i + 2]!
				nor[v * 4 + 3] = M.solder
				col[v * 4] = 0.74
				col[v * 4 + 1] = 0.745
				col[v * 4 + 2] = 0.75
				col[v * 4 + 3] = SOLDER_ROUGH
			}
		for (const t of ["tNormal", "tColor"]) this.rows(t, spare.corner / 4096, Math.ceil(nv / 4096))
		// The first node now leads to the board's own and to these
		if (!this.first) this.first = nodes.slice(0, 16)
		const old = new Float32Array(this.first.buffer),
			head = new Uint32Array(16),
			f = new Float32Array(head.buffer)
		for (let x = 0; x < 3; x++) {
			f[x] = Math.min(old[x]!, old[8 + x]!)
			f[4 + x] = Math.max(old[4 + x]!, old[12 + x]!)
			f[8 + x] = data.box[x] - 1e-6
			f[12 + x] = data.box[x + 3] + 1e-6
		}
		head[3] = spare.nodeRow * 1024
		head[11] = base.node
		nodes.set(this.first, head[3] * 16)
		nodes.set(head, 0)
		this.rows("tNodes", spare.nodeRow, 1, this.first, 4)
		this.rows("tNodes", 0, 1, head, 4)
		this.putOut(new Set(meshes.map(m => m.component)), tris)
		const g = this.solid.geometry,
			gp = g.attributes.position as THREE.BufferAttribute,
			gi = g.index!
		;(gp.array as Float32Array).set(shapePos, spare.corner * 3)
		gp.addUpdateRange(spare.corner * 3, nv * 3)
		gp.needsUpdate = true
		;(gi.array as Uint32Array).set(shapeIdx, spare.index)
		gi.addUpdateRange(spare.index, ni)
		gi.needsUpdate = true
		this.fineTriangles = ni / 3
		this.range()
		return true
	}
	// The parts and their solder there or not, at once: nothing is built anew. -> whether that changed
	private partsFrom = Infinity
	private fills: [number, number, number] = [1e30, 0, 1e30] // the corners of the vias' fillings: first, past the last, the first of those that stand in a mask opening
	private readonly inOpening = new Map<string, number>() // which sides of a via (1 top, 2 bottom) show in a mask opening
	private partsPut = 0
	private without = false
	bare(is: boolean): boolean {
		if (is === this.without) return false
		this.without = is
		this.trace.uniforms.uEnd!.value = is && this.partsFrom < Infinity ? this.partsFrom - 0.5 : 1e30
		this.range()
		this.forget()
		return true
	}
	private range() {
		const all = this.spare.index
		if (this.without) this.solid.geometry.setDrawRange(this.partsPut, all - this.partsPut)
		else this.solid.geometry.setDrawRange(0, all + this.fineTriangles * 3)
	}
	private putOut(now: Set<number>, tris: Float32Array) {
		if (![...this.joints.values()][0]?.rows) {
			// (once: where each part's joints lie among the triangles, by row)
			const list = [...this.joints.values()].sort((a, b) => a.corners[0] - b.corners[0]),
				end = this.spare.triRow * 16384
			for (const j of list) j.rows = new Map()
			const lo = list[0]?.corners[0] ?? 0,
				hi = list[list.length - 1]?.corners[1] ?? 0
			const of = new Int32Array(Math.max(0, hi - lo)).fill(-1)
			list.forEach((j, k) => of.fill(k, j.corners[0] - lo, j.corners[1] - lo))
			const found: number[][] = list.map(() => [])
			for (let i = 0; i + 11 < end; i += 12) {
				const c = tris[i + 3]!
				if (c >= lo && c < hi && of[c - lo]! >= 0 && tris[i + 7]! > 0) found[of[c - lo]!]!.push(i)
			}
			list.forEach((j, k) => {
				for (const i of found[k]!) j.rows!.set(i, tris.slice(i, i + 12))
			})
		}
		const touched = new Set<number>(),
			gi = this.solid.geometry.index!,
			order = gi.array as Uint32Array
		for (const [part, j] of this.joints) {
			const out = now.has(part)
			if (out === !!j.out) continue
			j.out = out
			for (const [i, was] of j.rows!) {
				if (out) {
					for (const k of [4, 5, 6, 8, 9, 10]) tris[i + k] = 0
				} else tris.set(was, i)
				touched.add(Math.floor(i / 16384))
				touched.add(Math.floor((i + 11) / 16384))
			}
			if (out) order.fill(0, j.put, j.put + j.index.length)
			else order.set(j.index, j.put)
			gi.addUpdateRange(j.put, j.index.length)
		}
		const all = [...touched].sort((a, b) => a - b)
		for (let k = 0; k < all.length;) {
			let n = 1
			while (k + n < all.length && all[k + n] === all[k]! + n) n++
			this.rows("tTris", all[k]!, n)
			k += n
		}
	}
	private readonly clean: THREE.ShaderMaterial
	private readonly work: THREE.WebGLRenderTarget[]
	private readonly carry: THREE.ShaderMaterial
	private readonly kept: THREE.WebGLRenderTarget[]
	private last: { view: THREE.Matrix4; un: THREE.Matrix4; clip: THREE.Matrix4 } | null = null
	private turns = 0
	private readonly sum: THREE.WebGLRenderTarget
	private readonly trace: THREE.ShaderMaterial
	private readonly packed: THREE.WebGLRenderTarget
	private readonly add: THREE.ShaderMaterial
	private readonly shown: THREE.ShaderMaterial
	private readonly mean: THREE.ShaderMaterial
	private readonly busy: THREE.ShaderMaterial
	private readonly mask = TARGET.mask()
	private readonly back: THREE.Points
	private readonly detail: THREE.ShaderMaterial
	private readonly hit: THREE.ShaderMaterial
	private readonly hits = TARGET.packed()
	private readonly details: THREE.WebGLRenderTarget[] = []
	private readonly backScene = new THREE.Scene()
	private list = listed(new Uint16Array(2).fill(65535), 1, 1)
	private readonly before = TARGET.one() // the mean at the last look
	private readonly copy: THREE.ShaderMaterial
	private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2))
	private readonly scene = new THREE.Scene()
	private readonly faces = { top: 0, bottom: 0, low: 0, high: 0 }

	constructor(
		private readonly e: any,
		opt: { masks?: Map<string, THREE.BufferGeometry>; solder?: Map<number, THREE.BufferGeometry> } = {},
	) {
		const pick: { mesh: THREE.Mesh; mat: number; layer: string }[] = []
		e.world.updateMatrixWorld()
		const box = new THREE.Box3()
		eachShown(e, (o: any) => {
			if (
				!o.isMesh ||
				o.isLineSegments2 ||
				(!o.geometry?.index && !o.geometry?.attributes?.position) ||
				o.material?.colorWrite === false ||
				o.material?.visible === false
			)
				return
			const { role, layer, solder, component } = o.userData
			let mat = -1
			if (role === "copper") {
				if (layer !== "TOP" && layer !== "BOTTOM") return
				mat = M.copper
			} else if (role === "barrel") mat = M.barrel
			else if (role === "mask") mat = M.mask
			else if (role === "silk") mat = M.silk
			else if (role === "dielectric") mat = M.laminate
			else if (solder) mat = M.solder
			else if (component !== undefined) mat = M.plastic
			// (a see-through part is traced as one, however little of it there is; a part that could not be read has none)
			if (mat < 0 || (o.material.userData?.fade?.opacity ?? o.material.opacity) < (mat === M.plastic && o.userData.body ? 0.02 : 0.5)) return
			if (mat === M.solder && opt.solder && !opt.solder.has(component)) return
			const own = mat === M.mask ? opt.masks?.get(layer) : mat === M.solder ? opt.solder?.get(component) : undefined
			if (own) {
				const m = new THREE.Mesh(own, o.material)
				m.matrixWorld.copy(o.matrixWorld)
				if (mat === M.solder) m.userData.component = component
				o = m
			}
			pick.push({ mesh: o, mat, layer })
			if (!o.geometry.boundingBox) o.geometry.computeBoundingBox()
			box.union(o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld))
		})
		{
			// a disc over each via's hole on each side it reaches, just under the copper's face (seen only when the vias are closed)
			const own = (l: string) =>
					pick.filter(q => q.mat === M.copper && q.layer === l).map(q => q.mesh.geometry.boundingBox!.clone().applyMatrix4(q.mesh.matrixWorld)),
				tops = own("TOP"),
				lows = own("BOTTOM"),
				at = new THREE.Vector3(),
				N = 24
			// (a via with any of its hole in a mask opening, as in a pad, gets no ink: plugged, it stays as open as it was)
			const holes: { x: number; y: number; r: number; ends: string[]; bare: number }[] = [],
				cells = new Map<string, number[]>()
			for (const o of e.scene.objects)
				if (o.kind === "via")
					for (const h of o.holes)
						if (h.t === "circle" && h.r > 0) {
							at.set((h.x - e.frame.cx) * MM, (h.y - e.frame.cy) * MM, 0).applyMatrix4(e.world.matrixWorld)
							holes.push({ x: at.x, y: at.y, r: h.r * MM, ends: ["TOP", "BOTTOM"].filter(l => !o.span || o.span.includes(l)), bare: 0 })
						}
			holes.forEach((h, i) => {
				const k = Math.floor(h.x / 2) + "," + Math.floor(h.y / 2),
					l = cells.get(k)
				if (l) l.push(i)
				else cells.set(k, [i])
			})
			for (const [bit, layer, up] of [
				[1, "TOPSOLDER", 1],
				[2, "BOTTOMSOLDER", -1],
			] as const) {
				const met = new Uint16Array(holes.length),
					a = new THREE.Vector3(),
					b = new THREE.Vector3(),
					c = new THREE.Vector3(),
					spot = (h: { x: number; y: number; r: number }, i: number) =>
						i === 8 ? [h.x, h.y] : [h.x + 0.9 * h.r * Math.cos((i * Math.PI) / 4 + 0.1), h.y + 0.9 * h.r * Math.sin((i * Math.PI) / 4 + 0.1)]
				let there = false
				for (const q of pick) {
					if (q.mat !== M.mask || q.layer !== layer) continue
					there = true
					const g = q.mesh.geometry,
						pos = g.attributes.position!,
						ix = g.index,
						n = ix?.count ?? pos.count
					for (let t = 0; t < n; t += 3) {
						const [i, j, k] = ix ? [ix.getX(t), ix.getX(t + 1), ix.getX(t + 2)] : [t, t + 1, t + 2]
						a.fromBufferAttribute(pos, i!).applyMatrix4(q.mesh.matrixWorld)
						b.fromBufferAttribute(pos, j!).applyMatrix4(q.mesh.matrixWorld)
						c.fromBufferAttribute(pos, k!).applyMatrix4(q.mesh.matrixWorld)
						const area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
						if (area * up <= 1e-9) continue
						for (let cx = Math.floor((Math.min(a.x, b.x, c.x) - 0.5) / 2); cx <= Math.floor((Math.max(a.x, b.x, c.x) + 0.5) / 2); cx++)
							for (let cy = Math.floor((Math.min(a.y, b.y, c.y) - 0.5) / 2); cy <= Math.floor((Math.max(a.y, b.y, c.y) + 0.5) / 2); cy++)
								for (const m of cells.get(cx + "," + cy) ?? []) {
									if (met[m] === 511) continue
									for (let f = 0; f < 9; f++) {
										const [x, y] = spot(holes[m]!, f) as [number, number],
											u = ((x - a.x) * (c.y - a.y) - (y - a.y) * (c.x - a.x)) / area,
											w = ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x)) / area
										if (u >= -1e-4 && w >= -1e-4 && u + w <= 1.0001) met[m]! |= 1 << f
									}
								}
					}
				}
				holes.forEach((h, i) => {
					if (!there || met[i] !== 511) h.bare |= bit
				})
			}
			for (const h of holes) this.inOpening.set(h.x.toFixed(3) + "," + h.y.toFixed(3), h.bare)
			for (const open of [false, true])
				for (const [end, up, z, mask] of [
					["TOP", 1, Math.max(...tops.map(b => b.max.z)) - 0.002, "TOPSOLDER"],
					["BOTTOM", -1, Math.min(...lows.map(b => b.min.z)) + 0.002, "BOTTOMSOLDER"],
				] as const) {
					if (!Number.isFinite(z)) continue
					const p: number[] = [],
						n: number[] = [],
						ix: number[] = [],
						ink = (pick.find(q => q.mat === M.mask && q.layer === mask)?.mesh.material as any)?.color
					for (const h of holes) {
						if (!h.ends.includes(end) || ((h.bare & (up > 0 ? 1 : 2)) !== 0) !== open) continue
						const c = p.length / 3,
							r = h.r + 0.012
						p.push(h.x, h.y, z)
						n.push(0, 0, up)
						for (let i = 0; i < N; i++) {
							p.push(h.x + r * Math.cos((i * 2 * Math.PI) / N), h.y + r * Math.sin((i * 2 * Math.PI) / N), z)
							n.push(0, 0, up)
							const a = c + 1 + i,
								b = c + 1 + ((i + 1) % N)
							ix.push(c, up > 0 ? a : b, up > 0 ? b : a)
						}
					}
					if (!ix.length) continue
					const g = new THREE.BufferGeometry()
					g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3))
					g.setAttribute("normal", new THREE.Float32BufferAttribute(n, 3))
					g.setIndex(ix)
					const disc = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: ink?.clone() ?? 0x888888 }))
					disc.userData.open = open
					pick.push({ mesh: disc, mat: M.fill, layer: end })
				}
		}
		const late = (m: number) => (m === M.plastic ? 1 : m === M.solder ? 2 : 0)
		pick.sort((a, b) => late(a.mat) - late(b.mat)) // (the parts last, then their solder: one number hides them all)
		let nv = 0,
			ni = 0
		for (const { mesh } of pick) {
			nv += mesh.geometry.attributes.position!.count
			ni += mesh.geometry.index?.count ?? mesh.geometry.attributes.position!.count
		}
		const nvAll = nv,
			first = 4096 * Math.ceil(nv / 4096),
			room = first + 4096 * Math.ceil((FINE * 0.75) / 4096)
		this.spare.corner = first
		const pos = new Float32Array(nv * 3),
			nor = new Float32Array(room * 4),
			col = new Float32Array(room * 4),
			idx = new Uint32Array(ni),
			v = new THREE.Vector3(),
			nm = new THREE.Matrix3()
		const inks = [new THREE.Vector3(0.05, 0.05, 0.05), new THREE.Vector3(0.05, 0.05, 0.05)]
		const runs: { mat: number; from: number; count: number; part: number; corners: [number, number] }[] = []
		let at = 0,
			ai = 0,
			maskOpacity = 0.85
		for (const { mesh, mat, layer: on } of pick) {
			const g = mesh.geometry,
				p = g.attributes.position!,
				n = g.attributes.normal,
				c = g.attributes.color,
				m = mesh.material as any,
				metal =
					mat === M.plastic
						? metalOf(g, e.scene.components[mesh.userData.component]?.designator ?? "", i => {
								const z = v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).z
								return z > -e.frame.thickness / 2 ? z : -e.frame.thickness - z
							})
						: null
			nm.getNormalMatrix(mesh.matrixWorld)
			if (mat === M.mask) {
				maskOpacity = m.opacity
				inks[on === "BOTTOMSOLDER" ? 1 : 0]!.set(m.color.r, m.color.g, m.color.b)
			}
			const body = mat === M.plastic ? bodyOf(g, m) : 0,
				ownClear = mesh.userData.clear === true,
				opaque = mat === M.plastic ? (m.userData?.fade?.opacity ?? m.opacity) : 1
			// How far up its metal the solder drew: over all of a small chip's ends, part of the way up a tall one's, the foot and heel of a lead
			let coat = 0
			if (metal && opt.solder?.has(mesh.userData.component)) {
				let tall = 0
				for (let i = 0; i < p.count; i++)
					if (metal[i]! > 0.75) {
						const z = v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).z
						tall = Math.max(tall, z > -e.frame.thickness / 2 ? z : -e.frame.thickness - z)
					}
				const kind = partKind(e.scene.components[mesh.userData.component]?.designator ?? ""),
					ends = (kind === "chip" || kind === "coil") && tall < 3.5
				coat =
					ends && tall <= 1.45
						? 5 + tall
						: 0 /* (a small end cap is tinned to its top; on all else the joint itself ends on the metal, with no film above it) */
			}
			for (let i = 0; i < p.count; i++) {
				const k = at + i
				v.fromBufferAttribute(p, i)
					.applyMatrix4(mesh.matrixWorld)
					.toArray(pos, k * 3)
				if (n)
					v.fromBufferAttribute(n, i)
						.applyMatrix3(nm)
						.normalize()
						.toArray(nor, k * 4)
				let r = m.color?.r ?? 1,
					gr = m.color?.g ?? 1,
					b = m.color?.b ?? 1,
					type = mat,
					rough = 0.4
				if (mat === M.plastic) {
					if (c && m.vertexColors) {
						r *= c.getX(i)
						gr *= c.getY(i)
						b *= c.getZ(i)
					}
					const most = Math.max(r, gr, b),
						least = Math.min(r, gr, b),
						lum = 0.3 * r + 0.6 * gr + 0.1 * b
					const shine = metal && !ownClear ? metal[i]! : 0, // (an opacity given to a whole model is not its leads')
						solid = opaque * (ownClear ? c!.getW(i) : 1)
					if (shine > 0.75) {
						type = M.metal
						rough = coat
						if ((r - b) / Math.max(most, 0.001) > 0.47) {
							if (gr / Math.max(r, 0.001) < 0.55) {
								r = 0.93
								gr = 0.58
								b = 0.44
							} else {
								r = 0.98
								gr = 0.72
								b = 0.34
							}
						} else {
							const s = 0.7 + 0.3 * smooth(0.05, 0.6, lum)
							r = 0.64 * s
							gr = 0.63 * s
							b = 0.615 * s
						}
					} else if (solid < 0.995) {
						type = M.clear
						rough = solid // (this tells how milky it is)
						// A hair inside its own skin: what touches it is met after it, not at the same place
						if (n) for (let a = 0; a < 3; a++) pos[k * 3 + a]! -= 0.004 * nor[k * 4 + a]!
					} else if (lum < 0.16 && (most - least) / Math.max(most, 0.001) < 0.45) {
						type = M.chip
						const more = lum - body,
							s = Math.max(0.006, 0.022 + 0.12 * body + 0.9 * more + 0.022 * (smooth(0.008, 0.04, more) - 0.6 * smooth(0.008, 0.04, -more)))
						r = s
						gr = s
						b = s * 1.03
						rough = 0.42
					} else rough = shine > 0.25 ? 0.2 : 0.32
				} else if (mat === M.solder) {
					r = 0.74
					gr = 0.745
					b = 0.75
					rough = SOLDER_ROUGH
				} // (reflowed: satin, its light broken up by grain and waves)
				else if (mat === M.copper || mat === M.barrel) rough = 0.27
				else if (mat === M.mask || mat === M.fill) rough = mesh.userData.open ? 0.1 /* (this tells the drawn picture which) */ : 0.16
				else if (mat === M.silk) {
					r *= 0.86
					gr *= 0.86
					b *= 0.84
					rough = 0.55
				} else if (mat === M.laminate) rough = 0.5
				nor[k * 4 + 3] = type
				col[k * 4] = r
				col[k * 4 + 1] = gr
				col[k * 4 + 2] = b
				col[k * 4 + 3] = rough
			}
			const count = g.index?.count ?? p.count
			for (let i = 0; i < count; i++) idx[ai + i] = at + (g.index ? g.index.getX(i) : i)
			// (which way round a triangle goes tells the inside of a clear part: a mirrored model is turned back)
			if (mat === M.plastic && mesh.matrixWorld.determinant() < 0) for (let i = ai; i + 2 < ai + count; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2]!, idx[i + 1]!]
			if (late(mat)) this.partsFrom = Math.min(this.partsFrom, at)
			if (mat === M.fill) {
				this.fills[0] = Math.min(this.fills[0], at)
				if (mesh.userData.open) this.fills[2] = Math.min(this.fills[2], at)
				this.fills[1] = at + p.count
			}
			runs.push({ mat, from: ai, count, part: mat === M.solder ? (mesh.userData.component ?? -1) : -1, corners: [at, at + p.count] })
			at += p.count
			ai += count
		}
		const sized = (n: number) => 4096 * Math.ceil(n / 4096)
		const made = (t: THREE.DataTexture) => {
			t.needsUpdate = true
			return t
		}
		const tex = (a: Float32Array) => {
			let d = a
			if (a.length % 16384) {
				d = new Float32Array(sized(a.length / 4) * 4)
				d.set(a)
			}
			return made(new THREE.DataTexture(d, 4096, d.length / 16384, THREE.RGBAFormat, THREE.FloatType))
		}
		const isMask = new Uint8Array(nvAll)
		for (let i = 0; i < nvAll; i++) isMask[i] = nor[i * 4 + 3] === M.mask || nor[i * 4 + 3] === M.clear ? 1 : 0 // (what lets the lamps' light by)
		const worker = new Worker(new URL("./tree.worker.ts", import.meta.url), { type: "module" })
		let shaderThere = () => {}
		const compiled = new Promise<void>(r => {
			shaderThere = r
		})
		this.ready = new Promise<void>((done, fail) => {
			worker.onerror = ev => fail(new Error(ev.message))
			worker.onmessage = async ({ data }) => {
				if (this.gone || data.failed) worker.terminate()
				if (data.failed) return fail(new Error(data.failed))
				if (this.gone) return
				const nodeTex = made(new THREE.DataTexture(data.nodes, 4096, data.nodes.length / 16384, THREE.RGBAIntegerFormat, THREE.UnsignedIntType))
				nodeTex.internalFormat = "RGBA32UI"
				const un = this.trace.uniforms
				un.tNodes!.value?.dispose()
				un.tTris!.value?.dispose()
				un.tNodes!.value = nodeTex
				un.tTris!.value = tex(data.tris)
				this.spare.nodeRow = data.rows[0]
				this.spare.triRow = 3 * Math.ceil(data.rows[1] / 3) /* (a triangle is three places: the next tree begins on a whole one) */
				worker.terminate()
				await compiled
				if (this.gone) return
				{
					const r = e.renderer as THREE.WebGLRenderer,
						was = r.getRenderTarget()
					this.draw(e.camera)
					r.setRenderTarget(was)
				}
				done()
			}
		})
		const sorted = new Uint32Array(ni + FINE * 3),
			order = [M.plastic, M.solder, M.mask, M.silk, M.copper, M.fill, M.laminate, M.barrel]
		let put = 0
		for (const m of order)
			for (const r of runs)
				if (r.mat === m) {
					sorted.set(idx.subarray(r.from, r.from + r.count), put)
					if (r.part >= 0) this.joints.set(r.part, { corners: r.corners, put, index: idx.slice(r.from, r.from + r.count) })
					put += r.count
					if (late(m)) this.partsPut = put
				}
		const shape = new THREE.BufferGeometry()
		shape.setAttribute(
			"position",
			(() => {
				const all = new Float32Array(room * 3)
				all.set(pos)
				return new THREE.BufferAttribute(all, 3)
			})(),
		)
		shape.setIndex(new THREE.BufferAttribute(sorted, 1))
		shape.setDrawRange(0, ni)
		this.spare.index = ni
		worker.postMessage({ pos, idx, isMask, spare: [Math.ceil((FINE * 0.45) / 1024) + 1, 3 * Math.ceil(FINE / 4096) + 3] }, [
			pos.buffer,
			idx.buffer,
			isMask.buffer,
		])
		// (materials belong to whole triangles: g is not shared between surfaces)
		this.triangles = ni / 3
		this.faces.low = box.min.z
		this.faces.high = box.max.z
		const u = (value: unknown) => ({ value }),
			copper = e.board.meshes.find((m: any) => m.userData.role === "copper").material.color
		this.trace = new THREE.ShaderMaterial({
			...MADE.trace,
			uniforms: {
				tDetail: u(null),
				tHit: u(null),
				tList: u(this.list),
				uPick: u(false),
				tNodes: u(null),
				tTris: u(null),
				uEnd: u(1e30),
				uFill: u(new THREE.Vector2(1e30, 1e30)),
				uVia: u(0),
				uInkTop: u(inks[0]),
				uInkLow: u(inks[1]),
				tNormal: u(tex(nor)),
				tColor: u(tex(col)),
				uView: u(new THREE.Matrix4()),
				uUnproject: u(new THREE.Matrix4()),
				uPart: u(new THREE.Vector2(0, 1)),
				uSize: u(new THREE.Vector2()),
				uFrame: u(0),
				uFloor: u(0),
				uUp: u(1),
				uLens: u(0),
				uFocus: u(100),
				uMaskOpacity: u(maskOpacity * 0.9),
				uBoardCopper: u(copper),
				uGold: u(true),
				uPlain: u(false),
				uPixelSize: u(0.001),
				tCuA: u(null),
				tCuB: u(null),
				tPly: u(null),
				uFour: u(4),
				uFinish: u(1),
				tPads: u(null),
				tNearPads: u(null),
				tNearHeight: u(null),
				uNearAt: u(new THREE.Vector4()),
				tVia: u(null),
				uViaAt: u(new THREE.Vector4()),
				uCu: u(new Array(8).fill(0)),
				uCuN: u(0),
				uPlyAt: u(new THREE.Vector4()),
				uCuAt: u(new THREE.Vector4(0, 0, 1, 1)),
				uAlongY: u(false),
				uTurn: u(0),
				...this.lit,
				uTexture: u(0.35),
				uWeave: u(7),
				tHeight: u(null),
				uHeightAt: u(new THREE.Vector4()),
				uInner: u(new THREE.Vector2(...this.inner(pick))),
				uRise: u(0.01),
				uRays: u(40),
				uBounces: u(6),
			},
		})
		this.heights(pick)
		this.layers()
		this.vias()
		const laminate = pick.find(p => p.mat === M.laminate)?.mesh.material as any,
			tu = this.trace.uniforms
		this.solid = new THREE.Mesh(
			shape,
			new THREE.ShaderMaterial({
				...MADE.solid,
				uniforms: {
					...this.lit,
					tNormal: tu.tNormal!,
					tColor: tu.tColor!,
					tUnder: u(this.whole?.under.texture ?? null),
					uHeightAt: tu.uHeightAt!,
					uInner: tu.uInner!,
					uBoardCopper: tu.uBoardCopper!,
					uMaskOpacity: tu.uMaskOpacity!,
					uTexture: tu.uTexture!,
					uWeave: tu.uWeave!,
					uAlongY: tu.uAlongY!,
					tCuA: tu.tCuA!,
					tCuB: tu.tCuB!,
					tPly: tu.tPly!,
					uFour: tu.uFour!,
					uFinish: tu.uFinish!,
					uVia: tu.uVia!,
					uInkTop: tu.uInkTop!,
					uInkLow: tu.uInkLow!,
					tPads: tu.tPads!,
					tNearPads: tu.tNearPads!,
					tNearHeight: tu.tNearHeight!,
					tNearUnder: u(null),
					uNearAt: tu.uNearAt!,
					tVia: tu.tVia!,
					uViaAt: tu.uViaAt!,
					uCu: tu.uCu!,
					uCuN: tu.uCuN!,
					uPlyAt: tu.uPlyAt!,
					uCuAt: tu.uCuAt!,
					uGold: tu.uGold!,
					uUp: tu.uUp!,
					uRise: tu.uRise!,
					tHeight: tu.tHeight!,
					uNear: u(0.1),
					uLaminate: u(laminate?.color.clone() ?? new THREE.Color(0.78, 0.76, 0.51)),
				},
			}),
		)
		this.solid.frustumCulled = false
		this.solidScene.add(this.solid)
		this.drawAs = [this.solid.material as THREE.ShaderMaterial, new THREE.ShaderMaterial({ ...MADE.face })]
		this.drawAs[1]!.uniforms = this.drawAs[0]!.uniforms
		this.join = new THREE.ShaderMaterial({
			...MADE.join,
			uniforms: {
				...this.lit,
				tSum: u(null),
				tNormal: u(null),
				tMoment: u(null),
				dAlbedo: u(this.drawn[0].texture),
				dNormal: u(this.drawn[1].texture),
				uView: tu.uView!,
				uUnproject: tu.uUnproject!,
				uFloor: tu.uFloor!,
				uUp: tu.uUp!,
				uExposure: u(1.06),
				uFilm: u(0.15),
				uSeed: u(0),
			},
		})
		this.shown = new THREE.ShaderMaterial({ ...MADE.shown, uniforms: { tSum: u(null), tAlbedo: u(null), uExposure: u(1.06), uFilm: u(0.15), uSeed: u(0) } })
		this.clean = new THREE.ShaderMaterial({
			...MADE.clean,
			uniforms: { tLight: u(null), tAlbedo: u(null), tNormal: u(null), tMoment: u(null), tSeen: u(null), uStep: u(0), uFrames: u(1) },
		})
		const many = () =>
			new THREE.WebGLRenderTarget(1, 1, { count: 4, type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })
		this.kept = [many(), many()]
		this.carry = new THREE.ShaderMaterial({
			...MADE.carry,
			uniforms: Object.fromEntries(
				[
					"tLight",
					"tAlbedo",
					"tNormal",
					"tMoment",
					"oLight",
					"oAlbedo",
					"oNormal",
					"oMoment",
					"uView",
					"uUnproject",
					"oUnproject",
					"oClip",
					"oView",
					"uAny",
				].map(k => [k, u(null)]),
			),
		})
		this.work = [0, 1].map(
			() => new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }),
		)
		this.sum = new THREE.WebGLRenderTarget(1, 1, {
			count: 4,
			type: THREE.FloatType,
			depthBuffer: false,
			minFilter: THREE.NearestFilter,
			magFilter: THREE.NearestFilter,
		})
		this.packed = TARGET.packed()
		this.more = [this.packed]
		this.add = new THREE.ShaderMaterial({ ...MADE.add, uniforms: { tPacked: u(this.packed.texture) } })
		this.mean = new THREE.ShaderMaterial({
			...MADE.mean,
			uniforms: Object.fromEntries(["Light", "Albedo", "Normal", "Moment"].map((k, i) => ["t" + k, u(this.sum.textures[i])])),
		})
		this.detail = new THREE.ShaderMaterial({ ...MADE.detail })
		this.hit = new THREE.ShaderMaterial({ ...MADE.hit })
		this.hit.uniforms = this.detail.uniforms = this.trace.uniforms
		this.back = new THREE.Points(
			new THREE.BufferGeometry(),
			new THREE.ShaderMaterial({ ...MADE.back, uniforms: { tPacked: u(null), tList: tu.tList!, uSize: tu.uSize! } }),
		)
		this.back.frustumCulled = false
		this.backScene.add(this.back)
		this.busy = new THREE.ShaderMaterial({
			...MADE.busy,
			uniforms: { tLight: u(null), tNormal: u(null), tBefore: u(this.before.texture), tAlbedo: u(null), uFlat: u(FLAT), uEnough: u(ENOUGH) },
		})
		this.copy = new THREE.ShaderMaterial({ ...MADE.copy, uniforms: { t: u(null) } })
		e.renderer.extensions.get("EXT_float_blend")
		this.quad.frustumCulled = false
		this.scene.add(this.quad)
		this.quad.material = this.trace
		void (ahead ?? Promise.resolve())
			.then(() => programsOf(e.renderer))
			.then(
				() => {
					shaderThere()
				},
				err => {
					console.error(err)
					shaderThere()
				},
			)
	}

	// The inner faces of the two masks
	private inner(pick: { mesh: THREE.Mesh; mat: number; layer: string }[]): [number, number] {
		const z = (l: string, k: "min" | "max") => {
			const m = pick.find(p => p.mat === M.mask && p.layer === l)?.mesh
			return m ? m.geometry.boundingBox!.clone().applyMatrix4(m.matrixWorld)[k].z : k === "min" ? this.faces.high : this.faces.low
		}
		return [z("TOPSOLDER", "min"), z("BOTTOMSOLDER", "max")]
	}

	// How high the masks lie: the outer copper from above, its edges softened as the lacquer softens them
	private heights(pick: { mesh: THREE.Mesh; mat: number; layer: string }[]) {
		const box = new THREE.Box3()
		for (const { mesh, mat } of pick) if (mat === M.copper) box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld))
		if (box.isEmpty()) return
		const flat = (of: (mat: number, layer: string) => [THREE.Color, minus?: boolean] | null) => {
			const scene = new THREE.Scene()
			for (const { mesh, mat, layer } of pick) {
				const c = of(mat, layer)
				if (!c) continue
				const m = new THREE.MeshBasicMaterial({
						side: THREE.DoubleSide,
						depthTest: false,
						depthWrite: false,
						blending: THREE.CustomBlending,
						blendEquation: c[1] ? THREE.ReverseSubtractEquation : THREE.MaxEquation,
						blendSrc: THREE.OneFactor,
						blendDst: THREE.OneFactor,
					}),
					copy = new THREE.Mesh(mesh.geometry, m)
				m.color.copy(c[0])
				copy.renderOrder = c[1] ? 1 : 0
				copy.matrixAutoUpdate = false
				copy.matrix.copy(mesh.matrixWorld)
				copy.frustumCulled = false
				scene.add(copy)
			}
			return scene
		}
		const side = (layer: string) => new THREE.Color().setRGB(layer.startsWith("TOP") ? 1 : 0, layer.startsWith("TOP") ? 0 : 1, 0)
		this.flat = {
			copper: flat((mat, layer) => (mat === M.copper ? [side(layer)] : null)),
			under: flat((mat, layer) =>
				mat === M.copper ? [side(layer)] : mat === M.laminate && layer === "SURFACE-TOP" ? [new THREE.Color().setRGB(0, 0, 1)] : null,
			),
			bare: flat((mat, layer) => (mat === M.copper ? [side(layer)] : mat === M.mask ? [side(layer), true] : null)),
		}
		box.expandByScalar(0.5)
		const at = new THREE.Vector4(box.min.x, box.min.y, box.max.x - box.min.x, box.max.y - box.min.y),
			px = 4096 / Math.max(at.z, at.w),
			u = this.trace.uniforms
		this.whole = {
			px,
			under: this.map(this.flat.under, at, px, 0),
			height: this.map(this.flat.copper, at, px, 0.035),
			bare: this.map(this.flat.bare, at, px, 0.09),
		}
		u.tHeight!.value = this.whole.height.texture
		u.tPads!.value = this.whole.bare.texture
		u.uHeightAt!.value.copy(at)
	}
	private flat: { copper: THREE.Scene; under: THREE.Scene; bare: THREE.Scene } | null = null
	private whole: { px: number; under: THREE.WebGLRenderTarget; height: THREE.WebGLRenderTarget; bare: THREE.WebGLRenderTarget } | null = null
	private near: { under?: THREE.WebGLRenderTarget; height?: THREE.WebGLRenderTarget; bare?: THREE.WebGLRenderTarget } = {}
	private soft: { pass: THREE.ShaderMaterial; scene: THREE.Scene; half: THREE.WebGLRenderTarget } | null = null
	// One of those flat drawings of a part of the board (at: its corner and size, mm), at so many pixels a mm, softened by so many mm
	private map(scene: THREE.Scene, at: THREE.Vector4, px: number, soft: number, into?: THREE.WebGLRenderTarget, samples = 0) {
		const r = this.e.renderer as THREE.WebGLRenderer,
			w = Math.max(1, Math.round(at.z * px)),
			h = Math.max(1, Math.round(at.w * px)),
			was = r.getClearColor(new THREE.Color()),
			wasA = r.getClearAlpha(),
			before = r.getRenderTarget(),
			{ autoClear } = r
		const t =
				into ?? new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, samples, ...(soft ? { format: THREE.RGFormat, type: THREE.HalfFloatType } : {}) }),
			cam = new THREE.OrthographicCamera(at.x, at.x + at.z, at.y + at.w, at.y, 0, 100)
		cam.position.z = 50
		t.setSize(w, h)
		r.autoClear = true
		r.setClearColor(0, 1)
		r.setRenderTarget(t)
		r.render(scene, cam)
		if (soft) {
			if (!this.soft) {
				const pass = new THREE.ShaderMaterial({
					glslVersion: THREE.GLSL3,
					vertexShader: VERT,
					depthTest: false,
					depthWrite: false,
					uniforms: { t: { value: null }, by: { value: new THREE.Vector2() }, sigma: { value: 1 }, taps: { value: 9 } },
					fragmentShader:
						"precision highp float; uniform sampler2D t; uniform vec2 by; uniform float sigma; uniform int taps; in vec2 vUv; out vec4 c; void main() { vec4 s = vec4(0.0); float w = 0.0; for (int i = -taps; i <= taps; i++) { float k = exp(-0.5 * float(i * i) / sigma / sigma); s += k * textureLod(t, vUv + by * float(i), 0.0); w += k; } c = s / w; }",
				})
				const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), pass),
					flat = new THREE.Scene()
				quad.frustumCulled = false
				flat.add(quad)
				this.soft = { pass, scene: flat, half: new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, format: THREE.RGFormat, type: THREE.HalfFloatType }) }
			}
			const { pass, scene: flat, half } = this.soft,
				u = pass.uniforms,
				sigma = Math.max(0.6, soft * px)
			half.setSize(w, h)
			u.sigma!.value = sigma
			u.taps!.value = Math.ceil(3 * sigma)
			u.t!.value = t.texture
			u.by!.value.set(1 / w, 0)
			r.setRenderTarget(half)
			r.render(flat, cam)
			u.t!.value = half.texture
			u.by!.value.set(0, 1 / h)
			r.setRenderTarget(t)
			r.render(flat, cam)
		}
		r.setRenderTarget(before)
		r.setClearColor(was, wasA)
		r.autoClear = autoClear
		return t
	}
	// The part of the board in view, drawn as finely as the screen can show it. Kept until the view leaves it or has come much closer.
	private look() {
		const { whole, flat } = this,
			u = this.trace.uniforms,
			at = u.uNearAt!.value as THREE.Vector4,
			all = u.uHeightAt!.value as THREE.Vector4
		if (!whole || !flat) return
		const c = this.part?.camera ?? this.e.camera,
			z = u.uUp!.value > 0 ? u.uInner!.value.x : u.uInner!.value.y,
			hits: { x: number; y: number; far: number }[] = [],
			o = new THREE.Vector3(),
			d = new THREE.Vector3()
		let least = Infinity
		for (let i = 0; i < 81; i++) {
			const x = (i % 9) / 4 - 1,
				y = Math.floor(i / 9) / 4 - 1
			o.set(x, y, -1).unproject(c)
			d.set(x, y, 1).unproject(c).sub(o).normalize()
			const t = (z - o.z) / d.z
			if (t > 0 && Number.isFinite(t)) {
				hits.push({ x: o.x + d.x * t, y: o.y + d.y * t, far: t })
				least = Math.min(least, t)
			}
		}
		let x0 = Infinity,
			x1 = -Infinity,
			y0 = Infinity,
			y1 = -Infinity
		for (const h of hits)
			if (c.isOrthographicCamera || h.far < 2.5 * least + 0.2) {
				x0 = Math.min(x0, h.x)
				x1 = Math.max(x1, h.x)
				y0 = Math.min(y0, h.y)
				y1 = Math.max(y1, h.y)
			} // (seen at a slant, what is far off needs no more than the board's own maps)
		x0 = Math.max(x0, all.x)
		y0 = Math.max(y0, all.y)
		x1 = Math.min(x1, all.x + all.z)
		y1 = Math.min(y1, all.y + all.w)
		const need = Math.max(x1 - x0, y1 - y0)
		if (!(x1 > x0 && y1 > y0)) return
		const screen = this.e.renderer.getDrawingBufferSize(new THREE.Vector2()),
			size = Math.min(4096, Math.ceil((1.6 * Math.max(screen.x, screen.y)) / 256) * 256)
		if (size / (need * 1.3) < 1.3 * whole.px) {
			at.z = at.w = 0
			return
		} // the board's own do
		if (at.z > 0 && x0 >= at.x && y0 >= at.y && x1 <= at.x + at.z && y1 <= at.y + at.w && at.z < 2.4 * need) return
		const wide = need * 1.3,
			px = size / wide
		at.set((x0 + x1 - wide) / 2, (y0 + y1 - wide) / 2, wide, wide)
		// (what is softened has no finer detail than its softness: more pixels than these would show nothing more)
		const n = this.near
		n.under = this.map(flat.under, at, px, 0, n.under, size <= 2560 ? 4 : 0)
		n.height = this.map(flat.copper, at, Math.min(px, 230, 2048 / wide), 0.035, n.height)
		n.bare = this.map(flat.bare, at, Math.min(px, 90, 1024 / wide), 0.09, n.bare)
		u.tNearHeight!.value = n.height.texture
		u.tNearPads!.value = n.bare.texture
		this.drawAs[0]!.uniforms.tNearUnder!.value = n.under.texture
	}
	// What the board's side shows of its inside: every copper layer from above, and the glass layers between them (about 0.19 mm each)
	private layers() {
		const r = this.e.renderer as THREE.WebGLRenderer,
			by = new Map<string, { z: number; meshes: THREE.Mesh[] }>(),
			u = this.trace.uniforms,
			inner = u.uInner!.value as THREE.Vector2,
			at = u.uHeightAt!.value as THREE.Vector4
		this.e.world.traverse((o: any) => {
			if (!o.isMesh || o.userData.role !== "copper" || !o.geometry?.attributes?.position) return
			if (!o.geometry.boundingBox) o.geometry.computeBoundingBox()
			const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld),
				l = by.get(o.userData.layer) ?? { z: 0, meshes: [] }
			l.z = (b.min.z + b.max.z) / 2
			l.meshes.push(o)
			by.set(o.userData.layer, l)
		})
		const all = [...by.values()].sort((a, b) => b.z - a.z),
			slot = (i: number) => (all.length <= 8 ? i : Math.floor((i * 8) / all.length)),
			n = Math.min(all.length, 8),
			zs = new Array(8).fill(0)
		all.forEach((l, i) => {
			zs[slot(i)] = l.z
		})
		if (at.z > 0) {
			const px = 2048 / Math.max(at.z, at.w),
				cam = new THREE.OrthographicCamera(at.x, at.x + at.z, at.y + at.w, at.y, 0, 100)
			cam.position.z = 50
			const was = r.getClearColor(new THREE.Color()),
				wasA = r.getClearAlpha(),
				before = r.getRenderTarget(),
				{ autoClear } = r
			r.autoClear = true
			r.setClearColor(0, 0)
			this.copper = [0, 1].map(half => {
				const t = new THREE.WebGLRenderTarget(Math.max(1, Math.round(at.z * px)), Math.max(1, Math.round(at.w * px)), { depthBuffer: false }),
					scene = new THREE.Scene(),
					own: THREE.Material[] = []
				all.forEach((l, i) => {
					const k = slot(i)
					if (k >> 2 !== half) return
					const c = new THREE.Vector4()
					c.setComponent(k & 3, 1)
					const m = new THREE.ShaderMaterial({
						glslVersion: THREE.GLSL3,
						uniforms: { c: { value: c } },
						vertexShader: "void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
						fragmentShader: "precision highp float; uniform vec4 c; out vec4 o; void main() { o = c; }",
						side: THREE.DoubleSide,
						depthTest: false,
						depthWrite: false,
						transparent: true,
						blending: THREE.CustomBlending,
						blendEquation: THREE.MaxEquation,
						blendSrc: THREE.OneFactor,
						blendDst: THREE.OneFactor,
					})
					own.push(m)
					for (const mesh of l.meshes) {
						const copy = new THREE.Mesh(mesh.geometry, m)
						copy.matrixAutoUpdate = false
						copy.matrix.copy(mesh.matrixWorld)
						copy.frustumCulled = false
						scene.add(copy)
					}
				})
				r.setRenderTarget(t)
				r.render(scene, cam)
				for (const m of own) m.dispose()
				return t
			})
			r.setRenderTarget(before)
			r.setClearColor(was, wasA)
			r.autoClear = autoClear
		}
		const cuts = [inner.x, ...all.map(l => l.z).filter(z => z < inner.x - 0.06 && z > inner.y + 0.06), inner.y],
			N = 1024,
			d = new Float32Array(N * 4),
			low = inner.y,
			tall = Math.max(inner.x - inner.y, 0.01)
		let seed = 1
		const chance = () => {
			seed = (seed * 48271) % 2147483647
			return seed / 2147483647
		}
		for (let i = 0; i < 5; i++) chance()
		for (let i = 0; i + 1 < cuts.length; i++) {
			const hi = cuts[i]!,
				lo = cuts[i + 1]!,
				plies = Math.max(1, Math.round((hi - lo) / 0.19)),
				h = (hi - lo) / plies
			for (let k = 0; k < plies; k++) {
				const top = hi - k * h,
					a = chance(),
					b = chance()
				for (let j = Math.max(0, Math.floor(((top - h - low) / tall) * N)); j < Math.min(N, Math.ceil(((top - low) / tall) * N)); j++)
					d.set([top - h / 2, h, a, b], j * 4)
			}
		}
		const ply = new THREE.DataTexture(d, N, 1, THREE.RGBAFormat, THREE.FloatType)
		ply.needsUpdate = true
		u.tCuA!.value = this.copper[0]?.texture ?? null
		u.tCuB!.value = this.copper[1]?.texture ?? null
		u.uCu!.value = zs
		u.uCuN!.value = at.z > 0 ? n : 0
		u.uCuAt!.value.copy(at)
		u.tPly!.value = ply
		u.uPlyAt!.value.set(low, tall, N, 0)
	}
	closeVias(n: number) {
		const u = this.trace.uniforms
		u.uVia!.value = n
		u.uFill!.value.set(...((n === 2 || !this.fills[1] ? [1e30, 1e30] : [(n ? this.fills[2] : this.fills[0]) - 0.5, this.fills[1] - 0.5]) as [number, number]))
	}
	finish(n: number) {
		this.trace.uniforms.uFinish!.value = n
	}
	// Where the covered vias are: at each place, the nearest one within reach of its dip
	private vias() {
		const u = this.trace.uniforms,
			at = u.uHeightAt!.value as THREE.Vector4,
			all = new Map<string, { x: number; y: number; r: number; sides: number }>(),
			v = new THREE.Vector3()
		if (at.z <= 0) return
		for (const h of tentedHoles(this.e)) {
			v.set(h.x, h.y, 0).applyMatrix4(this.e.world.matrixWorld)
			const k = v.x.toFixed(3) + "," + v.y.toFixed(3),
				side = h.mask.userData.layer === "TOPSOLDER" ? 1 : 2,
				o = all.get(k)
			if (o) o.sides |= side
			else all.set(k, { x: v.x, y: v.y, r: h.r, sides: side })
		}
		for (const o of this.e.scene.objects)
			if (o.kind === "via")
				for (const h of o.holes)
					if (h.t === "circle" && h.r > 0) {
						v.set((h.x - this.e.frame.cx) * MM, (h.y - this.e.frame.cy) * MM, 0).applyMatrix4(this.e.world.matrixWorld)
						const k = v.x.toFixed(3) + "," + v.y.toFixed(3)
						if (!all.has(k)) all.set(k, { x: v.x, y: v.y, r: h.r * MM, sides: 0 })
					} // (an open one: only its cap)
		const px = Math.min(2048 / Math.max(at.z, at.w), 16),
			w = Math.ceil(at.z * px),
			h = Math.ceil(at.w * px),
			d = new Float32Array(w * h * 4),
			best = new Float32Array(w * h).fill(1e9)
		const list = [...all.values()],
			half = list.map(o => {
				let g = 1.2
				for (const q of list) if (q !== o) g = Math.min(g, Math.hypot(q.x - o.x, q.y - o.y) - o.r - q.r)
				return Math.max(0.02, g / 2)
			}) // (its dip is gone before the next one's begins)
		for (const [n, o] of list.entries()) {
			const cx = ((o.x - at.x) / at.z) * w,
				cy = ((o.y - at.y) / at.w) * h,
				reach = (o.r + 0.6) * px
			for (let y = Math.max(0, Math.floor(cy - reach)); y <= Math.min(h - 1, cy + reach); y++)
				for (let x = Math.max(0, Math.floor(cx - reach)); x <= Math.min(w - 1, cx + reach); x++) {
					const far = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - o.r * px,
						i = y * w + x
					if (far < best[i]! && far < reach) {
						best[i] = far
						d.set([o.x, o.y, o.r, o.sides + 4 * (this.inOpening.get(o.x.toFixed(3) + "," + o.y.toFixed(3)) ?? 0) + 16 * Math.round(half[n]! * 1000)], i * 4)
					}
				}
		}
		const t = new THREE.DataTexture(d, w, h, THREE.RGBAFormat, THREE.FloatType)
		t.needsUpdate = true
		u.tVia!.value = t
		u.uViaAt!.value.copy(at)
	}
	private copper: THREE.WebGLRenderTarget[] = []

	dispose() {
		this.gone = true
		for (const t of this.copper) t.dispose()
		for (const t of [this.whole?.under, this.whole?.height, this.whole?.bare, this.near.under, this.near.height, this.near.bare, this.soft?.half]) t?.dispose()
		this.soft?.pass.dispose()
		this.soft?.scene.traverse(o => (o as THREE.Mesh).geometry?.dispose())
		for (const f of Object.values(this.flat ?? {})) f.traverse(o => ((o as THREE.Mesh).material as THREE.Material | undefined)?.dispose())
		;(this.trace.uniforms.tPly!.value as THREE.Texture | null)?.dispose()
		;(this.trace.uniforms.tVia!.value as THREE.Texture | null)?.dispose()
		for (const t of this.drawn) t.dispose()
		this.drawAs[1]!.dispose()
		this.solid.material = this.drawAs[0]!
		this.solid.geometry.dispose()
		;(this.solid.material as THREE.Material).dispose()
		this.join.dispose()
		this.carry.dispose()
		for (const t of this.kept) t.dispose()
		const u = this.trace.uniforms as any
		u.tNodes.value?.dispose()
		u.tTris.value?.dispose()
		for (const t of this.work) t.dispose()
		this.clean.dispose()
		u.tNormal.value.dispose()
		u.tColor.value.dispose()
		this.sum.dispose()
		this.mask.dispose()
		this.mean.dispose()
		this.busy.dispose()
		this.copy.dispose()
		this.list.dispose()
		;(this.back.material as THREE.Material).dispose()
		this.back.geometry.dispose()
		this.before.dispose()
		for (const t of [...this.more, ...this.details]) t.dispose()
		this.detail.dispose()
		this.hit.dispose()
		this.hits.dispose()
		this.add.dispose()
		this.trace.dispose()
		this.shown.dispose()
		this.quad.geometry.dispose()
	}

	// Start again from the engine's camera
	restart(focus?: number, lens?: number, scale = 1) {
		const { e, part } = this,
			s = part?.size.clone() ?? e.renderer.getDrawingBufferSize(new THREE.Vector2()).multiplyScalar(scale).floor(),
			u = this.trace.uniforms,
			c = part?.camera ?? e.camera,
			tall = part?.tall ?? s.y
		c.updateMatrixWorld()
		for (const t of [this.sum, ...this.work]) t.setSize(s.x, s.y)
		u.uFrame!.value = 0
		u.uPixelSize!.value = c.isOrthographicCamera ? (c.top - c.bottom) / c.zoom / tall : (-2 * Math.tan((c.fov * Math.PI) / 360)) / tall / (c.zoom || 1) // (below 0: for every mm away)
		u.uSize!.value.copy(s)
		u.uView!.value.copy(c.matrixWorld)
		u.uUnproject!.value.copy(c.projectionMatrixInverse)
		const up = c.position.z >= (u.uInner!.value.x + u.uInner!.value.y) / 2 ? 1 : -1
		u.uUp!.value = up
		u.uFloor!.value = up > 0 ? this.faces.low - 0.02 : this.faces.high + 0.02
		this.look()
		if (focus !== undefined) u.uFocus!.value = focus
		if (lens !== undefined) u.uLens!.value = lens
		this.frames = 0
		this.picked = this.looked = false
		this.share = 1
		u.uPick!.value = false
	}
	// What the lamps are drawn round: the board and its parts as the picture has them, the side it lies on, the table's height
	get stand() {
		const u = this.trace.uniforms
		return { solid: this.solid.geometry, up: u.uUp!.value as number, floor: u.uFloor!.value as number }
	}
	picked = false
	share = 1 // of the pixels, those not clean yet
	// Which pixels are worth more passes (from the second look on only they get them); -> their share
	pick(enough = ENOUGH) {
		const r = this.e.renderer as THREE.WebGLRenderer,
			{ autoClear } = r,
			u = this.busy.uniforms,
			m = this.average(),
			w = m.width,
			h = m.height,
			draw = (mat: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget) => {
				this.quad.material = mat
				r.setRenderTarget(to)
				r.render(this.scene, this.e.camera)
			}
		r.autoClear = false
		if (this.looked) {
			this.mask.setSize(w, h)
			u.uEnough!.value = enough
			u.tLight!.value = m.textures[0]
			u.tNormal!.value = m.textures[2]
			u.tAlbedo!.value = m.textures[1]
			draw(this.busy, this.mask)
			const px = new Uint32Array(w * h)
			r.readRenderTargetPixels(this.mask, 0, 0, w, h, new Uint8Array(px.buffer))
			let n = 0
			for (let i = 0; i < px.length; i++) if (px[i]) n++
			const tall = Math.max(8, Math.ceil(n / 64 / (PACK / 8)) * 8),
				to = new Uint16Array(PACK * tall * 2).fill(65535)
			let k = 0
			for (let by = 0; by < h; by += 8)
				for (let bx = 0; bx < w; bx += 8)
					for (let y = by; y < Math.min(h, by + 8); y++)
						for (let x = bx; x < Math.min(w, bx + 8); x++)
							if (px[y * w + x]) {
								const b = k >> 6,
									o = (((b >> 7) * 8 + ((k >> 3) & 7)) * PACK + (b & 127) * 8 + (k & 7)) * 2
								to[o] = x
								to[o + 1] = y
								k++
							}
			this.list.dispose()
			this.trace.uniforms.tList!.value = this.list = listed(to, PACK, tall)
			this.back.geometry.setDrawRange(0, n)
			this.trace.uniforms.uPick!.value = this.picked = true
			this.share = n / px.length
		} else this.before.setSize(w, h)
		this.copy.uniforms.t!.value = m.textures[0]
		draw(this.copy, this.before)
		this.looked = true
		r.setRenderTarget(null)
		r.autoClear = autoClear
		return this.share
	}
	private looked = false
	private average() {
		// (into the one of the two the next turning frame writes anew)
		const r = this.e.renderer as THREE.WebGLRenderer,
			to = this.kept[1]!
		to.setSize(this.sum.width, this.sum.height)
		this.quad.material = this.mean
		r.setRenderTarget(to)
		r.render(this.scene, this.e.camera)
		return to
	}

	// So many passes: each traced to a picture of its own, then all added (the graphics card works on them side by side, which counts once few pixels are left)
	step(many = 1) {
		const { e } = this,
			r = e.renderer as THREE.WebGLRenderer,
			{ autoClear } = r
		r.autoClear = false
		for (let i = 0; i < many; i++) {
			const to = (this.more[i] ??= TARGET.packed()),
				near = (this.details[i] ??= TARGET.packed()),
				w = this.picked ? PACK : this.sum.width,
				h = this.picked ? this.list.image.height : this.sum.height
			for (const t of [to, near, this.hits]) t.setSize(w, h) // (does nothing if it is so)
			this.trace.uniforms.uFrame!.value = this.frames + i
			this.trace.uniforms.uTurn!.value = this.turning ? ++this.turns : 0
			this.quad.material = this.hit
			r.setRenderTarget(this.hits)
			r.render(this.scene, e.camera)
			this.trace.uniforms.tHit!.value = this.hits.texture
			this.quad.material = this.detail
			r.setRenderTarget(near)
			r.render(this.scene, e.camera)
			this.trace.uniforms.tDetail!.value = near.texture
			this.quad.material = this.trace
			r.setRenderTarget(to)
			r.render(this.scene, e.camera)
		}
		this.quad.material = this.add
		r.setRenderTarget(this.sum)
		if (!this.frames) {
			const was = r.getClearColor(new THREE.Color()),
				a = r.getClearAlpha()
			r.setClearColor(0, 0)
			r.clear(true, false, false)
			r.setClearColor(was, a)
		}
		for (let i = 0; i < many; i++) {
			;(this.picked ? (this.back.material as THREE.ShaderMaterial) : this.add).uniforms.tPacked!.value = this.more[i]!.texture
			r.render(this.picked ? this.backScene : this.scene, e.camera)
		}
		r.setRenderTarget(null)
		r.autoClear = autoClear
		this.frames += many
	}
	private readonly more: THREE.WebGLRenderTarget[]

	private draw(camera: THREE.Camera) {
		this.drawn.forEach((t, i) => {
			this.solid.material = this.drawAs[i]!
			this.e.renderer.setRenderTarget(t)
			this.e.renderer.render(this.solidScene, camera)
		})
	}
	turning = false
	// One frame of a turn: a pass at this scale, over what the frames before it found
	turn(scale: number, passes = 1) {
		const { e } = this,
			r = e.renderer as THREE.WebGLRenderer,
			c = e.camera,
			m = this.carry.uniforms
		this.restart(undefined, undefined, scale)
		this.turning = true
		this.trace.uniforms.uPlain!.value = true
		for (let i = 0; i < passes; i++) this.step()
		this.turning = false
		this.trace.uniforms.uPlain!.value = false
		const now = {
				view: c.matrixWorld.clone(),
				un: c.projectionMatrixInverse.clone(),
				clip: new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse),
			},
			[old, into] = this.kept as [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget]
		into.setSize(this.sum.width, this.sum.height)
		;["Light", "Albedo", "Normal", "Moment"].forEach((k, i) => {
			m["t" + k]!.value = this.sum.textures[i]
			m["o" + k]!.value = old.textures[i]
		})
		const was = this.last ?? now
		m.uView!.value = now.view
		m.uUnproject!.value = now.un
		m.oUnproject!.value = was.un
		m.oClip!.value = was.clip
		m.oView!.value = was.view
		m.uAny!.value = this.last !== null
		this.quad.material = this.carry
		r.setRenderTarget(into)
		r.render(this.scene, c)
		this.last = now
		this.kept.reverse()
		this.show(false, into)
	}
	private lamps = lights()
	private lit = Object.fromEntries(Object.entries(this.lamps).map(([k, value]) => [k, { value }])) as Record<string, THREE.IUniform> // (one set, read by every program)
	light(l: Light) {
		setLights(this.lamps, l)
	}
	bright(stops: number) {
		this.shown.uniforms.uExposure!.value = this.join.uniforms.uExposure!.value = 1.06 * 2 ** stops
	}
	grain(texture: number, film: number, weave = 0, alongY = false) {
		this.trace.uniforms.uAlongY!.value = alongY
		this.trace.uniforms.uWeave!.value = weave
		this.trace.uniforms.uTexture!.value = texture
		this.shown.uniforms.uFilm!.value = this.join.uniforms.uFilm!.value = film
	}
	forget() {
		this.last = null
	}

	// The view as it is now, traced anew at this width, a tile at a time (each with a margin for the denoiser, cut off
	// again). told: how far it is, 0..1; false from it stops. Nothing else may draw with this tracer meanwhile.
	private part: { camera: any; size: THREE.Vector2; tall: number; into: THREE.WebGLRenderTarget } | null = null
	async snapshot(width: number, passes: number, told: (done: number) => boolean): Promise<HTMLCanvasElement | null> {
		const r = this.e.renderer as THREE.WebGLRenderer,
			gl = r.getContext(),
			seen = r.getDrawingBufferSize(new THREE.Vector2()),
			height = Math.round((width * seen.y) / seen.x),
			EDGE = 64,
			TILE = 1408,
			cols = Math.ceil(width / TILE),
			rows = Math.ceil(height / TILE),
			u = this.trace.uniforms
		const page = document.createElement("canvas")
		page.width = width
		page.height = height
		const g = page.getContext("2d")!,
			camera = this.e.camera.clone(),
			into = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false }),
			breathe = () => new Promise(done => setTimeout(done))
		try {
			for (let k = 0; k < cols * rows; k++) {
				const col = k % cols,
					row = Math.floor(k / cols),
					x0 = Math.floor((width * col) / cols),
					x1 = Math.floor((width * (col + 1)) / cols),
					y0 = Math.floor((height * row) / rows),
					y1 = Math.floor((height * (row + 1)) / rows)
				const x = Math.max(0, x0 - EDGE),
					y = Math.max(0, y0 - EDGE),
					w = Math.min(width, x1 + EDGE) - x,
					h = Math.min(height, y1 + EDGE) - y
				camera.setViewOffset(width, height, x, y, w, h)
				camera.updateProjectionMatrix()
				into.setSize(w, h)
				this.part = { camera, size: new THREE.Vector2(w, h), tall: height, into }
				u.uPart!.value.set((height - y - h) / height, h / height)
				;(u.uNearAt!.value as THREE.Vector4).set(0, 0, 0, 0)
				this.restart() // (the board's detail drawn for this tile)
				for (let i = 0; i < passes; i++) {
					this.step()
					if (i % 2 === 0 && i + 1 < passes) continue
					gl.bindFramebuffer(gl.FRAMEBUFFER, null)
					gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
					await breathe()
					if (this.gone || !told((k + (i + 1) / passes) / cols / rows)) return null
				}
				this.show()
				const wide = x1 - x0,
					high = y1 - y0,
					px = new Uint8Array(wide * high * 4),
					img = new ImageData(wide, high)
				r.readRenderTargetPixels(into, x0 - x, y + h - y1, wide, high, px)
				for (let j = 0; j < high; j++) img.data.set(px.subarray((high - 1 - j) * wide * 4, (high - j) * wide * 4), j * wide * 4)
				g.putImageData(img, x0, y0)
			}
			return page
		} finally {
			this.part = null
			into.dispose()
			u.uPart!.value.set(0, 1)
			;(u.uNearAt!.value as THREE.Vector4).set(0, 0, 0, 0)
			r.resetState()
			this.last = null
			this.frames = 0
		}
	}

	show(raw = false, from?: THREE.WebGLRenderTarget) {
		const r = this.e.renderer as THREE.WebGLRenderer
		const [light, albedo, normal, moment] = (from ?? this.average()).textures as THREE.Texture[],
			c = this.clean.uniforms
		c.tAlbedo!.value = albedo
		c.tNormal!.value = normal
		c.tMoment!.value = moment
		c.uFrames!.value = from ? 0 : this.frames
		c.tLight!.value = light
		c.tSeen!.value = light
		this.quad.material = this.clean
		;[0, ...(raw ? [] : [1, 2, 4, 8, 16])].forEach((step, i) => {
			c.uStep!.value = step
			r.setRenderTarget(this.work[i % 2]!)
			r.render(this.scene, this.e.camera)
			c.tLight!.value = this.work[i % 2]!.texture
		})
		if (from) {
			const cam = this.e.camera,
				full = r.getDrawingBufferSize(new THREE.Vector2()),
				was = r.getClearColor(new THREE.Color()),
				wasA = r.getClearAlpha(),
				{ autoClear } = r,
				j = this.join.uniforms
			for (const t of this.drawn) t.setSize(full.x, full.y)
			this.drawAs[0]!.uniforms.uNear!.value = cam.near
			r.autoClear = true
			r.setClearColor(0, 0)
			this.draw(cam)
			r.setClearColor(was, wasA)
			r.autoClear = autoClear
			j.tSum!.value = c.tLight!.value
			j.tNormal!.value = normal
			j.tMoment!.value = moment
			j.uSeed!.value = this.turns % 64
			this.quad.material = this.join
			r.setRenderTarget(null)
			r.render(this.scene, cam)
			return
		}
		this.shown.uniforms.tSum!.value = c.tLight!.value
		this.shown.uniforms.tAlbedo!.value = albedo
		this.shown.uniforms.uSeed!.value = from ? this.turns % 64 : 0 // (alive while it turns, still at rest)
		this.quad.material = this.shown
		r.setRenderTarget(this.part?.into ?? null)
		r.render(this.scene, this.e.camera)
	}
}

// The holes of tented vias where they reach a side the mask covers (blind ones only at theirs).
function tentedHoles(e: any) {
	const out: { mask: THREE.Mesh; x: number; y: number; r: number }[] = []
	for (const [side, layer, end] of [
		["top", "TOPSOLDER", "TOP"],
		["bottom", "BOTTOMSOLDER", "BOTTOM"],
	] as const) {
		const mask = e.board.meshes.find((m: any) => m.userData.role === "mask" && m.userData.layer === layer)
		if (!mask) continue
		for (const o of e.scene.objects) {
			if (o.kind !== "via" || o.mask?.[side] !== null || (o.span && !o.span.includes(end))) continue
			for (const h of o.holes) if (h.t === "circle" && h.r > 0) out.push({ mask, x: (h.x - e.frame.cx) * MM, y: (h.y - e.frame.cy) * MM, r: h.r * MM })
		}
	}
	return out
}
