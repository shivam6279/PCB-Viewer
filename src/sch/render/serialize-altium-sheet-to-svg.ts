// Vendored from altiumts v0.0.87 (MIT, (c) tscircuit Inc. — see LICENSE.altiumts) and modified for this viewer.
import { AltiumSchDoc } from "altiumts"
import type { AltiumLine } from "altiumts"
import { approximateAltiumArc } from "altiumts"
import { AltiumRecord } from "altiumts"
import {
  AltiumSchImageRecord,
  type AltiumSchSheetRecord,
} from "altiumts"
import { resolveSchematicParameterReferenceWithContext } from "./schematic-parameter-reference"
import {
  altiumColorToCss,
  getSchematicCoordinate,
  getSchematicIndexedPoints,
  readSchematicInteger,
} from "./altium-values"
import { getSchematicFont } from "./get-schematic-font"
import { renderSchematicSheetFrame } from "./render-sheet-frame"
import { renderHarnessRecords } from "./render-harness"
import { getSchematicGraphicRightEdge } from "./get-schematic-graphic-right-edge"
import {
  getSchematicConnectionSegments,
  getSchematicPortDirection,
} from "./get-schematic-port-direction"
import { getSchematicSheetSize } from "./get-schematic-sheet-size"
import { renderAltiumNegatedText } from "./render-altium-negated-text"
import { renderSchematicPinEdgeSymbols } from "./render-schematic-pin-edge-symbols"
import { renderSchematicPinElectricalSymbol } from "./render-schematic-pin-electrical-symbol"
import { renderSchematicParameterSet } from "./render-schematic-parameter-set"
import {
  renderSchematicSheetEntry,
  renderSchematicSheetSymbol,
} from "./render-schematic-sheet-symbol"
import type { SchematicRenderContext } from "./schematic-render-context"
import { serializeWindowsEnhancedMetafileToDataUrl } from "altiumts"
import type {
  AltiumSheetSvgOptions,
  SvgBounds,
  SvgPoint,
  SvgViewport,
} from "./svg-types"
import {
  createSvgDocument,
  createSvgViewport,
  escapeXml,
  formatSvgNumber,
  getSvgHairlineWidth,
  pointsToSvg,
} from "./svg-utils"

interface SchematicPinRenderContext {
  color: string
  metadata: string
  options: AltiumSheetSvgOptions
  sheetRecord: AltiumSchSheetRecord | undefined
  viewport: SvgViewport
}
export function serializeAltiumSheetToSvg(
  source: AltiumSchDoc | AltiumLine[],
  options: AltiumSheetSvgOptions = {},
): string {
  const lines = source instanceof AltiumSchDoc ? source.lines : source
  const records = lines.filter(
    (line): line is AltiumRecord => line instanceof AltiumRecord,
  )
  const sheetRecord = records.find(
    (record): record is AltiumSchSheetRecord => record.recordKind === "31",
  )
  const [sheetWidth, sheetHeight] = getSchematicSheetSize(sheetRecord)
  const paperBounds: SvgBounds = {
    minX: 0,
    minY: 0,
    maxX: sheetWidth,
    maxY: sheetHeight,
  }
  // Altium can retain intentionally off-sheet annotations and helper objects.
  // The paper rectangle defines the default view; callers can explicitly
  // request a different region when inspecting those records.
  const renderBounds = options.viewBox
    ? schematicViewBoxToBounds(options.viewBox)
    : paperBounds
  const viewport = createSvgViewport(renderBounds, {
    ...options,
    margin: options.margin ?? (options.viewBox ? 0 : undefined),
  })
  const content: string[] = []
  const context: SchematicRenderContext = {
    document: source instanceof AltiumSchDoc ? source : undefined,
    records: records.filter((record) => record.recordKind !== undefined),
    sheetRecord,
  }

  const clipLeft = viewport.toX(renderBounds.minX)
  const clipTop = viewport.toY(renderBounds.maxY)
  const clipWidth = renderBounds.maxX - renderBounds.minX
  const clipHeight = renderBounds.maxY - renderBounds.minY
  content.push(
    `<defs><clipPath id="altium-sheet-paper"><rect x="${formatSvgNumber(clipLeft)}" y="${formatSvgNumber(clipTop)}" width="${formatSvgNumber(clipWidth)}" height="${formatSvgNumber(clipHeight)}"/></clipPath></defs>`,
  )

  if (options.showBorder !== false) {
    content.push(
      renderSchematicSheetFrame({
        sheetRecord,
        viewport,
        sheetWidth,
        sheetHeight,
        hasTemplate: records.some(record => record.recordKind === "39"),
        documentName: options.documentName,
        currentDate: options.currentDate,
      }),
    )
  }

  // data-ox/data-oy map sheet coordinates to SVG ones: svgX = ox + x, svgY = oy - y.
  content.push(
    `<g data-sheet-content="true" data-ox="${formatSvgNumber(viewport.toX(0))}" data-oy="${formatSvgNumber(viewport.toY(0))}" clip-path="url(#altium-sheet-paper)">`,
  )
  if (source instanceof AltiumSchDoc && options.netColors) {
    content.push(renderNetColorUnderlay(source, records, viewport, options.netColors))
  }
  const recordsForPainting = getSchematicRecordsInPaintOrder(records, context)
  context.portConnectionSegments = getSchematicConnectionSegments(
    recordsForPainting.filter(
      (record) =>
        (record.recordKind === "2" ||
          record.recordKind === "26" ||
          record.recordKind === "27") &&
        shouldRenderSchematicRecord(record, context),
    ),
  )
  // Every drawn record is wrapped with its identity so the viewer can map clicks back to objects:
  // data-i = index among the document's records (the numbering extract-sheet uses), data-k = record
  // kind, data-o = the top-level component or sheet symbol that owns it.
  const recordIndex = new Map(records.map((record, index) => [record, index]))
  for (const record of recordsForPainting) {
    if (!shouldRenderSchematicRecord(record, context)) continue
    const rendered = renderSchematicRecord(record, viewport, options, context)
    if (!rendered) continue
    const owner = getTopLevelOwner(record, context)
    const ownerIndex = owner ? recordIndex.get(owner) : undefined
    // A multi-part component's designator carries its part letter (U1A), kept by the per-instance
    // designator writer (data-suffix, as KiCad units).
    const suffix = record.recordKind === "34" ? designatorPartSuffix(record, context) : ""
    content.push(
      `<g data-i="${recordIndex.get(record) ?? -1}" data-k="${escapeXml(record.recordKind ?? "")}"${ownerIndex === undefined ? "" : ` data-o="${ownerIndex}"`}${suffix ? ` data-suffix="${escapeXml(suffix)}"` : ""}>${rendered}</g>`,
    )
  }
  if (options.additionalRecords?.length) {
    content.push(renderHarnessRecords(options.additionalRecords, viewport, sheetRecord))
  }
  content.push("</g>")

  return createSvgDocument({
    backgroundColor:
      options.backgroundColor ??
      altiumColorToCss(sheetRecord?.getCaseInsensitive("AREACOLOR"), "#000000"),
    className: "altium-sheet",
    content,
    title: options.title ?? "Altium schematic sheet",
    viewport,
  })
}

