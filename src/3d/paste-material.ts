// Solder paste's look (paste.ts gives the shape): warm grey, satin (a broad soft sheen, no sharp
// highlights), a fine powder grain (Type 4: 20-38 µm balls) as a bump and colour texture, a soft room
// reflected in it (on the paste only). Matched to a photo of a stencil-printed board.
import * as THREE from "three"
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js"
import { UV_TILE } from "./paste"

const GRAIN_PX = 512 // texture size; one tile is UV_TILE mm (~1 µm per px)

function grainTextures() {
	const N = GRAIN_PX
	const height = new Float32Array(N * N)
	let seed = 1
	const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
	for (let n = 0; n < 9000; n++) {
		const cx = rnd() * N, cy = rnd() * N
		const r = ((5 + rnd() * 5) / 1000 / UV_TILE) * N
		const top = 0.5 + rnd() * 0.5
		for (let y = Math.floor(cy - r); y <= cy + r; y++)
			for (let x = Math.floor(cx - r); x <= cx + r; x++) {
				const d2 = ((x - cx) ** 2 + (y - cy) ** 2) / (r * r)
				if (d2 > 1) continue
				const i = ((y + N) % N) * N + ((x + N) % N)
				height[i] = Math.max(height[i]!, top * Math.sqrt(1 - d2))
			}
	}
	const bump = new Uint8Array(N * N * 4), albedo = new Uint8Array(N * N * 4)
	for (let i = 0; i < N * N; i++) {
		const v = height[i]!
		bump.fill(v * 255, i * 4, i * 4 + 3)
		bump[i * 4 + 3] = 255
		const a = 165 + 90 * Math.pow(v, 0.7) // between the balls darker (flux), their tops lighter
		albedo[i * 4] = a * 0.97
		albedo[i * 4 + 1] = a * 0.98
		albedo[i * 4 + 2] = a
		albedo[i * 4 + 3] = 255
	}
	const texture = (data: Uint8Array, srgb: boolean) => {
		const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat)
		t.wrapS = t.wrapT = THREE.RepeatWrapping
		t.magFilter = THREE.LinearFilter
		t.minFilter = THREE.LinearMipmapLinearFilter
		t.generateMipmaps = true
		t.anisotropy = 8
		if (srgb) t.colorSpace = THREE.SRGBColorSpace
		t.needsUpdate = true
		return t
	}
	return { bump: texture(bump, false), albedo: texture(albedo, true) }
}

export function pasteMaterial(renderer: THREE.WebGLRenderer): THREE.MeshPhysicalMaterial {
	const { bump, albedo } = grainTextures()
	const pmrem = new THREE.PMREMGenerator(renderer)
	const room = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
	pmrem.dispose()
	return new THREE.MeshPhysicalMaterial({
		color: new THREE.Color().setRGB(0.5, 0.47, 0.43, THREE.SRGBColorSpace),
		map: albedo,
		bumpMap: bump,
		bumpScale: 0.35,
		vertexColors: true,
		metalness: 0.25,
		roughness: 0.62,
		clearcoat: 0.25,
		clearcoatRoughness: 0.45,
		envMap: room,
		envMapIntensity: 0.55,
		side: THREE.DoubleSide,
	})
}
