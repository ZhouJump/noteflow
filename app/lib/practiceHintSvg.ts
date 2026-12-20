/**
 * Cached Verovio rendering for the floating practice hint's mini staff.
 *
 * Renders go through the shared serialized Verovio queue in `verovio.ts` and
 * are post-processed with stable hooks and highlight colors. A small LRU cache
 * avoids re-rendering when the hint hides/shows with the same pitches.
 */

import {
  hintNoteLabel,
  hintStaffReferenceLayout,
  type HintStaffFrame,
  type HintStaffMarkerLayout
} from './practiceHint'
import {
  buildHintMusicXml,
  HINT_SVG_CACHE_LIMIT,
  hintMusicXmlKey,
  normalizeHintMidis
} from './practiceHintMusicXml'
import { renderHintMusicXml } from './verovio'

export const HINT_TARGET_COLOR = '#b45309'
export const HINT_WRONG_COLOR = '#dc2626'

const SVG_NS = 'http://www.w3.org/2000/svg'

const cache = new Map<string, string>()

export function getCachedHintSvg(key: string): string | null {
  const cached = cache.get(key)
  if (cached === undefined) return null
  cache.delete(key)
  cache.set(key, cached)
  return cached
}

export function rememberHintSvg(key: string, svg: string): void {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, svg)
  while (cache.size > HINT_SVG_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export function clearHintSvgCache(): void {
  cache.clear()
}

export function hintSvgCacheSize(): number {
  return cache.size
}

function decorateGroup(
  doc: Document,
  prefix: 'target' | 'wrong',
  midis: readonly number[],
  testId: string,
  color: string
): void {
  for (const midi of normalizeHintMidis(midis)) {
    const element = doc.getElementById(`hint-${prefix}-${midi}`)
    if (element === null) continue
    element.setAttribute('data-test', testId)
    element.setAttribute('data-midi', String(midi))
    element.setAttribute('data-label', hintNoteLabel(midi))
    const styled = element as unknown as SVGElement
    styled.style.fill = color
    styled.style.color = color
  }
}

function parseViewBox(value: string | null): { width: number, height: number } | null {
  if (value === null) return null
  const parts = value.trim().split(/[\s,]+/).map(Number)
  if (parts.length !== 4 || parts.some(part => !Number.isFinite(part))) return null
  return { width: parts[2], height: parts[3] }
}

function parseTranslate(value: string | null): { x: number, y: number } {
  if (value === null) return { x: 0, y: 0 }
  const match = /translate\(\s*([-\d.]+)[,\s]+([-\d.]+)\s*\)/.exec(value)
  if (match === null) return { x: 0, y: 0 }
  const x = Number(match[1])
  const y = Number(match[2])
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : { x: 0, y: 0 }
}

interface StaffLinePath {
  startX: number
  endX: number
  y: number
}

function parseStaffLinePath(d: string | null): StaffLinePath | null {
  if (d === null) return null
  const match = /^\s*M\s*([-\d.]+)[,\s]+([-\d.]+)\s*L\s*([-\d.]+)[,\s]+([-\d.]+)/.exec(d)
  if (match === null) return null
  const left = Number(match[1])
  const firstY = Number(match[2])
  const right = Number(match[3])
  const secondY = Number(match[4])
  if (![left, firstY, right, secondY].every(Number.isFinite)) return null
  if (Math.abs(firstY - secondY) > 0.001) return null
  return { startX: left, endX: right, y: firstY }
}

function readStaffFrame(doc: Document): HintStaffFrame | null {
  const outerViewBox = parseViewBox(doc.documentElement.getAttribute('viewBox'))
  const innerSvg = doc.querySelector('svg.definition-scale')
  const innerViewBox = parseViewBox(innerSvg?.getAttribute('viewBox') ?? null)
  const staff = doc.querySelector('g.staff')
  if (outerViewBox === null || innerViewBox === null || staff === null) return null
  const lines: StaffLinePath[] = []
  for (const child of Array.from(staff.children)) {
    if (child.tagName.toLowerCase() !== 'path') continue
    const parsed = parseStaffLinePath(child.getAttribute('d'))
    if (parsed !== null) lines.push(parsed)
  }
  lines.sort((left, right) => left.y - right.y)
  if (lines.length < 5) return null
  const staffLines = lines.slice(0, 5)
  const pageMargin = doc.querySelector('g.page-margin')
  const page = parseTranslate(pageMargin?.getAttribute('transform') ?? null)
  return {
    outerViewBox,
    innerViewBox,
    pageOffsetY: page.y,
    staffLineYs: staffLines.map(line => line.y),
    staffStartX: Math.min(...staffLines.map(line => line.startX)),
    staffEndX: Math.max(...staffLines.map(line => line.endX))
  }
}

function numberText(value: number): string {
  return String(Math.round(value * 100) / 100)
}

function svgElement(doc: Document, tag: string, attributes: Record<string, string>): Element {
  const element = doc.createElementNS(SVG_NS, tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  return element
}

function buildStaffMarker(doc: Document, marker: HintStaffMarkerLayout): Element {
  const group = svgElement(doc, 'g', {
    'data-test': marker.note === 'C' ? 'practice-hint-c' : 'practice-hint-g',
    'data-midi': String(marker.midi),
    'data-label': marker.label,
    'data-staff-y': numberText(marker.y),
    'data-normalized-y': marker.normalizedY.toFixed(4),
    'data-staff-position': marker.staffPosition
  })
  const badge = svgElement(doc, 'rect', {
    x: numberText(marker.badge.x),
    y: numberText(marker.badge.y),
    width: numberText(marker.badge.width),
    height: numberText(marker.badge.height),
    rx: numberText(marker.badge.radius),
    fill: '#f8fafc',
    // Inline style wins over Verovio's `rect { stroke: currentColor }` rule.
    style: `stroke:#94a3b8;stroke-width:${numberText(marker.badge.strokeWidth)}`
  })
  const label = svgElement(doc, 'text', {
    'x': numberText(marker.labelBox.x),
    'y': numberText(marker.labelBox.y),
    'text-anchor': 'middle',
    'dominant-baseline': 'central',
    'font-family': 'Arial, Helvetica, sans-serif',
    'font-size': numberText(marker.labelBox.fontSize),
    'font-weight': '600',
    'fill': '#475569'
  })
  label.textContent = marker.label
  const connector = svgElement(doc, 'line', {
    'data-test': 'practice-hint-connector',
    'x1': numberText(marker.connector.x1),
    'y1': numberText(marker.connector.y),
    'x2': numberText(marker.connector.x2),
    'y2': numberText(marker.connector.y),
    'stroke': '#94a3b8',
    'stroke-width': numberText(marker.connector.width),
    'stroke-dasharray': `${numberText(marker.connector.dash)} ${numberText(marker.connector.gap)}`,
    'stroke-linecap': 'round'
  })
  const endpoint = svgElement(doc, 'circle', {
    cx: numberText(marker.endpoint.cx),
    cy: numberText(marker.endpoint.cy),
    r: numberText(marker.endpoint.radius),
    fill: '#64748b',
    stroke: 'none'
  })
  group.append(badge, label, connector, endpoint)
  return group
}

function decorateStaffReference(doc: Document): void {
  const frame = readStaffFrame(doc)
  if (frame === null) return
  const layout = hintStaffReferenceLayout(frame)
  if (layout.length === 0) return
  const staff = doc.querySelector('g.staff')
  const host = staff?.parentNode
  if (!(host instanceof Element)) return
  // The part label ("Hint") only reserves left margin; remove it so the C/G
  // marker column can use that space without overlapping stray text.
  doc.querySelector('g.label')?.remove()
  const existing = doc.querySelector('[data-test="practice-hint-cg-column"]')
  existing?.remove()
  const group = svgElement(doc, 'g', {
    'class': 'practice-hint-reference',
    'data-test': 'practice-hint-cg-column'
  })
  for (const marker of layout) group.append(buildStaffMarker(doc, marker))
  host.append(group)
}

/** Add target/wrong hooks and colors to a Verovio hint SVG string. */
export function decorateHintSvg(
  rawSvg: string,
  targetMidis: readonly number[],
  wrongMidis: readonly number[]
): string {
  if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return rawSvg
  try {
    const doc = new DOMParser().parseFromString(rawSvg, 'image/svg+xml')
    if (doc.querySelector('parsererror') !== null) return rawSvg
    decorateGroup(doc, 'target', targetMidis, 'practice-hint-target', HINT_TARGET_COLOR)
    decorateGroup(doc, 'wrong', wrongMidis, 'practice-hint-wrong', HINT_WRONG_COLOR)
    decorateStaffReference(doc)
    return new XMLSerializer().serializeToString(doc.documentElement)
  } catch {
    return rawSvg
  }
}

/** Load a decorated mini-staff SVG, using the bounded cache when available. */
export async function loadHintStaffSvg(
  targetMidis: readonly number[],
  wrongMidis: readonly number[]
): Promise<string> {
  const key = hintMusicXmlKey(targetMidis, wrongMidis)
  const cached = getCachedHintSvg(key)
  if (cached !== null) return cached
  const xml = buildHintMusicXml(targetMidis, wrongMidis)
  const raw = await renderHintMusicXml(xml)
  const decorated = decorateHintSvg(raw, targetMidis, wrongMidis)
  rememberHintSvg(key, decorated)
  return decorated
}