function schematicViewBoxToBounds(
  viewBox: NonNullable<AltiumSheetSvgOptions["viewBox"]>,
): SvgBounds {
  if (
    !Number.isFinite(viewBox.x) ||
    !Number.isFinite(viewBox.y) ||
    !Number.isFinite(viewBox.width) ||
    !Number.isFinite(viewBox.height) ||
    viewBox.width <= 0 ||
    viewBox.height <= 0
  ) {
    throw new TypeError(
      "Schematic SVG viewBox must have finite x/y values and positive finite width/height values",
    )
  }

  return {
    minX: viewBox.x,
    minY: viewBox.y,
    maxX: viewBox.x + viewBox.width,
    maxY: viewBox.y + viewBox.height,
  }
}

function renderSchematicRecord(
  record: AltiumRecord,
  viewport: SvgViewport,
  options: AltiumSheetSvgOptions,
  context: SchematicRenderContext,
): string | undefined {
  const kind = record.recordKind
  const color = altiumColorToCss(record.getCaseInsensitive("COLOR"), "#1f2937")
  const widthEnum = readSchematicInteger(
    record.getCaseInsensitive("LINEWIDTH"),
    0,
  )
  const hairline =
    widthEnum === 0 &&
    ["5", "6", "7", "8", "10", "11", "12", "13", "14", "27", "37"].includes(
      kind ?? "",
    )
  const metadata = `data-record="${escapeXml(kind ?? "Unknown")}"`
  // TSize widths are 0 (device hairline), 10, 30 and 50 mils. Bus widths
  // use their own 20/30/50/70-mil table. One schematic unit is 10 mils.
  // Resolve device hairlines at export time. Depending on vector-effect alone
  // makes rasterizers such as resvg scale them with the document coordinates.
  const lineWidth = hairline
    ? getSvgHairlineWidth(viewport)
    : ((kind === "26" ? [2, 3, 5, 7] : [1, 1, 3, 5])[widthEnum] ?? 1)

  if (kind === "5") {
    const points = getSchematicIndexedPoints(record)
    if (points.length < 4) return undefined
    const path = renderSchematicBezierPath(points, viewport)
    if (!path) return undefined
    return `<path ${metadata} d="${path}" fill="none" stroke="${color}" stroke-width="${formatSvgNumber(lineWidth)}"/>`
  }

  if (kind === "6" || kind === "26" || kind === "27" || kind === "7") {
    const points = getSchematicIndexedPoints(record)
    if (points.length < 2) return undefined
    const polygon = kind === "7"
    const tag = polygon ? "polygon" : "polyline"
    const fill =
      polygon && record.getBoolean("ISSOLID") === true
        ? altiumColorToCss(record.getCaseInsensitive("AREACOLOR"), "none")
        : "none"
    const strokeWidth = lineWidth
    const line = `<${tag} points="${pointsToSvg(points, viewport)}" fill="${fill}" stroke="${color}" stroke-width="${formatSvgNumber(strokeWidth)}"/>`
    const ends = kind === "6" ? renderLineEndShapes(record, points, viewport, color, strokeWidth) : ""
    return ends ? `<g ${metadata}>${line}${ends}</g>` : line.replace(`<${tag} `, `<${tag} ${metadata} `)
  }

  if (kind === "13" || kind === "37") {
    const location = getSchematicLocationIfPresent(record)
    const corner = getSchematicCornerIfPresent(record)
    if (!location || !corner) return undefined
    return `<line ${metadata} x1="${formatSvgNumber(viewport.toX(location.x))}" y1="${formatSvgNumber(viewport.toY(location.y))}" x2="${formatSvgNumber(viewport.toX(corner.x))}" y2="${formatSvgNumber(viewport.toY(corner.y))}" stroke="${color}" stroke-width="${formatSvgNumber(lineWidth)}"/>`
  }

  if (kind === "10" || kind === "14") {
    return renderSchematicRectangle(
      record,
      viewport,
      metadata,
      color,
      lineWidth,
    )
  }

  if (kind === "15") {
    return renderSchematicSheetSymbol({ context, metadata, record, viewport })
  }

  if (kind === "16") {
    return renderSchematicSheetEntry({ context, metadata, record, viewport })
  }

  if (kind === "8") {
    const center = getSchematicLocation(record)
    const radiusX = getSchematicCoordinate(record, {
      key: "RADIUS",
      fallback: 1,
    })
    const radiusY = getSchematicCoordinate(record, {
      key: "SECONDARYRADIUS",
      fallback: radiusX,
    })
    return `<ellipse ${metadata} cx="${formatSvgNumber(viewport.toX(center.x))}" cy="${formatSvgNumber(viewport.toY(center.y))}" rx="${formatSvgNumber(radiusX)}" ry="${formatSvgNumber(radiusY)}" fill="${record.getBoolean("ISSOLID") ? altiumColorToCss(record.getCaseInsensitive("AREACOLOR"), "none") : "none"}" stroke="${color}" stroke-width="${formatSvgNumber(lineWidth)}"/>`
  }

  if (kind === "11" || kind === "12") {
    const center = getSchematicLocation(record)
    const radius = getSchematicCoordinate(record, {
      key: "RADIUS",
      fallback: 1,
    })
    const startAngleDegrees = Number(
      record.getCaseInsensitive("STARTANGLE") ?? 0,
    )
    const endAngleDegrees = Number(record.getCaseInsensitive("ENDANGLE") ?? 360)
    const points = approximateAltiumArc({
      center,
      radius,
      startAngleDegrees,
      endAngleDegrees,
    })
    return `<polyline ${metadata} points="${pointsToSvg(points, viewport)}" fill="none" stroke="${color}" stroke-width="${formatSvgNumber(lineWidth)}"/>`
  }

  if (kind === "2") {
    return renderSchematicPin(record, {
      color,
      metadata,
      options,
      sheetRecord: context.sheetRecord,
      viewport,
    })
  }

  if (kind === "29") {
    const location = getSchematicLocation(record)
    const radius = Math.max(
      Number(record.getCaseInsensitive("SIZE") ?? 1) * 1.8,
      1.5,
    )
    // A junction takes the colour of the wires it joins, not its stored colour.
    const wire = findWireThrough(context.records, location)
    const fill = wire ? altiumColorToCss(wire.getCaseInsensitive("COLOR"), color) : color
    return `<circle ${metadata} cx="${formatSvgNumber(viewport.toX(location.x))}" cy="${formatSvgNumber(viewport.toY(location.y))}" r="${formatSvgNumber(radius)}" fill="${fill}"/>`
  }

  if (kind === "22") {
    const location = getSchematicLocation(record)
    const x = viewport.toX(location.x)
    const y = viewport.toY(location.y)
    const radius = 4
    return `<path ${metadata} d="M ${formatSvgNumber(x - radius)} ${formatSvgNumber(y - radius)} L ${formatSvgNumber(x + radius)} ${formatSvgNumber(y + radius)} M ${formatSvgNumber(x + radius)} ${formatSvgNumber(y - radius)} L ${formatSvgNumber(x - radius)} ${formatSvgNumber(y + radius)}" fill="none" stroke="${color}" stroke-width="1"/>`
  }

  if (kind === "17") {
    const definitionId = record.getCaseInsensitive("ObjectDefinitionId")
    const graphics = definitionId
      ? context.document?.getObjectDefinitionGraphics(definitionId)
      : undefined
    let customSymbol: string | undefined
    let customSymbolRightEdge: number | undefined
    if (graphics !== undefined && context.document) {
      const location = getSchematicLocation(record)
      const definitionContext: SchematicRenderContext = {
        document: context.document,
        records: context.document.objectDefinitionRecords.filter(
          (child) => child.recordKind !== undefined,
        ),
        sheetRecord: context.sheetRecord,
      }
      const visibleGraphics = graphics
        .filter((child) =>
          ["5", "6", "7", "8", "10", "11", "12", "13", "14"].includes(
            child.recordKind ?? "",
          ),
        )
        .filter((child) =>
          shouldRenderSchematicRecord(child, definitionContext),
        )
      if (visibleGraphics.length > 0) {
        customSymbolRightEdge = Math.max(
          0,
          ...visibleGraphics.map(getSchematicGraphicRightEdge),
        )
      }
      const content = visibleGraphics
        .map(
          (child) =>
            renderSchematicRecord(
              child,
              { ...viewport, toX: (x) => x, toY: (y) => -y },
              options,
              definitionContext,
            ) ?? "",
        )
        .join("")
      customSymbol = `<g transform="translate(${formatSvgNumber(viewport.toX(location.x))} ${formatSvgNumber(viewport.toY(location.y))}) rotate(${-90 * getPowerPortOrientation(record)})">${content}</g>`
    }
    return renderSchematicPowerPort(
      record,
      viewport,
      metadata,
      color,
      context.sheetRecord,
      customSymbol,
      customSymbolRightEdge,
    )
  }

  if (kind === "18") {
    const location = getSchematicLocation(record)
    const x = viewport.toX(location.x)
    const y = viewport.toY(location.y)
    const width = Math.max(
      getSchematicCoordinate(record, { key: "WIDTH", fallback: 16 }),
      10,
    )
    const height = Math.max(
      getSchematicCoordinate(record, { key: "HEIGHT", fallback: 10 }),
      4,
    )
    const halfHeight = height / 2
    const pointDepth = halfHeight
    const direction = getSchematicPortDirection({
      record,
      segments: context.portConnectionSegments ?? [],
      width,
    })
    // Harness ports are always pointed at both ends.
    const harnessPort = Boolean(record.getDecoded("HARNESSTYPE"))
    const pointAtStart = harnessPort || direction.pointAtStart
    const pointAtEnd = harnessPort || direction.pointAtEnd
    const vertical = direction.vertical
    const name = record.getDecoded("NAME") ?? ""
    const font = getSchematicFont({
      record,
      sheetRecord: context.sheetRecord,
    })
    // Harness ports are drawn in harness blue over a grey shadow.
    const isHarness = Boolean(record.getDecoded("HARNESSTYPE"))
    const fillColor = isHarness
      ? "#d5e4ff"
      : altiumColorToCss(record.getCaseInsensitive("AREACOLOR"), "#fff")
    const strokeColor = isHarness ? "#71809b" : color
    const textColor = altiumColorToCss(
      record.getCaseInsensitive("TEXTCOLOR"),
      color,
    )
    const path =
      pointAtStart && pointAtEnd
        ? `M ${formatSvgNumber(x)} ${formatSvgNumber(y)} L ${formatSvgNumber(x + pointDepth)} ${formatSvgNumber(y - halfHeight)} H ${formatSvgNumber(x + width - pointDepth)} L ${formatSvgNumber(x + width)} ${formatSvgNumber(y)} L ${formatSvgNumber(x + width - pointDepth)} ${formatSvgNumber(y + halfHeight)} H ${formatSvgNumber(x + pointDepth)} Z`
        : pointAtStart
          ? `M ${formatSvgNumber(x)} ${formatSvgNumber(y)} L ${formatSvgNumber(x + pointDepth)} ${formatSvgNumber(y - halfHeight)} H ${formatSvgNumber(x + width)} V ${formatSvgNumber(y + halfHeight)} H ${formatSvgNumber(x + pointDepth)} Z`
          : pointAtEnd
            ? `M ${formatSvgNumber(x)} ${formatSvgNumber(y - halfHeight)} H ${formatSvgNumber(x + width - pointDepth)} L ${formatSvgNumber(x + width)} ${formatSvgNumber(y)} L ${formatSvgNumber(x + width - pointDepth)} ${formatSvgNumber(y + halfHeight)} H ${formatSvgNumber(x)} Z`
            : `M ${formatSvgNumber(x)} ${formatSvgNumber(y - halfHeight)} H ${formatSvgNumber(x + width)} V ${formatSvgNumber(y + halfHeight)} H ${formatSvgNumber(x)} Z`
    // ALIGNMENT: 1 = left, 2 = right, otherwise centred; text sits 5 units inside the point.
    const alignment = Math.round(record.getNumber("ALIGNMENT") ?? 0)
    const [textX, textAnchor] =
      alignment === 1
        ? [x + pointDepth + 5, "start"]
        : alignment === 2
          ? [x + width - pointDepth - 5, "end"]
          : [x + width / 2, "middle"]
    const hairline = formatSvgNumber(getSvgHairlineWidth(viewport))
    const shadow = isHarness
      ? `<path d="${path}" transform="translate(0.5 1)" fill="#bac0ca" stroke="#a6acb6" stroke-width="${hairline}"/>`
      : ""
    return `<g ${metadata}${vertical ? ` transform="rotate(-90 ${formatSvgNumber(x)} ${formatSvgNumber(y)})"` : ""}>${shadow}<path d="${path}" fill="${fillColor}" stroke="${strokeColor}" stroke-width="${hairline}"/><text x="${formatSvgNumber(textX)}" y="${formatSvgNumber(y)}" text-anchor="${textAnchor}" dominant-baseline="central" fill="${textColor}" ${font.attributes}>${renderAltiumNegatedText(name)}</text></g>`
  }

  if (
    kind === "4" ||
    kind === "25" ||
    kind === "32" ||
    kind === "33" ||
    kind === "34" ||
    kind === "41"
  ) {
    // A net label names a net and stays visible even when an exporter adds
    // ISHIDDEN. Parameters/designators can be hidden.
    if (kind !== "25" && record.getBoolean("ISHIDDEN") && !options.showHidden)
      return undefined
    if (options.showText === false) return undefined
    // A pin's parameters (HiddenNetName of a hidden power pin) have no place on the sheet: Altium
    // does not draw them.
    if (kind === "41" && getParentSchematicRecord(record, context)?.recordKind === "2")
      return undefined
    const location = getSchematicLocation(record)
    const x = viewport.toX(location.x)
    const y = viewport.toY(location.y)
    // A parameter's NAME is its label, not its value: one left empty is saved
    // with no TEXT and draws nothing.
    const sourceText =
      kind === "41"
        ? (record.getDecoded("TEXT") ?? "")
        : (record.getDecoded("TEXT") ??
          record.getDecoded("NAME") ??
          record.getDecoded("DESIGNATOR") ??
          "")
    const text = context.document
      ? (resolveSchematicParameterReferenceWithContext({
          currentDate: options.currentDate,
          currentTime: options.currentTime,
          document: context.document,
          documentName: options.documentName,
          project: options.project,
          projectName: options.projectName,
          record,
          reference: sourceText,
          variantName: options.variantName,
          parameters: options.parameters,
        }) ?? sourceText)
      : sourceText
    if (!text) return undefined
    const shownText =
      (kind === "34" && options.channel
        ? formatChannelDesignator(text, options.channel)
        : text) + (kind === "34" ? designatorPartSuffix(record, context) : "")
    const font = getSchematicFont({
      record,
      sheetRecord: context.sheetRecord,
    })
    const positioning = getSchematicTextPositioning(record)
    const renderedText =
      kind === "25" ? renderAltiumNegatedText(shownText) : escapeXml(shownText)
    return `<text ${metadata} x="0" y="0" fill="${color}" ${font.attributes} text-anchor="${positioning.anchor}" dominant-baseline="${positioning.baseline}" transform="translate(${formatSvgNumber(x)} ${formatSvgNumber(y)}) rotate(${formatSvgNumber(positioning.rotation)})">${renderedText}</text>`
  }

  if (kind === "28" || kind === "209") {
    return renderSchematicTextFrame(
      record,
      viewport,
      metadata,
      context.sheetRecord,
    )
  }

  if (kind === "43") {
    return renderSchematicParameterSet({
      record,
      location: getSchematicLocation(record),
      sheetRecord: context.sheetRecord,
      viewport,
      metadata,
      color,
      showText: options.showText !== false,
    })
  }

  if (kind === "30") {
    const rectangle = getSchematicRectangle(record)
    if (!rectangle) return undefined
    const left = viewport.toX(rectangle.minX)
    const top = viewport.toY(rectangle.maxY)
    const width = rectangle.maxX - rectangle.minX
    const height = rectangle.maxY - rectangle.minY
    if (record instanceof AltiumSchImageRecord) {
      const embeddedImage = context.document?.getEmbeddedImageForRecord(record)
      if (embeddedImage) {
        const metafile = embeddedImage.getEnhancedMetafileBytes()
        let dataUrl: string | undefined
        if (metafile) {
          dataUrl = serializeWindowsEnhancedMetafileToDataUrl(metafile)
        }
        if (dataUrl === undefined) {
          dataUrl = embeddedImage.getDataUrl()
        }

        let preserveAspectRatio = "xMidYMid meet"
        if (record.getBoolean("KEEPASPECT") === false) {
          preserveAspectRatio = "none"
        }
        return `<image ${metadata} x="${formatSvgNumber(left)}" y="${formatSvgNumber(top)}" width="${formatSvgNumber(width)}" height="${formatSvgNumber(height)}" xlink:href="${dataUrl}" preserveAspectRatio="${preserveAspectRatio}"/>`
      }
    }
    return `<g ${metadata}><rect x="${formatSvgNumber(left)}" y="${formatSvgNumber(top)}" width="${formatSvgNumber(width)}" height="${formatSvgNumber(height)}" fill="#f1f5f9" stroke="#64748b"/><path d="M ${formatSvgNumber(left)} ${formatSvgNumber(top)} l ${formatSvgNumber(width)} ${formatSvgNumber(height)} M ${formatSvgNumber(left + width)} ${formatSvgNumber(top)} l ${formatSvgNumber(-width)} ${formatSvgNumber(height)}" stroke="#94a3b8"/></g>`
  }

  return undefined
}

