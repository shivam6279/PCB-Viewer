// What the surface first met looks like close by (the cloth's waves, a via's dip and hole, the cut side), apart from its light: a
// program of its own, or it is compiled into the middle of the light's loop, which takes the compiler very long.
void main() {
	uvec2 at = uvec2(gl_FragCoord.xy); if (uPick) { at = texelFetch(tList, ivec2(at), 0).xy; if (at.x == 65535u) discard; }
	uPixel = mixed(at.x + 8192u * at.y); uDim = 0u; vec2 uv; vec3 o, d; eyeRay(at, uv, o, d); vec3 eye = o; outPacked = uvec4(0u);
	uvec4 hit = texelFetch(tHit, ivec2(gl_FragCoord.xy), 0); if (hit.w == 0u) return;
	float t = uintBitsToFloat(hit.x); uint tri = hit.y; vec4 ta = texelFetch1D(tTris, tri * 3u); vec3 p = o + d * t, g = normalize(cross(texelFetch1D(tTris, tri * 3u + 1u).xyz, texelFetch1D(tTris, tri * 3u + 2u).xyz)); if (dot(g, d) > 0.0) g = -g; int m = int(texelFetch1D(tNormal, uint(abs(ta.w))).w + 0.5); if (m == FILL) m = uVia == 2 ? COPPER : PLASTIC;
	float far = distance(p, eye), fine = uPixelSize < 0.0 ? -uPixelSize * far : uPixelSize; bool flat_ = abs(g.z) > 0.9; vec3 col = vec3(0.0); vec2 lean = vec2(0.0), waves = vec2(0.0); float crown = 0.0; Via via = Via(0.0, 1.0, 0.0, vec2(0.0), vec3(0.0), 0.0, 0.0);
	if (m == LAMINATE && abs(g.z) < 0.5) col = side(p, d, g, texelFetch1D(tColor, uint(abs(ta.w))).rgb, fine);
	if (m == MASK && flat_ && !uPlain) { via = viaAt(p, d, g, texelFetch1D(tColor, uint(abs(ta.w))).rgb, fine); col = via.col; lean = slope(tHeight, tNearHeight, p.xy, 0.03, g.z > 0.0) * uRise / 0.06 * (1.0 - smoothstep(0.1, 0.35, 1.0 - via.dark)) * (1.0 - via.calm) + via.lean; }
	if (m == COPPER && flat_ && !uPlain) { if (uGold && uFinish == 0) lean = finishLean(p, g); if (uVia == 2) lean += capLean(p, nearVia(p)); }
	if (m == METAL) { float high = texelFetch1D(tColor, uint(abs(ta.w))).a; col = vec3(coated(p, g, high, uInner), thinning(p, g, high, uInner), 0.0); }
	if (m == SOLDER && abs(g.z) > 0.3 && !uPlain) lean = slope(tPads, tNearPads, p.xy, 0.05, g.z > 0.0) * 0.36; // (molten, it stands a little domed on its pad)
	if (flat_ && uWeave > 0.0 && (m == LAMINATE || m == MASK || m == COPPER || m == SILK)) crown = weave(p.xy, waves);
	uvec3 c = uvec3(round(sqrt(clamp(col * 0.5, 0.0, 1.0)) * 1023.0));
	uvec4 e = uvec4(round(clamp(vec4(crown + 0.5, via.hole, via.dark, via.lip * 0.5), 0.0, 1.0) * 255.0));
	outPacked = uvec4(packHalf2x16(lean), packHalf2x16(waves), c.x | (c.y << 10u) | (c.z << 20u), e.x | (e.y << 8u) | (e.z << 16u) | (e.w << 24u));
}
