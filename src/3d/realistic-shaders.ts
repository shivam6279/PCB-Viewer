// The Realistic look's shader code (realistic.ts): fine surface textures as tilted normals, the light of
// the studio, the shadow on the floor, the backdrop, ambient occlusion and the last step onto the canvas.

import { ShaderChunk } from "three"
import type { AirUniforms } from "./open-air"

// --- shadows ------------------------------------------------------------------------------------

// A soft-edged shadow in place of three.js's own, whose samples are turned at random per pixel: here they lie
// the same way everywhere, so the shadow has no grain to flicker while the view moves. As many as the edge is wide:
// too few, and a sliver of light through a gap comes out as streaks.
const softShadow = (most: number) => /* glsl */ `
#ifdef USE_SHADOWMAP
#define SHADOW_TAPS ${most}
float softShadow(sampler2DShadow map, vec2 size, float intensity, float bias, float radius, vec4 coord) {
	vec3 at = coord.xyz / coord.w;
	at.z += bias;
	if (any(lessThan(at.xy, vec2(0.0))) || any(greaterThan(at.xy, vec2(1.0))) || at.z > 1.0) return 1.0;
	float lit = 0.0, taps = floor(clamp(1.2 * radius * radius, 8.0, float(SHADOW_TAPS)));
	for (int i = 0; i < SHADOW_TAPS; i++) {
		if (float(i) >= taps) break;
		float r = sqrt((float(i) + 0.5) / taps), a = float(i) * 2.399963;
		lit += textureLod(map, vec3(at.xy + r * radius * vec2(cos(a), sin(a)) / size, at.z), 0.0);
	}
	return mix(1.0, lit / taps, intensity);
}
#define getShadow softShadow
#endif
`

// How open the space over a surface is, and how soft each lamp's shadow there (open-air.ts), read a little off
// the surface.
export const AIR_LEVELS = 20 // of cells, one over the other, closer together near the board
const AIR = /* glsl */ `
precision highp sampler3D;
uniform sampler3D tSky;
uniform sampler3D tSoft;
uniform vec3 uAirFrom;
uniform vec4 uAirSize;
uniform float uAirUp;
varying vec3 vAirPlace;
vec3 airAt(vec3 place) {
	vec3 d = place - uAirFrom;
	float up = (d.z * uAirUp - uAirSize.w) / max(uAirSize.z - uAirSize.w, 0.01);
	return vec3(d.x * uAirUp / uAirSize.x, d.y / uAirSize.y, mix(0.5 / ${AIR_LEVELS}.0, 1.0 - 0.5 / ${AIR_LEVELS}.0, sqrt(clamp(up, 0.0, 1.0))));
}
`
const SOFTEST = "directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ]"

// --- surfaces ----------------------------------------------------------------------------------

// What a surface is made of: its texture and how it reflects.
export type Surface = "copper" | "plating" | "mask" | "silk" | "laminate" | "part" | "solder" | "plain"

const NOISE = /* glsl */ `
float texHash(vec3 p) {
	p = fract(p * vec3(0.1031, 0.1030, 0.0973));
	p += dot(p, p.yzx + 33.33);
	return fract((p.x + p.y) * p.z);
}
// Smooth noise, -1..1
float texNoise(vec3 p) {
	vec3 c = floor(p), f = p - c;
	f = f * f * (3.0 - 2.0 * f);
	vec2 o = vec2(0.0, 1.0);
	return 2.0 * mix(
		mix(mix(texHash(c), texHash(c + o.yxx), f.x), mix(texHash(c + o.xyx), texHash(c + o.yyx), f.x), f.y),
		mix(mix(texHash(c + o.xxy), texHash(c + o.yxy), f.x), mix(texHash(c + o.xyy), texHash(c + o.yyy), f.x), f.y),
		f.z) - 1.0;
}
// How much of a texture this fine (mm) shows here: none once it is too fine for the pixels, well before it
// would flicker as the view moves.
float texShown(float size) {
	return 1.0 - smoothstep(0.2, 0.45, texPixel / size);
}
vec2 texGrain(vec3 p, float size) {
	float shown = texShown(size);
	return shown <= 0.0 ? vec2(0.0) : shown * vec2(texNoise(p / size), texNoise(p.yzx / size + 17.3));
}
// Plain-woven glass cloth under the resin: rows of yarn both ways, each going over and under the other
// (the checkered part). No yarn is quite straight, as wide as the next, or lies equally near the surface all
// along: the cloth comes and goes in patches, never an even grid.
vec2 texWeave(vec2 p) {
	float shown = texShown(WEAVE);
	if (shown <= 0.0) return vec2(0.0);
	vec2 bend = vec2(texNoise(vec3(p.y * 0.3, p.x * 0.9, 3.1)), texNoise(vec3(p.x * 0.3, p.y * 0.9, 7.7)));
	vec2 yarn = (p / WEAVE + 0.3 * bend) * 6.2831853;
	float over = cos(yarn.x * 0.5) * cos(yarn.y * 0.5);
	// (each yarn's own strength, over a length of it, and the patches)
	vec2 each = 0.6 + 0.4 * vec2(texNoise(vec3(p.x / WEAVE, p.y * 0.25, 1.7)), texNoise(vec3(p.y / WEAVE, p.x * 0.25, 5.9)));
	float patch_ = smoothstep(-0.7, 0.6, texNoise(vec3(p * 0.22, 9.3)) + 0.4 * texNoise(vec3(p * 0.7, 2.9)));
	return shown * patch_ * each * vec2(sin(yarn.x) * (0.8 + 0.2 * over), sin(yarn.y) * (0.6 - 0.2 * over));
}
`