function renderSchematicBezierPath(
  points: SvgPoint[],
  viewport: SvgViewport,
): string | undefined {
  const startPoint = points[0]
  if (!startPoint || points.length < 4) return undefined

  const commands = [
    `M ${formatSvgNumber(viewport.toX(startPoint.x))} ${formatSvgNumber(viewport.toY(startPoint.y))}`,
  ]
  for (let index = 1; index + 2 < points.length; index += 3) {
    const controlPoint1 = points[index]
    const controlPoint2 = points[index + 1]
    const endPoint = points[index + 2]
    if (!controlPoint1 || !controlPoint2 || !endPoint) break
    commands.push(
      `C ${formatSvgNumber(viewport.toX(controlPoint1.x))} ${formatSvgNumber(viewport.toY(controlPoint1.y))} ${formatSvgNumber(viewport.toX(controlPoint2.x))} ${formatSvgNumber(viewport.toY(controlPoint2.y))} ${formatSvgNumber(viewport.toX(endPoint.x))} ${formatSvgNumber(viewport.toY(endPoint.y))}`,
    )
  }

  return commands.length > 1 ? commands.join(" ") : undefined
}

function renderSchematicRectangle(
  record: AltiumRecord,
  viewport: SvgViewport,
  metadata: string,
  color: string,
  lineWidth: number,
): string | undefined {
  const rectangle = getSchematicRectangle(record)
  if (!rectangle) return undefined
  const left = viewport.toX(rectangle.minX)
  const top = viewport.toY(rectangle.maxY)
  const width = rectangle.maxX - rectangle.minX
  const height = rectangle.maxY - rectangle.minY
  const radius = Number(record.getCaseInsensitive("CORNERXRADIUS") ?? 0)
  const fill = record.getBoolean("ISSOLID")
    ? altiumColorToCss(record.getCaseInsensitive("AREACOLOR"), "#fff")
    : "none"
  return `<rect ${metadata} x="${formatSvgNumber(left)}" y="${formatSvgNumber(top)}" width="${formatSvgNumber(width)}" height="${formatSvgNumber(height)}" rx="${formatSvgNumber(radius)}" fill="${fill}" stroke="${color}" stroke-width="${formatSvgNumber(lineWidth)}"/>`
}

