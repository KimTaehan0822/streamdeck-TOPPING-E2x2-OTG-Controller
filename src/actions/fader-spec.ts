import { named } from '../state/labels.js'
import type { JsonObject } from '@elgato/utils'
import type { E2x2Connection } from '../connection.js'
import { dbToAxis, dbToLevel, levelToAxis, type MeterChannel } from '../protocol/meter.js'
import { dbToRaw, rawToDb } from '../protocol/report.js'
import type { MeterView } from '../render/meter.js'
import type { MeterInput } from '../render/meters/index.js'
import { MIX_COLORS, mixName, type Mix } from '../render/theme.js'
import type { MixerState } from '../state/mixer-state.js'
import { nameOf, num, pick } from './common.js'
import { effectiveSide, targetName, targetOf, type OutputId, type Target } from './target.js'
import { holder, INPUTS, muteSpec } from './toggle-spec.js'

// Pure volume / pan logic (no Stream Deck SDK), so tests can drive it with a fake connection.

/** Volume range of mix, loopback and output faders: -inf .. +12 dB (the TOPPING app's limit). */
export const MAX_DB = 12
/** Digital gain runs 0 .. +20 dB, like the TOPPING app's input knob (checked in the app 2026-11-13). */
export const GAIN_MAX_DB = 20
export const GAIN_MIN_DB = 0
/** Below this a step down goes to silence (raw 0), and a step up from silence lands here. */
export const FLOOR_DB = -60

/** `minDb` set: the value never goes below it (and never to silence). */
export function stepRaw(raw: number, deltaDb: number, maxDb = MAX_DB, minDb?: number): number {
	const db = Math.min(maxDb, rawToDb(raw) + deltaDb) // -inf + delta stays -inf, so silence falls into the floor branch
	if (minDb !== undefined) return dbToRaw(Math.max(minDb, db))
	if (db < FLOOR_DB) return deltaDb < 0 ? 0 : dbToRaw(FLOOR_DB)
	return dbToRaw(db)
}
export const setRaw = (db: number, maxDb = MAX_DB, minDb?: number): number =>
	minDb !== undefined ? dbToRaw(Math.min(maxDb, Math.max(minDb, db))) : db < FLOOR_DB ? 0 : dbToRaw(Math.min(maxDb, db))
/** Digital gain bar: 0 at 0 dB, 1 at +20 dB. */
export const gainBar = (raw: number): number => Math.max(0, Math.min(1, (rawToDb(raw) - GAIN_MIN_DB) / (GAIN_MAX_DB - GAIN_MIN_DB)))

const round1 = (x: number) => Math.round(x * 10) / 10
export const dbText = (raw: number): string => {
	if (raw <= 0) return '-∞'
	const r = round1(rawToDb(raw))
	return `${r > 0 ? '+' : ''}${r.toFixed(1)} dB`
}
/** Fader position on the axis (0..1; 0 dB at 0.8, +12 dB at the top). */
export const faderPos = (raw: number): number => dbToAxis(rawToDb(raw))

/** Anything a fader or dial can raise and lower: a mix/loopback/output volume or an input's digital gain. */
export interface Vol {
	name: string
	mix?: Mix
	/** Highest dB this control may reach (default MAX_DB). */
	maxDb?: number
	/** Lowest dB (default: down to silence). */
	minDb?: number
	/** Cap position 0..1 (default faderPos, the volume axis). */
	pos?: (raw: number) => number
	/** Set for mix/loopback/output targets (meters and mute come from it). */
	target?: Target
	/** The same channel in the other Mixes this key moves along (undefined: none). */
	linked?: Pick<Vol, 'raws' | 'map'>[]
	/** Shown instead of MIX X when Mixes are linked: its own Mix, then the others (A+BC). */
	mixText?: string
	raw: (s: MixerState) => number
	/** The raw value of each side the target acts on. */
	raws: (s: MixerState) => number[]
	/** Applies f to the raw value of each side the target acts on. */
	map: (s: MixerState, f: (raw: number) => number) => void
	muted: (s: MixerState) => boolean
	setMuted: (s: MixerState, on: boolean) => void
}