// Each surface's tilt of its normal, in the object's own axes (mm): p the place, n the normal there.
const TILT: Record<Surface, string> = {
	laminate: "return vec3(0.16 * texWeave(p.xy) + 0.05 * texGrain(p, 0.12), 0.0);",
	mask: "return vec3(MASK_WEAVE * texWeave(p.xy) + 0.007 * texGrain(p, 1.3), 0.0);",
	copper: "return vec3(0.02 * texWeave(p.xy) + 0.05 * texGrain(p, 0.09) + 0.035 * texGrain(p * vec3(1.0, 6.0, 1.0), 0.5), 0.0);",
	plating: "return vec3(0.0);",
	silk: "return vec3(0.16 * texGrain(p, 0.07), 0.0);",
	part: "vec2 g = mix(0.13, 0.02, metal) * texGrain(p, 0.05); return vec3(g, g.x - g.y);",
	solder: "vec2 g = 0.05 * texGrain(p, 0.25); return vec3(g, g.y);",
	plain: "return vec3(0.0);",
}

// What a metal part reflects, with more between dark and light than the soft studio has, and its lamps held back:
// a small flat face would burn out to plain white.
const METAL_SHINE = /* glsl */ `
	float metalLight = max(max(radiance.r, radiance.g), max(radiance.b, 0.0001));
	float metalTone = 1.2 * metalLight * metalLight / (metalLight * metalLight + 0.6);
	radiance *= mix(1.0, metalTone / metalLight, metal - metalGloss);
	reflectedLight.directSpecular *= mix(1.0, 0.4, metal - metalGloss);`

export interface SurfaceUniforms extends Partial<AirUniforms> {
	uFill: { value: number } // the studio's light from all round, on dull surfaces
	uFace: { value: number } // the height of the board's face looked at, mm
}

// A physical material's shader with this surface's texture and the studio's fill light.
export function surfaceShader(shader: { uniforms: Record<string, unknown>; vertexShader: string; fragmentShader: string }, surface: Surface, uniforms: SurfaceUniforms) {
	if (!ShaderChunk.lights_fragment_begin.includes(SOFTEST)) throw new Error("three.js names its shadow softness differently")
	Object.assign(shader.uniforms, uniforms)
	shader.vertexShader = "attribute float metal;\nvarying float vMetal;\nvarying vec3 vTexPlace;\nvarying vec3 vAirPlace;\n" + shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n\tvMetal = metal;\n\tvTexPlace = position;\n\tvAirPlace = (modelMatrix * vec4(position, 1.0)).xyz;")
	const head = `#define WEAVE 0.36
#define MASK_WEAVE 0.02
#define SHINE ${surface === "mask" ? "0.14" : "0.25"}
uniform float uFill;
uniform float uFace;
uniform mat3 normalMatrix;
varying vec3 vTexPlace;
float texPixel = 0.0;
varying float vMetal;
float metal = 0.0;
float metalGloss = 0.0;
${AIR}
${NOISE}
vec3 texTilt(vec3 p) { ${TILT[surface]} }
`
	// (metal.ts: 1 metal, a half gloss only)
	const isPart = surface === "part"
	const metal = isPart ? `
	metal = step(0.25, vMetal);
	metalGloss = metal * step(vMetal, 0.75);
	roughnessFactor = mix(roughnessFactor, 0.34, metal);
	metalnessFactor = mix(metalnessFactor, mix(0.95, 0.75, metalGloss), metal);` : ""
	// The wall of a via's hole: neither the lamps nor the studio reach into one so narrow. Light falls in at its
	// mouth and fades on the way down.
	const plating = surface === "plating" ? "\toutgoingLight = diffuseColor.rgb * mix(1.7, 0.22, smoothstep(-0.05, 0.55, abs(vTexPlace.z - uFace)));\n" : ""
	shader.fragmentShader = head + shader.fragmentShader
		.replace("#include <shadowmap_pars_fragment>", "#include <shadowmap_pars_fragment>" + softShadow(40))
		.replace("#include <metalnessmap_fragment>", `#include <metalnessmap_fragment>${metal}`)
		.replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
	texPixel = max(length(dFdx(vTexPlace)), length(dFdy(vTexPlace)));
	normal = normalize(normal + normalMatrix * texTilt(vTexPlace));`)
		.replace("#include <lights_fragment_begin>", `	vec3 airWay = inverseTransformDirection(nonPerturbedNormal, viewMatrix);
	vec3 airHere = airAt(vAirPlace + 0.3 * airWay);
	vec4 airSky = texture(tSky, airHere);
	vec4 airSoft = clamp(texture(tSoft, airHere) / airSky.g, 0.03, 1.0);
	// (a wall sees half the sky at most)
	float airOpen = min(airSky.r / airSky.g / mix(0.55, 1.0, abs(airWay.z)), 1.0);
` + ShaderChunk.lights_fragment_begin.replace(SOFTEST, "directionalLightShadow.shadowRadius * airSoft[ i ], vDirectionalShadowCoord[ i ]"))
		// (the lamps are in the studio's reflection already: their own highlights only a little)
		.replace("#include <lights_fragment_end>", "#include <lights_fragment_end>\n\treflectedLight.directSpecular *= mix(0.3, 0.7, metalnessFactor);\n\treflectedLight.directDiffuse *= mix(0.2, 1.0, airOpen);")
		// (colours reach a little below 0 on a wall seen from its edge, and have no display value there)
		.replace("#include <opaque_fragment>", plating + "\toutgoingLight = max(outgoingLight, vec3(0.0));\n#include <opaque_fragment>")
		.replace("#include <lights_fragment_maps>", `#include <lights_fragment_maps>\n\tiblIrradiance *= uFill * airOpen;\n\tradiance *= mix(SHINE, 0.9, metalnessFactor) * mix(0.25, 1.0, airOpen);${isPart ? METAL_SHINE : ""}`)
}

