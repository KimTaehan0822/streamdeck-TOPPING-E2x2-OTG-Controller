// "VU needle": amber analogue VU face, needle on the louder of L and R (mockup approved 2026-11-16).
import { KEY, fitSize, fitText, frame, plainText, textWidth } from '../svg.js'
import { badgedName, nameBlock } from './text.js'
import { MUTED_RED, base, n, safeDb, type FaderRole, type MeterDesign, type MeterInput, type MeterKeyInput } from './types.js'

/** nameBlock, or the same box as one row with the badge at its right end. */
const nameOrBadged = (name: string, badge: MeterInput['badge'], box: Parameters<typeof nameBlock>[1]) =>
	badge ? badgedName(name, badge, box.x, box.top + box.height / 2, box.width, box.size) : nameBlock(name, box)

const WHITE = '#fff'
const INK = '#222'
const RED = '#c0291b'
// Calibration (plugin-wide settings): 0 VU sits at `reference` dBFS, as DAW VU meters do. TotalMix OSC sends only sample
// peaks, which read higher than the RMS a VU shows, so the user's `peakOffset` is taken off first. Measured differences
// (peak minus RMS) run from 0 dB (square wave) through 3 (sine) and 4.5-7 (compressed music) to 14.5 (speech); see the manual.
export const DEFAULT_REFERENCE = -18
export const DEFAULT_PEAK_OFFSET = 5
let reference = DEFAULT_REFERENCE
let peakOffset = DEFAULT_PEAK_OFFSET
const given = (v: unknown) => v !== undefined && v !== null && v !== ''
/** Settings arrive as strings; anything unusable falls back to the defaults, the offset is held to 0..15 dB. */
export function setVuCalibration(ref: unknown, offset: unknown): void {
	const r = Number(ref)
	reference = given(ref) && Number.isFinite(r) && r >= -40 && r < 0 ? r : DEFAULT_REFERENCE
	const o = Number(offset)
	peakOffset = given(offset) && Number.isFinite(o) ? Math.min(15, Math.max(0, o)) : DEFAULT_PEAK_OFFSET
}
// Classic VU scale: share of the full swing at each VU mark.
const VU_POS: [number, number][] = [[-20, 0], [-10, 0.17], [-7, 0.29], [-5, 0.38], [-3, 0.5], [-2, 0.56], [-1, 0.63], [0, 0.71], [1, 0.79], [2, 0.88], [3, 1]]
export function vuFrac(vu: number): number {
	if (!(vu > -20)) return 0
	for (let i = 1; i < VU_POS.length; i++) {
		const [a, fa] = VU_POS[i - 1]
		const [b, fb] = VU_POS[i]
		if (vu <= b) return fa + ((fb - fa) * (vu - a)) / (b - a)
	}
	return 1.04 // pinned just past +3
}
// TotalMix's level meter spacing (dBFS: share of the bar up to 0 dB), for the peak face.
const PEAK_POS: [number, number][] = [[-65, 0], [-30, 0.39], [-20, 0.51], [-15, 0.59], [-12, 0.65], [-9, 0.71], [-6, 0.79], [-3, 0.9], [0, 1]]
function peakFrac(db: number): number {
	if (!(db > -65)) return 0
	for (let i = 1; i < PEAK_POS.length; i++) {
		const [a, fa] = PEAK_POS[i - 1]
		const [b, fb] = PEAK_POS[i]
		if (db <= b) return fa + ((fb - fa) * (db - a)) / (b - a)
	}
	return 1
}

/** What a face's scale reads: where each value sits, its numbered marks, where red starts, its label, and VU ballistics or not. */
interface Dial {
	frac: (v: number) => number
	marks: readonly (readonly [number, string])[]
	red: number
	label: string
	average: boolean
}
const VU_DIAL: Dial = { frac: vuFrac, marks: [[-20, '20'], [-10, '10'], [-7, '7'], [-5, '5'], [-3, '3'], [0, '0'], [3, '3']], red: 0, label: 'VU', average: true }
const PEAK_DIAL: Dial = { frac: peakFrac, marks: [[-60, '60'], [-40, '40'], [-20, '20'], [-10, '10'], [-6, '6'], [0, '0']], red: -3, label: 'Level Meter', average: false }