/** The ticked Mixes (setting `linkMixes`, a list of '0'..'3') other than the key's own. */
const linkedMixes = (list: unknown, own: Mix): Mix[] => (Array.isArray(list) ? ([0, 1, 2, 3] as const).filter((m) => m !== own && list.includes(String(m))) : [])

/** Mix channel, loopback or output volume; always both sides (L/R levels are not split, so a saved side is ignored). */
export function volSpec(settings: JsonObject): Vol | undefined {
	// A freshly dropped key has no kind or mix saved yet: the screen shows Mix A of a mix channel.
	const merged = { kind: 'mix', mix: 0, ...settings, side: 'pair' }
	const t = targetOf(merged)
	const mute = muteSpec(merged)
	if (!t || !mute) return undefined
	const sides = (s: MixerState) => (effectiveSide(t, s) === 'pair' ? (['L', 'R'] as const) : ([effectiveSide(t, s)] as ('L' | 'R')[]))
	const vols = (s: MixerState) => holder(s, t) as unknown as Record<string, number>
	const others = t.kind === 'mix' ? linkedMixes(settings.linkMixes, t.mix) : []
	return {
		name: nameOf(settings, targetName(t)),
		mix: t.kind === 'mix' ? t.mix : undefined,
		target: t,
		linked: others.length ? others.map((mix) => volSpec({ ...merged, mix, linkMixes: undefined })!) : undefined,
		mixText: t.kind === 'mix' && others.length ? `${'ABCD'[t.mix]}+${others.map((m) => 'ABCD'[m]).join('')}` : undefined,
		raw: (s) => Math.max(...sides(s).map((x) => vols(s)['vol' + x])),
		raws: (s) => sides(s).map((x) => vols(s)['vol' + x]),
		map: (s, f) => {
			for (const x of sides(s)) vols(s)['vol' + x] = f(vols(s)['vol' + x])
		},
		muted: mute.read,
		setMuted: mute.write,
	}
}

export function gainSpec(settings: JsonObject): Vol | undefined {
	const id = pick(settings.input, INPUTS)
	if (!id) return undefined
	return {
		name: nameOf(settings, named(`input.${id}`, INPUTS[id])),
		maxDb: GAIN_MAX_DB,
		minDb: GAIN_MIN_DB,
		pos: gainBar,
		raw: (s) => s.inputs[id].gain,
		raws: (s) => [s.inputs[id].gain],
		map: (s, f) => void (s.inputs[id].gain = f(s.inputs[id].gain)),
		muted: (s) => s.inputs[id].mute,
		setMuted: (s, on) => void (s.inputs[id].mute = on),
	}
}

/** Two-key fader: the top and right keys raise, the bottom and left keys lower. */
export const roleSign = (role: 'top' | 'bottom' | 'left' | 'right'): 1 | -1 => (role === 'top' || role === 'right' ? 1 : -1)

export type FaderOp = { set: boolean; db: number }
/** Key settings: mode `set` goes to `db`; anything else steps by `step` dB (negative = down, blank = 1). undefined = `set` without a number. */
export function faderOp(settings: JsonObject): FaderOp | undefined {
	if (settings.mode === 'set') {
		const db = num(settings.db)
		return Number.isFinite(db) ? { set: true, db } : undefined
	}
	const step = num(settings.step)
	return { set: false, db: Number.isFinite(step) && step !== 0 ? step : 1 }
}

/** A linked Mix on a step: silent stays silent (a channel left out on purpose must not come on), and it stops at the floor so it can come back up. */
function stepLinked(raw: number, db: number): number {
	if (raw <= 0 || (db < 0 && rawToDb(raw) <= FLOOR_DB)) return raw
	return stepRaw(raw, db) || dbToRaw(FLOOR_DB)
}
/** Linked Mixes keep their differences: all move by the same dB and stop together when the first one reaches the top. */
export const stepVol = (c: Pick<E2x2Connection, 'update'>, v: Vol, db: number): void =>
	c.update((s) => {
		let d = db
		if (v.linked && db > 0) {
			const room = [v, ...v.linked].flatMap((x) => x.raws(s)).map((raw) => MAX_DB - rawToDb(raw)) // silent: Infinity
			d = Math.min(db, ...room)
			if (d <= 1e-6) return
		}
		v.map(s, (raw) => stepRaw(raw, d, v.maxDb, v.minDb))
		for (const x of v.linked ?? []) x.map(s, (raw) => stepLinked(raw, d))
	})
