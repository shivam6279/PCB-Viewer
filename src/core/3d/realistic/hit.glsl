// What each pixel's ray meets first (the inside of a mask is looked through), for detail.glsl and main.glsl.
// (No loop round the walk: with one the compiler needs a hundred times as long.)
void main() {
	uvec2 at = uvec2(gl_FragCoord.xy); if (uPick) { at = texelFetch(tList, ivec2(at), 0).xy; if (at.x == 65535u) discard; } // (then only those not clean yet, packed close together)
	uPixel = mixed(at.x + 8192u * at.y); uDim = 0u; vec2 uv; vec3 o, d; eyeRay(at, uv, o, d); float t; vec2 b; uint tri;
	outPacked = walk(o, d, 1e20, false, t, b, tri) ? uvec4(floatBitsToUint(t), tri, packUnorm2x16(b), 1u) : uvec4(0u);
}