// Needle ballistics like a real VU: the needle shows the signal's average over about 300 ms, not its peaks.
// The peak-corrected level is averaged as an amplitude with a 300 ms time constant,
// the same up and down; a short burst barely moves the needle and it sinks as slowly as it rises.
// Rendering is synchronous, so the caller names the key before drawing it (smoothNeedle) and clears it after.
const AVERAGE_MS = 300
const needles = new Map<string, { amp: number; at: number }>()
let current: string | undefined
let moving = false
let clock: () => number = Date.now
export const setNeedleClock = (c: () => number) => void (clock = c)
export const smoothNeedle = (key: string | undefined) => void (current = key)
/** True when a needle drawn since the last call has not reached its level yet; reading clears it. */
export function needleMoving(): boolean {
	const m = moving
	moving = false
	return m
}
export function forgetNeedle(key: string): void {
	for (const k of needles.keys()) if (k.startsWith(key + '/')) needles.delete(k)
}
const toAmp = (db: number) => (db === -Infinity ? 0 : 10 ** (db / 20))
const toDb = (amp: number) => (amp > 0 ? 20 * Math.log10(amp) : -Infinity)
/** The averaged value for this needle (the value itself when no key is named, as in tests). */
function follow(id: string, db: number, frac: (db: number) => number): number {
	if (current === undefined) return db
	const k = `${current}/${id}`
	const now = clock()
	const last = needles.get(k)
	const target = toAmp(db)
	let amp = target
	// A long gap (no frames for a second) means the needle would have settled anyway.
	if (last && now - last.at < 1000) {
		amp = target + (last.amp - target) * Math.exp(-Math.max(0, now - last.at) / AVERAGE_MS)
		if (Math.abs(frac(toDb(amp)) - frac(db)) < 0.004) amp = target
		else moving = true
	}
	needles.set(k, { amp, at: now })
	return toDb(amp)
}

interface Gauge {
	/** Needle pivot (may sit below the face; the face clips it) and needle reach to the scale. */
	cx: number
	pivot: number
	r: number
	/** Half the swing in degrees: 48 on wide faces, narrower on tall ones so the arc still fits across. */
	half: number
	/** Where "VU" sits, left of the needle's path. */
	vu: [number, number]
	/** x of the gap between two keys, where no number is put (peak face only; the VU face keeps its approved look). */
	seam?: number
}
/** The usual gauge for a face box: pivot just under the bottom, as on the Fader key. */
const fitGauge = (x: number, y: number, w: number, h: number): Gauge => {
	const r = Math.min(h * 0.72, w * 0.5)
	return { cx: x + w / 2, pivot: y + h * 1.02, r, half: 48, vu: [x + w * 0.2, y + h * 0.88] }
}

/**
 * The face in the box with its needle at `value` on the dial's scale (averaged like a real VU on the VU dial).
 * `id` keeps the gradient and clip apart from other faces on the same image.
 */
