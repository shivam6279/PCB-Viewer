import { expect, test } from "vitest"
import { parseAltiumSchDoc } from "altiumts"
import { serializeAltiumSheetToSvg } from "./serialize-altium-sheet-to-svg"

function render(partCount: number, currentPart: number) {
	const doc = parseAltiumSchDoc(
		[
			"|HEADER=Protel for Windows - Schematic Capture Ascii File Version 5.0|WEIGHT=9",
			"|RECORD=31|FONTIDCOUNT=1|SIZE1=10|FONTNAME1=Times New Roman|SYSTEMFONT=1|SHEETSTYLE=6",
			`|RECORD=1|LIBREFERENCE=X|PARTCOUNT=${partCount}|CURRENTPARTID=${currentPart}|LOCATION.X=500|LOCATION.Y=500|DISPLAYMODECOUNT=1`,
			"|RECORD=2|OWNERINDEX=1|OWNERPARTID=-1|LOCATION.X=500|LOCATION.Y=500|PINLENGTH=20|PINCONGLOMERATE=58|NAME=VDD|DESIGNATOR=1",
			"|RECORD=41|OWNERINDEX=2|OWNERPARTID=-1|COLOR=8388608|FONTID=1|TEXT=GND|NAME=HiddenNetName",
			"|RECORD=34|OWNERINDEX=1|OWNERPARTID=-1|LOCATION.X=510|LOCATION.Y=520|COLOR=8388608|FONTID=1|TEXT=U1|NAME=Designator",
		].join("\r\n"),
	)
	return serializeAltiumSheetToSvg(doc, { margin: 0 })
}

test("a multi-part component's designator shows its part letter, kept as data-suffix", () => {
	const svg = render(3, 2) // two parts (PARTCOUNT counts one more), showing the second
	expect(svg).toMatch(/<g data-i="\d+" data-k="34" data-o="\d+" data-suffix="B"><text[^>]*>U1B<\/text>/)
})

test("a single-part component's designator has no letter", () => {
	const svg = render(2, 1)
	expect(svg).toMatch(/data-k="34"[^>]*><text[^>]*>U1<\/text>/)
	expect(svg).not.toContain("data-suffix")
})

test("a pin's parameters are not drawn (Altium does not show them)", () => {
	const svg = render(2, 1)
	expect(svg).not.toMatch(/>GND</)
})