/** A set value puts the linked Mixes there too, silent ones included. */
export const setVol = (c: Pick<E2x2Connection, 'update'>, v: Vol, db: number): void =>
	c.update((s) => {
		for (const x of [v, ...(v.linked ?? [])]) x.map(s, () => setRaw(db, v.maxDb, v.minDb))
	})
export const pressFader = (c: Pick<E2x2Connection, 'update'>, v: Vol, op: FaderOp): void => (op.set ? setVol(c, v, op.db) : stepVol(c, v, op.db))
export const setMute = (c: Pick<E2x2Connection, 'update'>, v: Vol, op: 'toggle' | 'on' | 'off'): void =>
	c.update((s) => v.setMuted(s, op === 'toggle' ? !v.muted(s) : op === 'on'))

// --- VU meters: per channel (input, playback, loopback, output), item 01 (inputs 04) ---

const OUT_PAIRS: Record<OutputId, [MeterChannel, MeterChannel]> = {
	out12: ['out1L_A', 'out2R_A'],
	mobile: ['mobileL_A', 'mobileR_A'],
	// S/PDIF sends only item 02 (5a 02 / 5b 02, capture 2026-11-14)
	spdif: ['spdifL_B', 'spdifR_B'],
}

/** A mix channel shows its own channel meter (playbacks only), a loopback its 5x meter, an output its own. */
export function meterOf(t: Target): [MeterChannel, MeterChannel] | undefined {
	if (t.kind === 'output') return OUT_PAIRS[t.id]
	if (t.kind === 'loopback') return [`${t.id}L_A`, `${t.id}R_A`]
	const c = t.channel
	if (c === 'in12') return ['in1L_A', 'in2R_A']
	return [`${c}L_A`, `${c}R_A`]
}

/** Inverse of dbToLevel, by bisection (the scale is monotonic). */
function levelToDb(level: number): number {
	let lo = -60
	let hi = 0
	for (let i = 0; i < 30; i++) {
		const mid = (lo + hi) / 2
		if (dbToLevel(mid) < level) lo = mid
		else hi = mid
	}
	return hi
}

/** Level text: the louder side as dB, derived from its bar level; '-∞' when silent. */
export const levelText = (level: number): string => (level <= 0 ? '-∞' : `${Math.round(levelToDb(level))} dB`)

/** What a VU strip or button fader draws. `peek` shows the fader dB instead of MUTED for a moment after an adjustment. */
export function meterView(v: Vol, s: MixerState, meters: ReadonlyMap<MeterChannel, number>, peek: boolean): MeterView {
	const pair = v.target && meterOf(v.target)
	const [left, right] = pair ? pair.map((c) => meters.get(c) ?? 0) : [0, 0]
	const raw = v.raw(s)
	return {
		mix: v.mix,
		mixText: v.mixText,
		name: v.name,
		left: levelToAxis(left),
		right: levelToAxis(right),
		fader: (v.pos ?? faderPos)(raw),
		faderDb: dbText(raw),
		levelDb: pair ? levelText(Math.max(left, right)) : '', // no meter codes known: show nothing, not -∞
		muted: v.muted(s),
		peek: peek && v.muted(s),
		overlay: 'none',
	}
}