function renderSchematicPinText(params: {
  anchor: "start" | "end"
  color: string
  dominantBaseline: "central" | "text-after-edge"
  fontAttributes: string
  clockwiseRotationDegrees: number
  svgPosition: SvgPoint
  text: string
  useAltiumNegation?: boolean
}): string {
  const {
    anchor,
    color,
    dominantBaseline,
    fontAttributes,
    clockwiseRotationDegrees,
    svgPosition,
    text,
    useAltiumNegation,
  } = params
  if (!text) return ""

  const renderedText = useAltiumNegation
    ? renderAltiumNegatedText(text)
    : escapeXml(text)
  return `<text x="0" y="0" fill="${color}" ${fontAttributes} text-anchor="${anchor}" dominant-baseline="${dominantBaseline}" transform="translate(${formatSvgNumber(svgPosition.x)} ${formatSvgNumber(svgPosition.y)}) rotate(${formatSvgNumber(clockwiseRotationDegrees)})">${renderedText}</text>`
}

function renderSchematicPin(
  record: AltiumRecord,
  context: SchematicPinRenderContext,
): string {
  const { color, metadata, options, sheetRecord, viewport } = context
  const location = getSchematicLocation(record)
  const length = Math.max(
    getSchematicCoordinate(record, { key: "PINLENGTH", fallback: 10 }),
    0,
  )
  const pinConglomerate = record.getNumber("PINCONGLOMERATE")
  const orientation =
    (pinConglomerate ?? Number(record.getCaseInsensitive("ORIENTATION") ?? 0)) &
    3
  const hidden =
    record.getBoolean("ISHIDDEN") ||
    (pinConglomerate !== undefined && (pinConglomerate & 0x04) !== 0)
  if (hidden && !options.showHidden) {
    return ""
  }
  const direction = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
    { x: 0, y: -1 },
  ][orientation] ?? { x: 1, y: 0 }
  const end = {
    x: location.x + direction.x * length,
    y: location.y + direction.y * length,
  }
  const name = record.getDecoded("NAME") ?? ""
  const designator = record.getDecoded("DESIGNATOR") ?? ""
  const showName =
    pinConglomerate === undefined || (pinConglomerate & 0x08) !== 0
  const showDesignator =
    pinConglomerate === undefined || (pinConglomerate & 0x10) !== 0
  const body = {
    x: viewport.toX(location.x),
    y: viewport.toY(location.y),
  }
  const connection = {
    x: viewport.toX(end.x),
    y: viewport.toY(end.y),
  }
  const screenDirection = {
    x: direction.x,
    y: -direction.y,
  }
  const pinEdgeSymbols = renderSchematicPinEdgeSymbols({
    bodyPosition: body,
    color,
    hasClockSymbol: record.getNumber("SYMBOL_INNEREDGE") === 3,
    hasInversionSymbol: record.getNumber("SYMBOL_OUTEREDGE") === 1,
    screenDirection,
  })
  const clockwiseRotationDegrees =
    orientation === 1 || orientation === 3 ? -90 : 0
  const directionMatchesText = orientation === 0 || orientation === 1
  const designatorAnchor = directionMatchesText ? "start" : "end"
  const nameAnchor = directionMatchesText ? "end" : "start"
  const textSettings = (kind: "NAME" | "DESIGNATOR") => {
    const flags = readSchematicInteger(
      record.getCaseInsensitive(`PIN${kind}_POSITIONCONGLOMERATE`),
      0,
    )
    const customMargin = getSchematicCoordinate(record, {
      key: `${kind}_CUSTOMPOSITION_MARGIN`,
      fallback: 0,
    })
    // Native name margins increase the 2-unit inward gap. Designator margins
    // measure outward from the body; the two fields use opposite directions.
    return {
      margin:
        (flags & 1) !== 0
          ? kind === "NAME"
            ? -2 - customMargin
            : customMargin
          : kind === "NAME"
            ? -7
            : 9,
      color:
        (flags & 16) !== 0
          ? altiumColorToCss(
              record.getCaseInsensitive(`${kind}_CUSTOMCOLOR`),
              "#000000",
            )
          : color,
    }
  }
  const nameSettings = textSettings("NAME")
  const designatorSettings = textSettings("DESIGNATOR")
  const designatorPosition = {
    x: body.x + screenDirection.x * designatorSettings.margin,
    y: body.y + screenDirection.y * designatorSettings.margin,
  }
  const namePosition = {
    x: body.x + screenDirection.x * nameSettings.margin,
    y: body.y + screenDirection.y * nameSettings.margin,
  }
  const designatorFont = getSchematicFont({
    pinText: "DESIGNATOR",
    record,
    sheetRecord,
  })
  const nameFont = getSchematicFont({
    pinText: "NAME",
    record,
    sheetRecord,
  })
  const designatorSvg =
    showDesignator && options.showText !== false
      ? renderSchematicPinText({
          anchor: designatorAnchor,
          color: designatorSettings.color,
          dominantBaseline: "text-after-edge",
          fontAttributes: designatorFont.attributes,
          clockwiseRotationDegrees,
          svgPosition: designatorPosition,
          text: designator,
        })
      : ""
  const nameSvg =
    showName && options.showText !== false
      ? renderSchematicPinText({
          anchor: nameAnchor,
          color: nameSettings.color,
          dominantBaseline: "central",
          fontAttributes: nameFont.attributes,
          clockwiseRotationDegrees,
          svgPosition: namePosition,
          text: name,
          useAltiumNegation: true,
        })
      : ""

  const electricalSymbol = renderSchematicPinElectricalSymbol({
    bodyPosition: body,
    color,
    electricalType: readSchematicInteger(
      record.getCaseInsensitive("ELECTRICAL"),
      0,
    ),
    screenDirection,
  })
  return `<g ${metadata}><line x1="${formatSvgNumber(pinEdgeSymbols.lineStartPosition.x)}" y1="${formatSvgNumber(pinEdgeSymbols.lineStartPosition.y)}" x2="${formatSvgNumber(connection.x)}" y2="${formatSvgNumber(connection.y)}" stroke="${color}" stroke-width="1"/>${pinEdgeSymbols.svg}${electricalSymbol}${designatorSvg}${nameSvg}</g>`
}

