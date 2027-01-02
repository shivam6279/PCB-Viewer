// Every kind of ray goes through one walk: the path itself, the way to a lamp, the feelers for a rounded edge, and a look at what is under the mask.
void main() {
	uvec2 at = uvec2(gl_FragCoord.xy); if (uPick) { at = texelFetch(tList, ivec2(at), 0).xy; if (at.x == 65535u) discard; } // (then only those not clean yet, packed close together)
	uPixel = mixed(at.x + 8192u * at.y); uDim = 0u;
	vec2 uv; vec3 o, d; eyeRay(at, uv, o, d); vec3 eye = o;
	uvec4 first = texelFetch(tHit, ivec2(gl_FragCoord.xy), 0), near_ = texelFetch(tDetail, ivec2(gl_FragCoord.xy), 0); vec2 lean1 = unpackHalf2x16(near_.x), waves = unpackHalf2x16(near_.y); vec3 own_ = vec3(uvec3(near_.z, near_.z >> 10u, near_.z >> 20u) & 1023u) / 1023.0; own_ *= own_ * 2.0; vec4 rest = vec4(uvec4(near_.w, near_.w >> 8u, near_.w >> 16u, near_.w >> 24u) & 255u) / 255.0; // (detail.glsl)
	vec3 sum = vec3(0.0), thr = vec3(1.0), albedo = vec3(1.0), normal = vec3(0.0), wait = vec3(0.0); float away = 0.0, seen = 1.0;
	float coat = 0.0; bool sharp = true, under = false, told = false, over = false, glass = false, milky = false; int bounce = 0, kind = 0, passes = 0; vec3 dense = vec3(0.0);
	Via via = Via(0.0, 1.0, 0.0, vec2(0.0), vec3(0.0), 0.0, 0.0); vec3 ro = o, rd = d, p, n, g, col, way; float rough, r = 0.0, far = 1e20; int m = 0;
	const float R = 0.045; const int FLOOR = 9;
	for (int ray = 0; ray < uRays && !over; ray++) {
		vec2 b; uint tri; float t; bool any, ready = false; if (ray == 0) { any = first.w != 0u; t = any ? uintBitsToFloat(first.x) : far; tri = first.y; b = unpackUnorm2x16(first.z); } else any = walk(ro, rd, far, kind == 1, t, b, tri);
		vec3 hn = vec3(0.0), hg = vec3(0.0); vec4 hc = vec4(0.0); float hs = 1.0; int hm = 0;
		if (any && kind != 1) {
			vec4 ta = texelFetch1D(tTris, tri * 3u), tb = texelFetch1D(tTris, tri * 3u + 1u), tc = texelFetch1D(tTris, tri * 3u + 2u); uvec3 f = uvec3(abs(ta.w), tb.w, tc.w); vec3 w = vec3(1.0 - b.x - b.y, b);
			hg = normalize(cross(tb.xyz, tc.xyz)); hs = dot(hg, rd) < 0.0 ? 1.0 : -1.0; hg *= hs;
			vec4 na = texelFetch1D(tNormal, f.x); hn = na.xyz * w.x + texelFetch1D(tNormal, f.y).xyz * w.y + texelFetch1D(tNormal, f.z).xyz * w.z; hm = int(na.w + 0.5); if (hm == FILL) hm = uVia == 2 ? COPPER : PLASTIC;
			hn = dot(hn, hn) < 1e-6 ? hg : normalize(hn); if (dot(hn, hg) < 0.0) hn = -hn; if (dot(hn, hg) < 0.3) hn = hg;
			hc = texelFetch1D(tColor, f.x) * w.x + texelFetch1D(tColor, f.y) * w.y + texelFetch1D(tColor, f.z) * w.z;
		}
		if (kind == 0) {
			float tf = (uFloor - o.z) / d.z; bool floor_ = tf > 1e-3 && d.z * uUp < 0.0 && (!any || tf < t);
			if (!floor_ && !any) { vec3 e = side_(d); if (!told) { told = true; albedo = backdrop(uPart.x + uPart.y * uv); } sum += thr * (bounce == 0 ? backdrop(uPart.x + uPart.y * uv) : base(e) + (sharp ? panels(e) * seen : vec3(0.0))); break; }
			if (floor_) { // (an open floor looks just like the backdrop)
				dense = vec3(0.0); p = o + d * tf; n = g = vec3(0.0, 0.0, uUp); m = FLOOR; col = bounce == 0 ? backdrop(uPart.x + uPart.y * uv) / uOpen : vec3(0.35); rough = 1.0; ready = true;
				if (!told) { told = true; albedo = backdrop(uPart.x + uPart.y * uv); normal = n; away = distance(p, eye); }
			} else {
				p = o + d * t; m = hm; milky = false; thr *= exp(-dense * t);
				// Clear plastic (a lens, a light pipe, a window): bent on its way in and out, tinted the more the longer the way through it. The square of
				// how opaque the file calls it is milky: light is scattered there as by any other plastic.
				// A file cannot say that a lens is frosted: that goes by the same number. Up to 8 % it is clear as a window, an
				// LED's lens at 30 % blurs a little and its moulded skin is uneven, from 70 % on it is fully frosted.
				if (m == CLEAR) {
					bool in_ = hs > 0.0; uDim = 300u + uint(ray) * 4u; float frost = 0.95 * smoothstep(0.08, 0.7, hc.a); vec2 q = rnd2(); vec3 h = hn;
					if (frost > 0.0) { vec3 s = p / 0.13; h = normalize(hn + 0.1 * smoothstep(0.08, 0.3, hc.a) * noise4(s, s.yzx + 9.0, s.zxy + 5.0, s).xyz); if (dot(d, h) > -0.02) h = hn; if (dot(d, h) < -0.02) h = facet(h, -d, frost); }
					vec3 bent = refract(d, h, in_ ? 1.0 / 1.5 : 1.5);
					bool all_ = dot(bent, bent) < 0.5; float c = in_ ? -dot(d, h) : -dot(bent, h), F = all_ ? 1.0 : 0.04 + 0.96 * pow(1.0 - clamp(c, 0.0, 1.0), 5.0), pick = all_ ? 1.0 : in_ ? clamp(F, 0.1, 0.9) : F;
					if (!told) { told = true; albedo = vec3(1.0); normal = hn; away = distance(p, eye); }
					if (q.x < pick) { thr *= F / pick; d = reflect(d, h); if (dot(d, hg) <= 0.0) d = normalize(d - 1.05 * dot(d, hg) * hg + 0.01 * hg); if (in_) sharp = true; }
					else {
						thr *= (1.0 - F) / (1.0 - pick);
						if (in_ && q.y < hc.a * hc.a) milky = true;
						else { d = bent; if (dot(d, hg) > -0.01) d = normalize(d - (dot(d, hg) + 0.02) * hg); dense = in_ ? -log(clamp(through(hc.rgb), 0.02, 1.0)) / 0.6 : vec3(0.0); } /* (its colour is what 0.6 mm of it lets by, about an LED's lens) */
					}
					if (!milky) { if (++passes > 14) break; bounce = max(bounce, 1); /* (what was worked out for the first surface met is not for what is behind it) */ o = p + d * 1e-3; ro = o; rd = d; continue; }
					m = PLASTIC;
				}
				if (m == MASK && (hs < 0.0 || under)) { if (!(under && d.z * (o.z - 0.5 * (uInner.x + uInner.y)) < 0.0)) under = false; o = p + d * 4e-4; ro = o; continue; }
				n = hn; g = hg; col = hc.rgb; rough = hc.a; ready = true;
				float inner = d.z < 0.0 ? uInner.x : uInner.y;
				if (under && (inner - p.z) * -sign(d.z) > 0.02) { p = o + d * ((inner - o.z) / d.z); n = g = vec3(0.0, 0.0, -sign(d.z)); m = LAMINATE; col = PLUG; rough = 0.6; }
				if (m == COPPER || m == BARREL) { bool own = under || !uGold; col = own ? uBoardCopper : finishColor(); if (!own) rough = finishRough(); if (under) { rough = 0.62; col *= 0.8; } else if (abs(g.z) < 0.5) col = lined(p, col); }
				coat = 0.0; if (m == METAL) { coat = bounce == 0 ? own_.r : hc.a > 4.0 ? 0.8 : 0.0; col = mix(col, vec3(0.74, 0.745, 0.75), coat); rough = mix(0.36, 0.3, coat); }
				if (m == LAMINATE && !under && abs(g.z) < 0.5) col = bounce == 0 ? own_ : col * 0.45;
				if (m == MASK && !under && bounce == 0 && abs(g.z) > 0.9) { if (uPlain) via.hole = openHole(p, g) ? 1.0 : 0.0; else via = Via(rest.y, rest.z, rest.w * 2.0, vec2(0.0), own_, 0.0, 0.0); if (via.hole > 0.5) { o = p + d * 4e-4; ro = o; via.hole = 0.0; own_ = vec3(0.0); lean1 = waves = vec2(0.0); rest = vec4(0.5, 0.0, 1.0, 0.0); continue; } /* (down the hole) */ }
				if (!told) {
					told = true; albedo = col; normal = hn; away = distance(p, eye);
					if (m == MASK) { kind = 4; ro = p + d * 4e-4; far = 1.0; continue; }
				}
				if (bounce == 0 && m < SOLDER && !milky) { uDim = 1u; vec2 q = rnd2(); r = R * sqrt(q.y); vec3 e, f; frame(g, e, f); way = e * cos(6.2831853 * q.x) + f * sin(6.2831853 * q.x); kind = 2; ro = p + way * r + g * R; rd = -g; far = 2.0 * R; continue; }
			}
		} else if (kind == 1) { if (!any) sum += wait; kind = 0; ro = o; rd = d; far = 1e20; continue; }
		else if (kind == 2) {
			if (any) { if (dot(hn - n, way) > -0.02) n = normalize(n + hn); ready = true; }
			else { kind = 3; ro = p + way * (r + R) - g * r; rd = -way; far = 2.0 * R + r; continue; }
		} else if (kind == 3) { if (any) n = normalize(n * (1.0 + (R - r) / R) + hn); ready = true; }
		else { glass = any && hm == LAMINATE; float inner = d.z < 0.0 ? uInner.x : uInner.y; bool deep = !any || (inner - (ro.z + rd.z * t)) * -sign(d.z) > 0.02; glass = glass && !deep; vec3 below = deep ? PLUG : hm == COPPER || hm == BARREL ? uBoardCopper * 0.8 : hc.rgb; albedo = col * uMaskOpacity + (1.0 - uMaskOpacity) * through(col) * below; if (bounce == 0) { albedo = mix(albedo, albedo * 1.5 + vec3(0.034, 0.031, 0.027), 0.8 * via.lip) * via.dark; thr *= via.dark; col = mix(col, col * 1.5 + vec3(0.034, 0.031, 0.027), 0.8 * via.lip); } ready = true; }

		// What the light does at the surface found
		uDim = uint(bounce) * 8u + (under ? 132u : 4u); kind = 0; far = 1e20;
		bool metal = m == METAL || m == SOLDER || m == COPPER || m == BARREL, dull = m == FLOOR || milky; if (m == BARREL && !under) { dull = rnd() < 0.8; rough = 0.5; float up = p.z > 0.5 * (uInner.x + uInner.y) ? 1.0 : -1.0, deep = max((up > 0.0 ? uInner.x : uInner.y) * up - p.z * up, 0.0), light_ = bounce == 0 ? smoothstep(0.35, 0.8, dot(col, vec3(0.3, 0.6, 0.1))) * step(abs(col.r - col.b), 0.3) : 0.0; /* (walls lined with a light ink hand the light on down) */ n = normalize(n + vec3(0.0, 0.0, up * (2.2 * exp(-deep / 0.07) + (0.25 + 0.5 * light_) * exp(-deep / (0.4 + 1.4 * light_))))); } /* (a drilled wall is rough under its plating: it scatters what comes in at the mouth, less and less the deeper; the plating rounds the hole's rim) */ float size = m == MASK ? 1.4 : m == CHIP ? 0.02 : m == COPPER ? 0.06 : 0.4, much = m == MASK ? 0.0035 : m == METAL ? 0.004 : m == CHIP ? 0.045 * uTexture : m == PLASTIC ? 0.004 : m == COPPER ? (under ? 0.0 : uFinish == 0 ? 0.003 : 0.014) : m == SOLDER || m == METAL ? 0.006 : 0.0;
		float fleck = 0.0; if (much > 0.0) { vec3 q = p / size; vec4 w = noise4(q, q.yzx + 9.0, q.zxy + 5.0, p / 0.009); n = normalize(n + much * w.xyz); fleck = w.w; if (m == SOLDER || m == METAL && coat > 0.3) { /* (solder sets in grains some 50 um across, in slow waves, duller in some places than in others) */ vec3 a = p / 0.05, b = p / 0.22; vec4 v = noise4(a, a.yzx + 3.0, a.zxy + 7.0, b.zxy + 2.0); float k = m == SOLDER ? 1.0 : coat; vec3 tilt = k * (0.055 * v.xyz + 0.06 * vec3(v.w, w.y, w.x)); n = normalize(n + tilt); if (bounce == 0) normal = normalize(normal + 2.0 * tilt); /* (told to the grain filter larger, or it would smooth them away) */ rough *= 1.0 + 0.3 * k * v.w; } if (m == METAL && coat > 0.0 && bounce == 0) n = normalize(n + coat * 0.05 * vec3(noise(p / 0.19), noise(p / 0.19 + 7.0), noise(p / 0.19 + 15.0))); /* (a skin of solder is never quite flat) */ }
		if (dot(n, d) > -0.02) n = normalize(n - d * (dot(n, d) + 0.03));
		if (bounce == 0 && !under && (m == CHIP || m == PLASTIC) && uTexture > 0.0) { float k = max(0.2, 1.0 + uTexture * (m == CHIP ? 1.0 : 0.12) * (0.7 * fleck + 0.5 * noise(p.zxy / 0.0036 + 3.0))); /* (the filler in a moulded body: made out only from very near) */ thr *= k; albedo *= k; }
		if (!uPlain && bounce == 0 && !under && m == MASK && abs(g.z) > 0.9) {
			vec3 lean = vec3(lean1, 0.0); n = normalize(n - lean); normal = normalize(normal - 1.5 * lean);
		}
		if (!uPlain && bounce == 0 && !under && m == COPPER && (uVia == 2 || uGold && uFinish == 0) && abs(g.z) > 0.9) { vec3 lean = vec3(lean1, 0.0); n = normalize(n - lean); normal = normalize(normal - 2.0 * lean); }
		if (!uPlain && bounce == 0 && !under && m == SOLDER) { vec3 lean = vec3(lean1, 0.0) * smoothstep(0.8, 1.0, abs(n.z)); n = normalize(n - lean); normal = normalize(normal - lean); }
		if (bounce == 0 && !under && m == METAL && own_.g > 0.0) { vec3 up = vec3(0.0, 0.0, p.z > 0.5 * (uInner.x + uInner.y) ? own_.g : -own_.g); n = normalize(n + up); normal = normalize(normal + up); }
		// The glass cloth presses through: the foil, the mask and the print on it all lie in its waves. Its threads are seen only where no copper hides them.
		if (bounce == 0 && uWeave > 0.0 && abs(g.z) > 0.9 && (m == LAMINATE || m == MASK || m == COPPER || m == SILK)) {
			float crown = rest.x - 0.5; vec3 tilt = vec3(waves * uWeave * 0.001 * (m == MASK ? 0.8 : 1.0), 0.0); // (the mask levels a little)
			if (!uPlain) n = normalize(n - tilt); if (!under && !uPlain) normal = normalize(normal - tilt * 8.0); // (told to the grain filter larger, or it would smooth the waves away)
			if (!under && (m == LAMINATE || glass)) { float k = 1.0 + min(uWeave / 7.0, 1.5) * (m == LAMINATE ? 0.8 : 0.34) * crown; thr *= k; albedo *= k; }
		}
		o = p + g * 4e-4;
		if (!dull) {
			vec3 f = facet(n, -d, rough), mirror = reflect(d, f); float c = pow(1.0 - max(dot(-d, f), 0.0), 5.0);
			if (metal) { seen = m == METAL ? mix(0.25, 0.85, coat) : m == SOLDER ? 0.9 : 0.8; d = mirror; thr *= col + (1.0 - col) * c; if (dot(d, g) <= 0.0) d = normalize(d - 1.05 * dot(d, g) * g + 0.01 * g); sharp = true; }
			else {
				float F = (0.04 + 0.96 * c) * mix(1.0, 0.5, smoothstep(0.3, 0.7, rough)), pick = clamp(F, 0.12, 0.9); vec2 q = rnd2();
				seen = 1.0; if (q.x < pick) { d = mirror; if (dot(d, g) <= 0.0) break; thr *= F / pick; sharp = true; }
				else {
					thr *= (1.0 - F) / (1.0 - pick);
					if (m == MASK && q.y > uMaskOpacity) { thr *= through(col); under = true; o = p + d * 4e-4; ro = o; rd = d; continue; }
					dull = true;
				}
			}
		}
		if (dull) { vec3 to; thr *= col; wait = thr * lamp(n, to); if (wait.g > 1e-5 && dot(to, g) > 0.0 && to.z * uUp > 0.0) { kind = 1; ro = o; rd = to; } d = cosine(n); if (dot(d, g) <= 0.0) d = reflect(d, g); sharp = false; }
		if (kind == 0) { ro = o; rd = d; }
		if (++bounce > uBounces) { if (kind == 0) break; over = false; thr = vec3(0.0); }
		if (bounce > 2) { float q = clamp(max(thr.r, max(thr.g, thr.b)), 0.0, 1.0); if (rnd() >= q) { if (kind == 0) break; thr = vec3(0.0); } else thr /= max(q, 1e-3); }
		if (thr.g + thr.r + thr.b <= 0.0 && kind == 0) break;
	}
	if (any(isnan(sum)) || any(isinf(sum))) sum = vec3(0.0);
	sum = min(sum, vec3(8.0)); outPacked = packed_(sum, albedo, normal, away);
}