function face(dial: Dial, x: number, y: number, w: number, h: number, value: number, muted: boolean, id: string, g: Gauge = fitGauge(x, y, w, h)): string {
	const { cx, pivot, r, half } = g
	const ang = (f: number) => ((-half + 2 * half * f) * Math.PI) / 180
	const pt = (f: number, rr: number): [number, number] => [cx + rr * Math.sin(ang(f)), pivot - rr * Math.cos(ang(f))]
	let s =
		`<defs><radialGradient id="${id}" cx="50%" cy="85%" r="80%"><stop offset="0" stop-color="#ffe9a8"/><stop offset="0.6" stop-color="#f2b54a"/><stop offset="1" stop-color="#9a5a12"/></radialGradient>` +
		`<clipPath id="${id}c"><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="6"/></clipPath></defs>`
	s += `<g${muted ? ' opacity="0.4"' : ''}><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="6" fill="url(#${id})"/><g clip-path="url(#${id}c)">`
	const arc = (f0: number, f1: number, color: string, width: number) => {
		const [x0, y0] = pt(f0, r)
		const [x1, y1] = pt(f1, r)
		return `<path d="M${n(x0)} ${n(y0)} A${n(r)} ${n(r)} 0 0 1 ${n(x1)} ${n(y1)}" fill="none" stroke="${color}" stroke-width="${width}"/>`
	}
	s += arc(0, dial.frac(dial.red), INK, 1.5) + arc(dial.frac(dial.red), 1, RED, 3)
	// Ticks, numbers and the needle scale with the needle's reach, so every face size reads alike.
	// The tall narrow face packs the numbers closer, so they are smaller there.
	const labelSize = n(half < 30 ? 12 : Math.min(r * 0.194, 16))
	let lastEnd = -Infinity
	for (const [mark, label] of dial.marks) {
		const f = dial.frac(mark)
		const red = mark >= dial.red
		const [a1, b1] = pt(f, r)
		const [a2, b2] = pt(f, r + Math.min(r * 0.125, 10))
		s += `<line x1="${n(a1)}" y1="${n(b1)}" x2="${n(a2)}" y2="${n(b2)}" stroke="${red ? RED : INK}" stroke-width="1.2"/>`
		const [lx, ly] = pt(f, r + Math.min(r * 0.222, 18))
		// A number that would run into the one before it, or be cut by the gap between keys, is left out.
		const hw = textWidth(label, labelSize) / 2
		if (lx - hw < lastEnd + 1 || (g.seam !== undefined && Math.abs(lx - g.seam) < hw + 2)) continue
		lastEnd = lx + hw
		s += plainText(n(lx), n(ly + labelSize * 0.36), label, { size: labelSize, fill: red ? RED : INK })
	}
	if (dial.average) s += plainText(n(g.vu[0]), n(g.vu[1]), dial.label, { size: n(Math.min(r * 0.22, 18)), fill: INK })
	else {
		// The longer peak label sits in the middle under the arc; on the wide pair it stays on the first key, off the gap.
		const [lx, ly] = g.seam === undefined ? [cx, y + h - Math.max(6, h * 0.1)] : g.vu
		const size = fitSize(dial.label, Math.min(r * 0.2, 13), g.seam === undefined ? w * 0.75 : (g.seam - x) * 0.8, 7)
		s += plainText(n(lx), n(ly), dial.label, { size, fill: INK })
	}
	const target = muted ? -Infinity : safeDb(value)
	const shown = dial.average ? follow(id, target, dial.frac) : target
	const [nx, ny] = pt(dial.frac(shown), r + Math.min(r * 0.083, 7))
	s += `<line x1="${n(cx)}" y1="${n(pivot)}" x2="${n(nx)}" y2="${n(ny)}" stroke="#111" stroke-width="1.6"/>`
	s += `</g><rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" rx="6" fill="none" stroke="#3a2608" stroke-width="2"/></g>`
	return s
}

type Needle = (m: Pick<MeterInput, 'leftDb' | 'rightDb' | 'fader'>) => number
/** The level: the louder of L and R, less the peak offset, against the 0 VU reference. */
const onLevel: Needle = (m) => Math.max(safeDb(m.leftDb), safeDb(m.rightDb)) - peakOffset - reference
/** The peak level as the device sends it, as the level bars show it. */
const onPeak: Needle = (m) => Math.max(safeDb(m.leftDb), safeDb(m.rightDb))
const text = (t: string, x: number, cy: number, size: number, maxWidth: number, fill = WHITE) => {
	if (!t) return ''
	const s = fitSize(t, size, maxWidth, 9)
	return plainText(x, base(cy, s), fitText(t, s, maxWidth + 4), { size: s, fill })
}