// A polyline's end shapes (STARTLINESHAPE / ENDLINESHAPE): 1 arrow, 2 solid arrow, 3 tail, 4 solid
// tail, 5 circle, 6 square; LINESHAPESIZE 0-3 = extra small to large.
const LINE_SHAPE_SIZES = [3, 5, 7, 10]

function renderLineEndShapes(
  record: AltiumRecord,
  points: SvgPoint[],
  viewport: SvgViewport,
  color: string,
  strokeWidth: number,
): string {
  const size = LINE_SHAPE_SIZES[Math.min(Math.max(Math.round(record.getNumber("LINESHAPESIZE") ?? 0), 0), 3)]!
  const out: string[] = []
  const ends: [number, SvgPoint, SvgPoint][] = [
    [Math.round(record.getNumber("STARTLINESHAPE") ?? 0), points[0]!, points[1]!],
    [Math.round(record.getNumber("ENDLINESHAPE") ?? 0), points[points.length - 1]!, points[points.length - 2]!],
  ]
  for (const [shape, tip, from] of ends) {
    if (shape <= 0 || shape > 6) continue
    const length = Math.hypot(tip.x - from.x, tip.y - from.y)
    if (length === 0) continue
    // Sheet units: along points back from the tip into the line, across is perpendicular to it.
    const ux = (from.x - tip.x) / length
    const uy = (from.y - tip.y) / length
    const at = (along: number, across: number) =>
      `${formatSvgNumber(viewport.toX(tip.x + ux * along - uy * across))} ${formatSvgNumber(viewport.toY(tip.y + uy * along + ux * across))}`
    const solid = shape === 2 || shape === 4
    const paint = solid ? `fill="${color}" stroke="${color}"` : `fill="none" stroke="${color}"`
    const width = `stroke-width="${formatSvgNumber(strokeWidth)}" stroke-linejoin="miter"`
    const half = size / 2
    if (shape === 1) out.push(`<path d="M ${at(size, -half)} L ${at(0, 0)} L ${at(size, half)}" ${paint} ${width}/>`)
    else if (shape === 2) out.push(`<path d="M ${at(size, -half)} L ${at(0, 0)} L ${at(size, half)} Z" ${paint} ${width}/>`)
    else if (shape === 3 || shape === 4)
      out.push(`<path d="M ${at(0, -half)} L ${at(half, 0)} L ${at(0, half)}${solid ? ` L ${at(size, half)} L ${at(size + half, 0)} L ${at(size, -half)} Z` : ` M ${at(half, -half)} L ${at(size, 0)} L ${at(half, half)}`}" ${paint} ${width}/>`)
    else if (shape === 5)
      out.push(`<circle cx="${formatSvgNumber(viewport.toX(tip.x))}" cy="${formatSvgNumber(viewport.toY(tip.y))}" r="${formatSvgNumber(half)}" fill="${color}"/>`)
    else out.push(`<path d="M ${at(-half, -half)} L ${at(half, -half)} L ${at(half, half)} L ${at(-half, half)} Z" fill="${color}"/>`)
  }
  return out.join("")
}