/** What a shared meter design draws: levels in dBFS from `levels` (silence when none came yet), the fader in dB, the Mix as a badge in its colour. */
export function meterInput(v: Vol, s: MixerState, levels: ReadonlyMap<MeterChannel, number>, peek: boolean): MeterInput {
	const pair = v.target && meterOf(v.target)
	const [leftDb, rightDb] = pair ? pair.map((c) => levels.get(c) ?? -Infinity) : [-Infinity, -Infinity]
	const raw = v.raw(s)
	const loudest = Math.max(leftDb, rightDb)
	return {
		name: v.name,
		leftDb,
		rightDb,
		fader: v.pos ? { linear: v.pos(raw) } : { db: rawToDb(raw) },
		faderText: dbText(raw),
		levelText: !pair ? '' : loudest <= -60 || !Number.isFinite(loudest) ? '-∞' : `${Math.round(loudest)} dB`,
		muted: v.muted(s),
		peek: peek && v.muted(s),
		badge: v.mix === undefined ? undefined : { text: v.mixText ?? mixName(v.mix), fill: MIX_COLORS[v.mix] },
		overlay: 'none',
	}
}

// --- Pan ---

export interface Pan {
	name: string
	mix: Mix
	/** 0..1, the mean of the sides it acts on. */
	read: (s: MixerState) => number
	/** Moves the pan by d (0..1 scale of the mean). LINKed strip: balance; two monos as a pair: both sides together, stopping at an end so the width is kept. */
	shift: (s: MixerState, d: number) => void
}

export function panSpec(settings: JsonObject): Pan | undefined {
	const t = targetOf({ mix: 0, ...settings, kind: 'mix' })
	if (t?.kind !== 'mix') return undefined
	const pans = (s: MixerState) => {
		const c = s.mixes[t.mix].channels[t.channel]
		const side = effectiveSide(t, s)
		return side === 'pair' ? ([['panL', c], ['panR', c]] as const) : ([[side === 'L' ? 'panL' : 'panR', c]] as const)
	}
	const values = (s: MixerState) => pans(s).map(([k, c]) => c[k])
	return {
		name: nameOf(settings, targetName(t)),
		mix: t.mix,
		read: (s) => {
			const v = values(s)
			return v.reduce((a, b) => a + b, 0) / v.length
		},
		shift: (s, d) => {
			const c = s.mixes[t.mix].channels[t.channel]
			if (c.link && effectiveSide(t, s) === 'pair') {
				// same as the app (checked 2026-11-13): right moves only the L channel toward the right, left moves only the R channel
				// LINKed strip: balance p = panL + panR - 1 in -1..1 (the mean is (p+1)/2, so d on the mean moves p by 2d); centre is setLink's (0, 1)
				const b = Math.max(-1, Math.min(1, c.panL + c.panR - 1 + 2 * d))
				c.panL = Math.max(0, b)
				c.panR = Math.min(1, 1 + b)
				return
			}
			const v = values(s)
			const moved = Math.max(-Math.min(...v), Math.min(1 - Math.max(...v), d))
			for (const [k, c] of pans(s)) c[k] = Math.min(1, Math.max(0, c[k] + moved))
		},
	}
}

/** -100 (hard L) .. 100 (hard R). */
export const panPercent = (v: number): number => Math.round((v - 0.5) * 200)
export const panText = (v: number): string => {
	const p = panPercent(v)
	return p === 0 ? 'C' : p < 0 ? `L${-p}` : `R${p}`
}

export type PanOp = { set: boolean; value: number }
/** Mode `set` goes to `pan` (-100..100); otherwise steps by `step` percent (negative = left, blank = 5). */
export function panOp(settings: JsonObject): PanOp | undefined {
	if (settings.mode === 'set') {
		const pan = num(settings.pan)
		return Number.isFinite(pan) ? { set: true, value: Math.max(-100, Math.min(100, pan)) } : undefined
	}
	const step = num(settings.step)
	return { set: false, value: Number.isFinite(step) && step !== 0 ? step : 5 }
}

export const stepPan = (c: Pick<E2x2Connection, 'update'>, p: Pan, percent: number): void => c.update((s) => p.shift(s, percent / 200))
export const setPan = (c: Pick<E2x2Connection, 'update'>, p: Pan, percent: number): void => c.update((s) => p.shift(s, (percent + 100) / 200 - p.read(s)))
export const pressPan = (c: Pick<E2x2Connection, 'update'>, p: Pan, op: PanOp): void => (op.set ? setPan(c, p, op.value) : stepPan(c, p, op.value))
