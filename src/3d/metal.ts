// Which of a part's colours are metal, for the Realistic look: a STEP model names no materials, so it is told
// from the colour, how much of the part has it, what else is on the part, and the kind of part. Pure.
export interface PartColor {
	rgb: readonly [number, number, number] // linear, 0..1
	share: number // of the part's surface, 0..1
}

export type PartKind = "chip" | "coil" | "diode" | "connector" | "other"
export type Finish = "metal" | "gloss" | "plain" // gloss: the full yellow of a connector's housing

// From the designator: capacitors, resistors; inductors, ferrites; diodes, LEDs; connectors
export function partKind(designator: string): PartKind {
	const letters = /^[a-z]+/i.exec(designator)?.[0].toUpperCase() ?? ""
	if (/^(C|R|RN)$/.test(letters)) return "chip"
	if (/^(L|FB)$/.test(letters)) return "coil"
	if (/^(D|LED|DS)$/.test(letters)) return "diode"
	if (/^(J|P|X|CN|CON)$/.test(letters)) return "connector"
	return "other"
}

type Look = "grey" | "white" | "bare" | "gold" | "yellow" | "brown" | "warm" | "none"

function lookOf([r, g, b]: PartColor["rgb"]): Look {
	const max = Math.max(r, g, b), spread = (max - Math.min(r, g, b)) / Math.max(max, 0.001)
	// The pale blue grey CAD gives a body nobody coloured
	if (Math.hypot(r - 0.592, g - 0.639, b - 0.859) < 0.03) return "bare"
	const cool = r <= g && g <= b
	if (max > 0.32 && spread < (cool ? 0.24 : 0.15)) {
		if (max < (spread < 0.04 ? 0.82 : 0.75) || (cool && spread > 0.05 && max < 0.88)) return max < 0.5 && !cool && spread > 0.1 ? "warm" : "grey"
		return spread < 0.02 ? "white" : "none"
	}
	if (max > 0.32 && max < 0.7 && spread < 0.25 && r >= g && g >= b) return "warm"
	if (b > g || g > r * 1.05) return "none"
	if (max > 0.45 && spread > 0.45 && g / r > 0.6) return max > 0.8 && spread > 0.97 && g < r * 0.95 ? "yellow" : "gold"
	if (max > 0.45 && spread > 0.65 && g / r > 0.35) return "brown"
	return "none"
}

// Each colour's finish. size: the part's, mm, corner to corner.
export function finishes(colors: readonly PartColor[], kind: PartKind, size: number): Finish[] {
	const looks = colors.map(c => lookOf(c.rgb))
	const shareOf = (...of: Look[]) => colors.reduce((s, c, i) => (of.includes(looks[i]!) ? s + c.share : s), 0)
	const main = colors.reduce((m, c) => (c.share > m.share ? c : m), colors[0] ?? { rgb: [0, 0, 0], share: 0 })
	const dark = Math.max(...main.rgb) < 0.25
	const greys = shareOf("grey") + (kind === "connector" ? shareOf("warm") : 0)
	const lit = kind === "diode" && !dark // an LED: lens, white base
	return colors.map(({ rgb, share }, i): Finish => {
		switch (looks[i]) {
			case "grey":
				// A big model all in one grey says nothing of what it is made of; nor does a coil's body.
				if (share > 0.99 && size > 10 && kind !== "connector") return "plain"
				return kind === "coil" && share > 0.7 ? "plain" : "metal"
			case "white":
				// Beside grey metal it is ceramic or print. Alone, a lid; full white only as the leads of a dark body.
				if (greys + shareOf("bare") > 0.02 || lit) return "plain"
				if (Math.min(...rgb) > 0.95) return dark && share > 0.05 ? "metal" : "plain"
				return share > 0.05 ? "metal" : "plain"
			case "bare":
				// Beside grey metal, and much of the part: its ceramic or plastic.
				return lit || (greys > 0.02 && share > (kind === "chip" ? 0 : 0.28)) ? "plain" : "metal"
			case "gold":
				return lit ? "plain" : "metal"
			case "yellow":
				return kind === "connector" ? "gloss" : "plain"
			case "brown": // (a ceramic capacitor's body anywhere else)
				return kind === "connector" && share < 0.6 ? "metal" : "plain"
			case "warm":
				return kind === "connector" && share < 0.5 ? "metal" : "plain"
			default:
				return "plain"
		}
	})
}