function getPowerPortOrientation(record: AltiumRecord): number {
  return ((Math.round(record.getNumber("ORIENTATION") ?? 0) % 4) + 4) % 4
}

function renderSchematicPowerPort(
  record: AltiumRecord,
  viewport: SvgViewport,
  metadata: string,
  color: string,
  sheetRecord: AltiumSchSheetRecord | undefined,
  customSymbol?: string,
  customSymbolRightEdge?: number,
): string {
  const location = getSchematicLocation(record)
  const origin = {
    x: viewport.toX(location.x),
    y: viewport.toY(location.y),
  }
  const orientation = getPowerPortOrientation(record)
  const direction = [
    { x: 1, y: 0 },
    { x: 0, y: -1 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
  ][orientation] ?? { x: 1, y: 0 }
  const perpendicular = { x: -direction.y, y: direction.x }
  const point = (along: number, across = 0): SvgPoint => ({
    x: origin.x + direction.x * along + perpendicular.x * across,
    y: origin.y + direction.y * along + perpendicular.y * across,
  })
  const svgPoint = (value: SvgPoint): string =>
    `${formatSvgNumber(value.x)} ${formatSvgNumber(value.y)}`
  // A missing STYLE is 0: circle (power port), left (off-sheet connector).
  const style = Math.round(Number(record.getCaseInsensitive("STYLE") ?? 0))
  let symbol: string
  let labelDistance: number
  const stroke = `fill="none" stroke="${color}" stroke-width="1"`

  if (record.getBoolean("ISCROSSSHEETCONNECTOR")) {
    // Off-sheet connector: two chevrons. Style 0 (left) points back at the wire end, 1 (right) away from
    // it; both turn with the orientation like any power object.
    const tips = style === 1 ? [3, 8] : [0, 5]
    const back = style === 1 ? -3 : 3
    symbol = `<path d="${tips.map(t => `M ${svgPoint(point(t + back, -3))} L ${svgPoint(point(t))} L ${svgPoint(point(t + back, 3))}`).join(" ")}" ${stroke}/>`
    labelDistance = 11
  } else if (style === 0) {
    symbol = `<path d="M ${svgPoint(origin)} L ${svgPoint(point(5))}" ${stroke}/><circle cx="${formatSvgNumber(point(7.5).x)}" cy="${formatSvgNumber(point(7.5).y)}" r="2.5" ${stroke}/>`
    labelDistance = 13
  } else if (style === 3) {
    symbol = `<path d="M ${svgPoint(origin)} L ${svgPoint(point(6))} M ${svgPoint(point(6, -6))} Q ${svgPoint(point(3, -3))} ${svgPoint(point(6, 0))} Q ${svgPoint(point(9, 3))} ${svgPoint(point(6, 6))}" ${stroke}/>`
    labelDistance = 12
  } else if (style === 2) {
    const stemEnd = point(8)
    symbol = `<path d="M ${svgPoint(origin)} L ${svgPoint(stemEnd)} M ${svgPoint(point(8, -5))} L ${svgPoint(point(8, 5))}" fill="none" stroke="${color}" stroke-width="1"/>`
    labelDistance = 12
  } else if (style === 5) {
    symbol = `<path d="M ${svgPoint(origin)} L ${svgPoint(point(4))} M ${svgPoint(point(4, -7))} L ${svgPoint(point(4, 7))} L ${svgPoint(point(12))} Z" fill="none" stroke="${color}" stroke-width="1"/>`
    labelDistance = 16
  } else if (style === 4) {
    symbol = `<path d="M ${svgPoint(origin)} L ${svgPoint(point(4))} M ${svgPoint(point(4, -7))} L ${svgPoint(point(4, 7))} M ${svgPoint(point(8, -4.5))} L ${svgPoint(point(8, 4.5))} M ${svgPoint(point(12, -2))} L ${svgPoint(point(12, 2))}" fill="none" stroke="${color}" stroke-width="1"/>`
    labelDistance = 16
  } else if (style === 6) {
    symbol = `<path d="M ${svgPoint(origin)} L ${svgPoint(point(4))} M ${svgPoint(point(4, -7))} L ${svgPoint(point(4, 7))} M ${svgPoint(point(4, -7))} L ${svgPoint(point(9, -9))} M ${svgPoint(point(4))} L ${svgPoint(point(9, -2))} M ${svgPoint(point(4, 7))} L ${svgPoint(point(9, 5))}" fill="none" stroke="${color}" stroke-width="1"/>`
    labelDistance = 14
  } else if (style === 1) {
    // Arrow: a 4.1-unit stem, then a hollow triangle.
    symbol = `<path d="M ${svgPoint(origin)} L ${svgPoint(point(4.1))}" fill="none" stroke="${color}" stroke-width="1"/><path d="M ${svgPoint(point(4.1, -3))} L ${svgPoint(point(10))} L ${svgPoint(point(4.1, 3))} Z" fill="none" stroke="${color}" stroke-width="1"/>`
    labelDistance = 12
  } else {
    symbol = `<path d="M ${svgPoint(origin)} L ${svgPoint(point(10, -5))} L ${svgPoint(point(10, 5))} Z" fill="${color}"/>`
    labelDistance = 14
  }

  if (customSymbol !== undefined) {
    symbol = customSymbol
    // Native custom power labels follow the graphics, with a 2-unit gap.
    // STYLE describes the fallback symbol, not the custom definition's size.
    if (customSymbolRightEdge !== undefined) {
      labelDistance = customSymbolRightEdge + 2
    }
  }

  const text = record.getDecoded("TEXT") ?? record.getDecoded("NAME") ?? ""
  const showNetName = record.getBoolean("SHOWNETNAME") !== false
  if (!text || !showNetName) return `<g ${metadata}>${symbol}</g>`

  const font = getSchematicFont({
    inheritSystemFont: false,
    record,
    sheetRecord,
  })
  const label = point(labelDistance)
  const vertical = direction.y !== 0
  const textAnchor = vertical ? "middle" : direction.x > 0 ? "start" : "end"
  const baseline = vertical ? (direction.y > 0 ? "hanging" : "auto") : "central"
  return `<g ${metadata}>${symbol}<text x="${formatSvgNumber(label.x)}" y="${formatSvgNumber(label.y)}" text-anchor="${textAnchor}" dominant-baseline="${baseline}" fill="${color}" ${font.attributes}>${renderAltiumNegatedText(text)}</text></g>`
}

function renderSchematicTextFrame(
  record: AltiumRecord,
  viewport: SvgViewport,
  metadata: string,
  sheetRecord: AltiumSchSheetRecord | undefined,
): string | undefined {
  const rectangle = getSchematicRectangle(record)
  if (!rectangle) return undefined
  const text = decodeSchematicMultilineText(record.getDecoded("TEXT") ?? "")
  if (!text) return undefined

  const left = viewport.toX(rectangle.minX)
  const top = viewport.toY(rectangle.maxY)
  const width = rectangle.maxX - rectangle.minX
  const height = rectangle.maxY - rectangle.minY
  const font = getSchematicFont({
    record,
    sheetRecord,
  })
  const margin = Math.max(
    getSchematicCoordinate(record, { key: "TEXTMARGIN", fallback: 0 }),
    0,
  )
  const availableWidth = Math.max(width - margin * 2, font.size)
  const availableHeight = Math.max(height - margin * 2, font.size)
  const lines =
    record.getBoolean("WORDWRAP") === false
      ? text.split("\n")
      : wrapSchematicText(text, availableWidth, font.size, font.family)
  const lineHeight = font.size
  const clip = record.getBoolean("CLIPTORECT") !== false
  const visibleLines = clip
    ? lines.slice(0, Math.max(Math.ceil(availableHeight / lineHeight), 1))
    : lines
  const alignment = Number(record.getCaseInsensitive("ALIGNMENT") ?? 1)
  const anchor = alignment === 2 ? "middle" : alignment === 3 ? "end" : "start"
  const x =
    anchor === "middle"
      ? left + width / 2
      : anchor === "end"
        ? left + width - margin
        : left + margin
  const color = altiumColorToCss(
    record.getCaseInsensitive("TEXTCOLOR") ??
      record.getCaseInsensitive("COLOR"),
    "#1f2937",
  )
  const uniqueId = (record.getDecoded("UNIQUEID") ?? `${left}-${top}`).replace(
    /[^a-z0-9_-]/giu,
    "-",
  )
  const clipId = `altium-text-frame-${uniqueId}`
  const tspans = visibleLines
    .map(
      (line, index) =>
        `<tspan x="${formatSvgNumber(x)}" y="${formatSvgNumber(top + margin + font.size + index * lineHeight)}">${escapeXml(line)}</tspan>`,
    )
    .join("")
  const isSolid = record.getBoolean("ISSOLID") === true
  const showBorder = record.getBoolean("SHOWBORDER") === true
  const background =
    isSolid || showBorder
      ? `<rect x="${formatSvgNumber(left)}" y="${formatSvgNumber(top)}" width="${formatSvgNumber(width)}" height="${formatSvgNumber(height)}" fill="${isSolid ? altiumColorToCss(record.getCaseInsensitive("AREACOLOR"), "#fff") : "none"}" stroke="${showBorder ? altiumColorToCss(record.getCaseInsensitive("COLOR"), color) : "none"}"/>`
      : ""

  return `<g ${metadata}>${background}${clip ? `<defs><clipPath id="${clipId}"><rect x="${formatSvgNumber(left)}" y="${formatSvgNumber(top)}" width="${formatSvgNumber(width)}" height="${formatSvgNumber(height)}"/></clipPath></defs>` : ""}<text x="${formatSvgNumber(x)}" y="${formatSvgNumber(top + margin + font.size)}" fill="${color}" text-anchor="${anchor}" ${font.attributes}${clip ? ` clip-path="url(#${clipId})"` : ""}>${tspans}</text></g>`
}

function shouldRenderSchematicRecord(
  record: AltiumRecord,
  context: SchematicRenderContext,
): boolean {
  let ownerPartId = record.getNumber("OWNERPARTID")
  let ownerPartDisplayMode = record.getNumber("OWNERPARTDISPLAYMODE")
  let current: AltiumRecord | undefined = record
  const visited = new Set<AltiumRecord>()

  while (current && !visited.has(current)) {
    visited.add(current)
    const parent = getParentSchematicRecord(current, context)
    if (!parent) return true

    if (ownerPartId === undefined || ownerPartId <= 0) {
      ownerPartId = current.getNumber("OWNERPARTID")
    }
    if (ownerPartDisplayMode === undefined) {
      ownerPartDisplayMode = current.getNumber("OWNERPARTDISPLAYMODE")
    }

    if (parent.recordKind === "1" || parent.recordKind === "129") {
      const currentPartId = parent.getNumber("CURRENTPARTID") ?? 1
      const currentDisplayMode = parent.getNumber("DISPLAYMODE") ?? 0
      const partMatches =
        ownerPartId === undefined ||
        ownerPartId <= 0 ||
        ownerPartId === currentPartId
      const displayModeMatches =
        ownerPartId !== undefined && ownerPartId <= 0
          ? true
          : (ownerPartDisplayMode ?? 0) === currentDisplayMode
      return partMatches && displayModeMatches
    }

    current = parent
  }

  return true
}

function getSchematicRecordsInPaintOrder(
  records: AltiumRecord[],
  context: SchematicRenderContext,
): AltiumRecord[] {
  const recordsInPaintOrder = [...records]
  const componentRecordIndexes = new Map<AltiumRecord, number[]>()

  for (const [recordIndex, record] of records.entries()) {
    const component = getOwningSchematicComponent(record, context)
    if (!component) continue

    const indexes = componentRecordIndexes.get(component)
    if (indexes) indexes.push(recordIndex)
    else componentRecordIndexes.set(component, [recordIndex])
  }

  for (const indexes of componentRecordIndexes.values()) {
    const componentRecords = indexes
      .map((index) => records[index])
      .filter((record): record is AltiumRecord => record !== undefined)
    const firstPinIndex = componentRecords.findIndex(
      (record) => record.recordKind === "2",
    )
    if (firstPinIndex < 0) continue

    const lateFilledGraphics = componentRecords
      .slice(firstPinIndex + 1)
      .filter(isFilledSchematicGraphic)
    if (lateFilledGraphics.length === 0) continue

    const backgroundGraphics = lateFilledGraphics.filter(
      (record) => record.getBoolean("TRANSPARENT") === true,
    )
    const foregroundGraphics = lateFilledGraphics.filter(
      (record) => record.getBoolean("TRANSPARENT") !== true,
    )

    const lateFilledGraphicSet = new Set(lateFilledGraphics)
    const reorderedComponentRecords = componentRecords.filter(
      (record) => !lateFilledGraphicSet.has(record),
    )
    const insertionIndex = reorderedComponentRecords.findIndex(
      (record) => record.recordKind === "2",
    )
    reorderedComponentRecords.splice(
      insertionIndex,
      0,
      ...backgroundGraphics,
      ...foregroundGraphics,
    )

    for (const [indexOffset, recordIndex] of indexes.entries()) {
      const record = reorderedComponentRecords[indexOffset]
      if (record) recordsInPaintOrder[recordIndex] = record
    }
  }

  return recordsInPaintOrder
}

function getOwningSchematicComponent(
  record: AltiumRecord,
  context: SchematicRenderContext,
): AltiumRecord | undefined {
  const visited = new Set<AltiumRecord>()
  let parent = getParentSchematicRecord(record, context)

  while (parent && !visited.has(parent)) {
    if (parent.recordKind === "1") return parent
    visited.add(parent)
    parent = getParentSchematicRecord(parent, context)
  }

  return undefined
}

// The outermost component (1) or sheet symbol (15) a record belongs to, if any.
// Altium draws a multi-part component's designator with the shown part's letter: U1A, U1B. PARTCOUNT
// counts the parts plus one.
function designatorPartSuffix(
  record: AltiumRecord,
  context: SchematicRenderContext,
): string {
  const component = getParentSchematicRecord(record, context)
  if (!component || component.recordKind !== "1") return ""
  if ((component.getNumber("PARTCOUNT") ?? 2) - 1 <= 1) return ""
  const part = component.getNumber("CURRENTPARTID") ?? 1
  return part >= 1 && part <= 26 ? String.fromCharCode(64 + part) : ""
}

function getTopLevelOwner(
  record: AltiumRecord,
  context: SchematicRenderContext,
): AltiumRecord | undefined {
  const visited = new Set<AltiumRecord>()
  let owner: AltiumRecord | undefined
  let parent = getParentSchematicRecord(record, context)
  while (parent && !visited.has(parent)) {
    if (parent.recordKind === "1" || parent.recordKind === "15") owner = parent
    visited.add(parent)
    parent = getParentSchematicRecord(parent, context)
  }
  return owner
}

function getParentSchematicRecord(
  record: AltiumRecord,
  context: SchematicRenderContext,
): AltiumRecord | undefined {
  if (context.document) return context.document.getParent(record)

  const ownerIndex = record.getNumber("OWNERINDEX")
  return ownerIndex === undefined || ownerIndex < 0
    ? undefined
    : context.records[ownerIndex]
}

function isFilledSchematicGraphic(record: AltiumRecord): boolean {
  if (record.recordKind === "7") {
    return (
      record.getBoolean("ISSOLID") === true &&
      record.getCaseInsensitive("AREACOLOR") !== undefined
    )
  }

  return (
    (record.recordKind === "8" ||
      record.recordKind === "10" ||
      record.recordKind === "14") &&
    record.getBoolean("ISSOLID") === true
  )
}

function getSchematicTextPositioning(record: AltiumRecord): {
  anchor: "start" | "middle" | "end"
  baseline: "text-after-edge" | "central" | "text-before-edge"
  rotation: number
} {
  const justification = Math.min(
    Math.max(Math.round(record.getNumber("JUSTIFICATION") ?? 0), 0),
    8,
  )
  const orientation =
    ((Math.round(record.getNumber("ORIENTATION") ?? 0) % 4) + 4) % 4
  const column = justification % 3
  const row = Math.floor(justification / 3)
  let anchor: "start" | "middle" | "end" =
    column === 1 ? "middle" : column === 2 ? "end" : "start"

  // Altium keeps text upright for leftwards/downwards orientation and flips
  // horizontal justification instead of rotating the glyphs by 180 degrees.
  if (orientation === 2 || orientation === 3) {
    anchor = anchor === "start" ? "end" : anchor === "end" ? "start" : anchor
  }

  return {
    anchor,
    baseline:
      row === 1
        ? "central"
        : row === 2
          ? "text-before-edge"
          : "text-after-edge",
    rotation: orientation === 1 || orientation === 3 ? -90 : 0,
  }
}

function decodeSchematicMultilineText(text: string): string {
  return text.replaceAll("~1", "\n").replaceAll("\\n", "\n")
}

function wrapSchematicText(
  text: string,
  maximumWidth: number,
  fontSize: number,
  fontFamily: string,
): string[] {
  return text.split("\n").flatMap((paragraph) => {
    if (
      estimateSchematicTextWidth(paragraph, fontSize, fontFamily) <=
      maximumWidth
    ) {
      return [paragraph]
    }
    const words = paragraph.split(/\s+/u)
    const lines: string[] = []
    let line = ""
    for (const word of words) {
      if (!line) {
        line = word
      } else if (
        estimateSchematicTextWidth(`${line} ${word}`, fontSize, fontFamily) <=
        maximumWidth
      ) {
        line = `${line} ${word}`
      } else {
        lines.push(line)
        line = word
      }
    }
    if (line) lines.push(line)
    return lines.length > 0 ? lines : [paragraph]
  })
}

function estimateSchematicTextWidth(
  text: string,
  fontSize: number,
  fontFamily: string,
): number {
  if (/courier|mono/iu.test(fontFamily)) return text.length * fontSize * 0.6
  if (!/times|cambria|serif/iu.test(fontFamily)) {
    return text.length * fontSize * 0.52
  }

  return [...text].reduce((width, character) => {
    const emWidth =
      character === " "
        ? 0.23
        : /[ilI1.,:;!'`|]/u.test(character)
          ? 0.2
          : /[mwMW@%]/u.test(character)
            ? 0.7
            : /[A-Z0-9]/u.test(character)
              ? 0.5
              : 0.4
    return width + emWidth * fontSize
  }, 0)
}

function getSchematicRectangle(record: AltiumRecord): SvgBounds | undefined {
  const location = getSchematicLocationIfPresent(record)
  const corner = getSchematicCornerIfPresent(record)
  if (!location || !corner) return undefined
  return {
    minX: Math.min(location.x, corner.x),
    minY: Math.min(location.y, corner.y),
    maxX: Math.max(location.x, corner.x),
    maxY: Math.max(location.y, corner.y),
  }
}

function getSchematicLocation(record: AltiumRecord): SvgPoint {
  return {
    x: getSchematicCoordinate(record, { key: "LOCATION.X" }),
    y: getSchematicCoordinate(record, { key: "LOCATION.Y" }),
  }
}

function getSchematicLocationIfPresent(
  record: AltiumRecord,
): SvgPoint | undefined {
  if (
    record.getCaseInsensitive("LOCATION.X") === undefined ||
    record.getCaseInsensitive("LOCATION.Y") === undefined
  ) {
    return undefined
  }
  return getSchematicLocation(record)
}

function getSchematicCornerIfPresent(
  record: AltiumRecord,
): SvgPoint | undefined {
  if (
    record.getCaseInsensitive("CORNER.X") === undefined ||
    record.getCaseInsensitive("CORNER.Y") === undefined
  ) {
    return undefined
  }
  return {
    x: getSchematicCoordinate(record, { key: "CORNER.X" }),
    y: getSchematicCoordinate(record, { key: "CORNER.Y" }),
  }
}

// Altium's net colour highlight: a wide band of the net's colour under each of its wires.
function renderNetColorUnderlay(
  document: AltiumSchDoc,
  records: AltiumRecord[],
  viewport: SvgViewport,
  netColors: Record<string, string>,
): string {
  const bands: string[] = []
  for (const record of records) {
    if (record.recordKind !== "27") continue
    const names = document.netGraph.getNetForRecord(record)?.names ?? []
    const name = names.find(n => netColors[n.toLowerCase()] !== undefined)
    if (!name) continue
    const points = getSchematicIndexedPoints(record)
    if (points.length < 2) continue
    bands.push(
      `<polyline data-net-color="${escapeXml(name)}" points="${pointsToSvg(points, viewport)}" fill="none" stroke="${netColors[name.toLowerCase()]}" stroke-width="5.1" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
  }
  return bands.join("")
}

function findWireThrough(records: AltiumRecord[], point: SvgPoint): AltiumRecord | undefined {
  return records.find(record => {
    if (record.recordKind !== "27") return false
    const points = getSchematicIndexedPoints(record)
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!
      const b = points[i]!
      const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
      const within =
        point.x >= Math.min(a.x, b.x) - 0.01 && point.x <= Math.max(a.x, b.x) + 0.01 &&
        point.y >= Math.min(a.y, b.y) - 0.01 && point.y <= Math.max(a.y, b.y) + 0.01
      if (within && Math.abs(cross) < 0.01) return true
    }
    return false
  })
}

// Altium's channel designator format, e.g. "$Component_$ChannelIndex" turns D5 into D5_1 on channel 1.
function formatChannelDesignator(
  designator: string,
  channel: { index: number; name: string; designatorFormat: string },
): string {
  return channel.designatorFormat
    .replaceAll("$Component", designator)
    .replaceAll("$ChannelIndex", String(channel.index))
    .replaceAll("$ChannelAlpha", String.fromCharCode(64 + channel.index))
    .replaceAll("$RoomName", channel.name)
}