function design(needle: Needle, dial: Dial): MeterDesign {
	/** The Fader key look stretched sideways: name on top, a wide VU face, the fader value (MUTED while muted) under it. */
	function strip(v: MeterInput): string {
		// The name stays centred over the face; a badge narrows it on both sides.
		const right = v.badge ? 196 - textWidth(fitText(v.badge.text, 13, 50), 13) - 6 : 196
		let b = text(v.name, 100, 10, 16, 2 * (right - 100))
		if (v.badge) b += plainText(196, base(10, 13), fitText(v.badge.text, 13, 50), { size: 13, fill: v.badge.fill, anchor: 'end' })
		b += face(dial, 6, 20, 188, 62, needle(v), v.muted, 'vs', { cx: 100, pivot: 130, r: 82, half: 48, vu: [100, 68] })
		b += v.muted && !v.peek ? text('MUTED', 100, 91, 16, 190, MUTED_RED) : text(v.faderText, 100, 91, 16, 190)
		return frame(200, 100, b, v.overlay)
	}

	/**
	 * The two keys are one picture (144x288 or 288x144), each key shows its half, so the face and its needle cross the seam.
	 * Vertical: name and fader value on top, the scale in the top key and a long needle down through the seam, the level (or MUTED) at the bottom.
	 * Horizontal: name top-left, fader value top-right, one wide face across both keys.
	 */
	function pair(v: MeterInput, role: FaderRole): string {
		const vertical = role === 'top' || role === 'bottom'
		const second = role === 'bottom' || role === 'right'
		const db = needle(v)
		let b: string
		if (vertical) {
			b = nameOrBadged(v.name, v.badge, { x: 72, top: 4, width: 128, height: 32, maxLines: 1, size: 24, minSize: 13 })
			if (!v.muted) b += text(v.faderText, 72, 50, 24, 132)
			b += face(dial, 6, 64, 132, 190, db, v.muted, 'vp', { cx: 72, pivot: 250, r: 150, half: 18, vu: [72, 214] })
			// The device's own peak level: the needle is an estimate, the number stays the real measured value.
			b += v.muted ? (v.peek ? text(v.faderText, 72, 272, 20, 128) : text('MUTED', 72, 272, 20, 128, MUTED_RED)) : text(v.levelText, 72, 272, 20, 128)
		} else {
			b = nameOrBadged(v.name, v.badge, { x: 72, top: 7, width: 124, height: 24, maxLines: 1, size: 20, minSize: 12 })
			b += v.muted && !v.peek ? text('MUTED', 216, 19, 20, 124, MUTED_RED) : text(v.faderText, 216, 19, 20, 124)
			b += face(dial, 6, 34, 276, 104, db, v.muted, 'vp', { cx: 144, pivot: 170, r: 110, half: 48, vu: [70, 126], seam: dial.average ? undefined : KEY })
		}
		const shift = second ? (vertical ? `translate(0 -${KEY})` : `translate(-${KEY} 0)`) : ''
		return frame(KEY, KEY, shift ? `<g transform="${shift}">${b}</g>` : b, v.overlay)
	}

	function key(v: MeterKeyInput): string {
		let b = v.badge ? badgedName(v.title, v.badge, 72, 18, 128, 20) : text(v.title, 72, 18, 20, 128)
		b += face(dial, 8, 32, 128, 82, needle(v.meter), v.meter.muted, 'vk')
		b += v.meter.muted ? text('MUTED', 72, 130, 18, 128, MUTED_RED) : text(v.value, 72, 130, 18, 128)
		return frame(KEY, KEY, b, v.overlay)
	}

	return { strip, pair, key }
}

export const vu = design(onLevel, VU_DIAL)
/** "VU Needle Peak" (test, 2026-12-04): the same face on a dBFS scale, its needle on the peak level as it comes, no averaging. */
export const peakVu = design(onPeak, PEAK_DIAL)
