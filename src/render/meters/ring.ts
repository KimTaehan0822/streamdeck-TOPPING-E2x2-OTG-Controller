// "Level arc": a round gauge for dials only (mockup approved 2026-12-04, after a sound level meter screen).
// A half circle: fixed scale ticks outside (the clean version has none and a bigger circle), the live level as one
// continuous coloured arc inside them, the fader as a blue arc with a dot inside that, the fader value (large) in the
// middle, the name under the circle. The live level is shown by the arc only (no number).
import { fitSize, fitText, frame, plainText, textWidth } from '../svg.js'
import { MUTED_RED, clamp01, n, safeDb, type MeterInput } from './types.js'

const BG = '#0b0f14'
const TRACK = '#1c232c'
const GREY = '#666'
const BLUE = '#4a9eff'
const SWEEP = 180
const CX = 100
const CY = 84
// Live level scale -60..0 dBFS, coloured by zone; the fader follows the TOPPING range, -60..+12 dB (or a plain 0..1 gain).
const levelFrac = (db: number) => clamp01((safeDb(db) + 60) / 60)
const faderFrac = (f: MeterInput['fader']) => (f === undefined ? undefined : 'db' in f ? clamp01((safeDb(f.db) + 60) / 72) : clamp01(f.linear))
const ZONES: [number, number, string][] = [
	[0, levelFrac(-18), '#34c759'],
	[levelFrac(-18), levelFrac(-6), '#ffcc00'],
	[levelFrac(-6), 1, '#ff3b30'],
]

const ang = (f: number) => ((-SWEEP / 2 + SWEEP * f) * Math.PI) / 180
const pt = (r: number, f: number): [number, number] => [CX + r * Math.sin(ang(f)), CY - r * Math.cos(ang(f))]
function arc(r: number, f0: number, f1: number, color: string, width: number, cap: 'butt' | 'round' = 'butt'): string {
	const [x0, y0] = pt(r, f0)
	const [x1, y1] = pt(r, f1)
	const large = (f1 - f0) * SWEEP > 180 ? 1 : 0
	return `<path d="M${n(x0)} ${n(y0)} A${r} ${r} 0 ${large} 1 ${n(x1)} ${n(y1)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="${cap}"/>`
}

interface Look {
	/** Outer radius of the level arc's band; the scale (if any) sits outside it. */
	r: number
	scale: boolean
	/** Largest size of the fader value. */
	big: number
}

function draw(look: Look, v: MeterInput): string {
	const { r: R, scale } = look
	let b = `<rect width="200" height="100" fill="${BG}"/>`
	// Fixed scale: a tick every 5 dB (longer every 10 dB, red from -5 dB up), a small number every 10 dB.
	if (scale)
		for (let db = -60; db <= 0; db += 5) {
			const f = levelFrac(db)
			const [x1, y1] = pt(R + (db % 10 === 0 ? 0 : 2.5), f)
			const [x2, y2] = pt(R + 6, f)
			b += `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${db >= -6 ? '#a33' : '#6b7480'}" stroke-width="1.8"/>`
			if (db % 10 === 0) {
				const [lx, ly] = pt(R + 12.5, f)
				b += plainText(n(lx), n(ly + 3.5), String(-db), { size: 10, fill: db >= -6 ? '#d55' : '#8b95a1' })
			}
		}
	// Live level: one unbroken arc from the start, split only where its colour changes.
	const lit = levelFrac(Math.max(safeDb(v.leftDb), safeDb(v.rightDb)))
	b += arc(R - 3, 0, 1, TRACK, 5.5)
	for (const [a, z, color] of ZONES) if (lit > a) b += arc(R - 3, a, Math.min(lit, z), v.muted ? GREY : color, 5.5)
	// Fader: blue arc and a white dot.
	// The scaled ring keeps its fader arc closer to the level arc, so the value in the middle has more room.
	const fr = scale ? R - 10 : R - 12
	const ff = faderFrac(v.fader)
	b += arc(fr, 0, 1, TRACK, 4.5, 'round')
	if (ff !== undefined) {
		if (ff > 0.002) b += arc(fr, 0, ff, v.muted ? GREY : BLUE, 4.5, 'round')
		const [dx, dy] = pt(fr, ff)
		b += `<circle cx="${n(dx)}" cy="${n(dy)}" r="5.5" fill="#fff"/>`
	}
	// Middle: the fader value large (MUTED while muted, unless the fader was just adjusted).
	const mutedNow = v.muted && !v.peek
	const big = mutedNow ? 'MUTED' : v.faderText.replace(/\s*dB$/, '')
	if (big) {
		// The value sits low in the opening, where it is widest.
		const room = 2 * Math.sqrt(fr * fr - 20 * 20) - 10
		const unit = !mutedNow && /dB$/.test(v.faderText)
		let size = fitSize(big, look.big, unit ? room - look.big * 0.55 : room, 11)
		// The value's top corners also keep clear of the fader arc and its dot.
		while (size > 11 && Math.hypot((textWidth(big, size) + (unit ? textWidth('dB', size * 0.4) + 2 : 0)) / 2, 8 + size * 0.72) > fr - 9) size--
		const tspan = unit ? `<tspan font-size="${n(size * 0.4)}" fill="#9aa4b2" dx="2">dB</tspan>` : ''
		b += plainText(CX, CY - 8, fitText(big, size, room + 4), { size, fill: mutedNow ? MUTED_RED : '#fff' }).replace('</text>', `${tspan}</text>`)
	}
	// Badge (48V etc.) at the top right; the name under the circle, between the ends of the scale.
	if (v.badge) b += plainText(196, 12, fitText(v.badge.text, 12, 48), { size: 12, fill: v.badge.fill, anchor: 'end' })
	if (v.name) {
		const width = scale ? 118 : 140
		const size = fitSize(v.name, 15, width, 9)
		// Lifted off the bottom edge.
		b += plainText(CX, 95, fitText(v.name, size, width + 4), { size, fill: '#c8d0da' })
	}
	return frame(200, 100, b, v.overlay)
}

/** Dial-only: buttons that would follow it draw the plugin's own look instead (see ../meter-style.ts). */
export const ring = { strip: (v: MeterInput) => draw({ r: 64, scale: true, big: 34 }, v) }
/** The same gauge without the scale, so the circle and the numbers can be larger. */
export const ringClean = { strip: (v: MeterInput) => draw({ r: 76, scale: false, big: 36 }, v) }