// --- studio, backdrop, floor ---------------------------------------------------------------------

// What shines on the board and is reflected in it, the same above and below: bright overhead, darker
// towards the horizon, four long soft lamps half-way up.
export const STUDIO = {
	vertexShader: /* glsl */ `
varying vec3 vDir;
void main() {
	vDir = position;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
	fragmentShader: /* glsl */ `
varying vec3 vDir;
void main() {
	vec3 d = normalize(vDir);
	float up = abs(d.z);
	float light = mix(0.22, 0.95, smoothstep(0.05, 0.95, up));
	vec2 side = abs(d.xy) / max(length(d.xy), 0.001);
	float lamp = smoothstep(0.46, 0.54, up) * (1.0 - smoothstep(0.68, 0.78, up));
	light += lamp * 2.4 * smoothstep(0.80, 0.97, max(side.x, side.y));
	gl_FragColor = vec4(vec3(light) * mix(vec3(0.95, 0.97, 1.04), vec3(1.0), up), 1.0);
}`,
}

// Behind everything: a soft gradient down the picture.
export const BACKDROP = {
	vertexShader: /* glsl */ `
varying float vHeight;
void main() {
	vHeight = position.y * 0.5 + 0.5;
	gl_Position = vec4(position.xy, 1.0, 1.0);
}`,
	fragmentShader: /* glsl */ `
uniform vec3 uTop;
uniform vec3 uBottom;
varying float vHeight;
void main() {
	gl_FragColor = vec4(mix(uBottom, uTop, smoothstep(0.0, 1.0, vHeight)), 1.0);
}`,
}

// The floor behind the board: nothing but the shadow on it, each lamp taking its own share.
export const FLOOR = {
	vertexShader: /* glsl */ `
#include <common>
#include <shadowmap_pars_vertex>
varying vec2 vPlace;
void main() {
	#include <beginnormal_vertex>
	#include <defaultnormal_vertex>
	#include <begin_vertex>
	#include <project_vertex>
	#include <worldpos_vertex>
	#include <shadowmap_vertex>
	vPlace = position.xy * 2.0;
}`,
	fragmentShader: /* glsl */ `
uniform float uStrength;
varying vec2 vPlace;
#include <common>
#include <packing>
#include <lights_pars_begin>
#include <shadowmap_pars_fragment>
${softShadow(24)}
void main() {
	float lit = 1.0;
	#if NUM_DIR_LIGHT_SHADOWS > 0
		lit = 0.0;
		DirectionalLightShadow lamp;
		#pragma unroll_loop_start
		for (int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++) {
			lamp = directionalLightShadows[i];
			lit += getShadow(directionalShadowMap[i], lamp.shadowMapSize, lamp.shadowIntensity, lamp.shadowBias, lamp.shadowRadius, vDirectionalShadowCoord[i]) / float(NUM_DIR_LIGHT_SHADOWS);
		}
		#pragma unroll_loop_end
	#endif
	float edge = 1.0 - smoothstep(0.75, 1.0, length(vPlace));
	gl_FragColor = vec4(0.05, 0.05, 0.09, (1.0 - lit) * uStrength * edge);
}`,
}

// --- after the scene is drawn ----------------------------------------------------------------------

export const FULLSCREEN = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = position.xy * 0.5 + 0.5;
	gl_Position = vec4(position.xy, 0.0, 1.0);
}`

// How much of the open space round each point is filled by what is near it, from the depth alone: points
// spread in a spiral over a disc round it, each counting by how far it stands above the point's surface.
export const OCCLUSION = /* glsl */ `
#define TAPS 14
uniform sampler2D tDepth;
uniform mat4 uUnproject;
uniform vec2 uSize; // of the depth, px
uniform float uReach; // mm
uniform vec2 uPxPerMm; // px (of the depth) per mm: x at depth 1, y orthographic
uniform float uTurn; // turns the spiral, another way each frame of a still picture
// The place seen at a depth pixel's own middle: between two pixels, rounding would pick one or the other row
// by row, and flat faces get lines across them.
vec3 place(vec2 uv) {
	uv = (floor(uv * uSize) + 0.5) / uSize;
	vec4 p = uUnproject * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0);
	return p.xyz / p.w;
}
void main() {
	vec2 px = 1.0 / uSize;
	vec2 at = (floor(gl_FragCoord.xy) * 2.0 + 0.5) * px; // (this picture is half the depth's size)
	if (texture2D(tDepth, at).r >= 1.0) { gl_FragColor = vec4(1.0); return; }
	vec3 p = place(at);
	// The surface's direction from the neighbours nearest in depth, so it does not bend over an edge.
	vec3 r = place(at + vec2(px.x, 0.0)) - p, l = p - place(at - vec2(px.x, 0.0));
	vec3 u = place(at + vec2(0.0, px.y)) - p, d = p - place(at - vec2(0.0, px.y));
	vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(u.z) < abs(d.z) ? u : d));
	float reachPx = min(uReach * (uPxPerMm.x / max(-p.z, 0.001) + uPxPerMm.y), uSize.y * 0.18);
	float turn = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uTurn);
	float filled = 0.0;
	for (int i = 0; i < TAPS; i++) {
		float k = (float(i) + 0.5) / float(TAPS);
		float a = turn + float(i) * 2.399963;
		vec3 v = place(at + vec2(cos(a), sin(a)) * (k * reachPx + 1.0) * px) - p;
		float far = dot(v, v) / (uReach * uReach);
		filled += max(dot(v, n) / sqrt(dot(v, v) + 1e-6) - 0.08, 0.0) * max(1.0 - far, 0.0) * (0.5 + k);
	}
	gl_FragColor = vec4(vec3(clamp(1.0 - 2.5 * filled / float(TAPS), 0.0, 1.0)), 1.0);
}`

// The drawn scene darkened by the occlusion, smoothed over the spiral's 4 x 4 pattern without crossing edges.
export const DARKEN = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tOcclusion;
uniform mat4 uUnproject;
uniform vec2 uOcclusionSize;
uniform float uWeight; // this picture's share of the average
varying vec2 vUv;
float depthAt(vec2 uv) {
	vec4 p = uUnproject * vec4(vec3(uv, texture2D(tDepth, uv).r) * 2.0 - 1.0, 1.0);
	return p.z / p.w;
}
void main() {
	vec4 color = texture2D(tColor, vUv);
	if (texture2D(tDepth, vUv).r < 1.0) {
		float z = depthAt(vUv), sum = 0.0, weight = 0.0;
		for (int x = -2; x < 2; x++)
			for (int y = -2; y < 2; y++) {
				vec2 uv = vUv + (vec2(float(x), float(y)) + 0.5) / uOcclusionSize;
				float w = exp(-abs(depthAt(uv) - z) * 6.0) + 0.001;
				sum += w * texture2D(tOcclusion, uv).r;
				weight += w;
			}
		color.rgb *= mix(0.15, 1.0, sum / weight);
	}
	gl_FragColor = vec4(color.rgb, uWeight);
}`

// Onto the canvas: the picture drawn while moving, the average of the still ones taking over; a grain of
// noise under one step of colour keeps the gradient from banding.
export const SHOW = /* glsl */ `
uniform sampler2D tMoving;
uniform sampler2D tStill;
uniform float uStill;
varying vec2 vUv;
void main() {
	vec3 c = mix(texture2D(tMoving, vUv).rgb, texture2D(tStill, vUv).rgb, uStill);
	float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
	gl_FragColor = vec4(c + (n - 0.5) / 255.0, 1.0);
}`
