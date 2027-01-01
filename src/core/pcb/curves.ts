// How finely curves are cut into straight pieces, everywhere a shape is drawn: by how far a chord may
// stray from its arc, never by a fixed angle (a fixed 7.5 degrees is 0.2 mil off on a rounded corner,
// 3.5 mil on a round board's edge).

export const CURVE_TOLERANCE = 0.02 // mils
const MOST = 2048 // pieces to a full turn, however large the circle

// The pieces an arc of radius r (mils) is cut into over a sweep (radians).
export function arcSteps(r: number, sweep: number, tolerance = CURVE_TOLERANCE): number {
	const step = 2 * Math.acos(Math.max(0, 1 - tolerance / Math.max(r, 1e-6))) // angle per chord
	const turn = Math.abs(sweep) / (2 * Math.PI)
	// (never under 16 to the full turn: the smallest still read as round)
	return Math.max(1, Math.ceil(turn * 16 - 1e-9), Math.min(Math.ceil(turn * MOST), Math.ceil(Math.abs(sweep) / step)))
}

// The pieces a cubic Bezier curve (four control points) is cut into: a chord over 1/n of it strays at most
// an eighth of its greatest second derivative over n squared.
export function bezierSteps(p: [number, number][], tolerance = CURVE_TOLERANCE): number {
	const bend = (i: number) => Math.hypot(p[i]![0] - 2 * p[i + 1]![0] + p[i + 2]![0], p[i]![1] - 2 * p[i + 1]![1] + p[i + 2]![1])
	return Math.min(256, Math.max(16, Math.ceil(Math.sqrt((6 * Math.max(bend(0), bend(1))) / (8 * tolerance)))))
}
