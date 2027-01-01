// Thick lines dashed on the screen, not along the line in the world: every dash and gap the same length in pixels
// however the line runs (a box's short Z edges seen end-on look like its X / Y edges) and however far the camera is.
// three's LineMaterial (screen-width lines) with its world-space dashes replaced: each segment's on-screen length so
// far, from its start, measured in CSS pixels.
import { LineMaterial, type LineMaterialParameters } from "three/examples/jsm/lines/LineMaterial.js"

export class ScreenDashMaterial extends LineMaterial {
	constructor(params: LineMaterialParameters & { dash?: number; gap?: number }) {
		const { dash = 5, gap = 4, ...rest } = params
		super({ ...rest, worldUnits: false })
		this.uniforms.screenDash = { value: dash }
		this.uniforms.screenGap = { value: gap }
		this.onBeforeCompile = shader => {
			shader.vertexShader = shader.vertexShader
				.replace("uniform vec2 resolution;", "uniform vec2 resolution;\nvarying float vScreenDist;")
				.replace(
					"vec3 ndcEnd = clipEnd.xyz / clipEnd.w;",
					`vec3 ndcEnd = clipEnd.xyz / clipEnd.w;
			vScreenDist = ( position.y < 0.5 ) ? 0.0 : length( ( ndcEnd.xy - ndcStart.xy ) * resolution * 0.5 );`,
				)
			shader.fragmentShader = shader.fragmentShader
				.replace("uniform float linewidth;", "uniform float linewidth;\nuniform float screenDash;\nuniform float screenGap;\nvarying float vScreenDist;")
				.replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\n\t\t\tif ( mod( vScreenDist, screenDash + screenGap ) > screenDash ) discard;")
		}
		this.customProgramCacheKey = () => "screen-dash"
	}
}
