import { meterOf, panPercent } from '../actions/fader-spec.js'
import { SOURCE_ORDER, sourceOfCode } from '../actions/source-spec.js'
import type { E2x2Connection } from '../connection.js'
import { rawToDb } from '../protocol/report.js'
import { MIX_CHANNELS, type Loopback, type MixChannel, type MixChannelId } from '../state/mixer-state.js'
import { hiddenSources, labels, sourceLabel } from '../state/labels.js'
import type { AppGuard } from '../workspace/app-block.js'

// What the mixer screen gets: dB and names instead of the raw values. null = silence (JSON has no -Infinity).

export type Language = 'ko' | 'en' | 'ja'

const round1 = (x: number) => Math.round(x * 10) / 10 || 0 // no -0
const dB = (raw: number) => (raw <= 0 ? null : round1(rawToDb(raw)))
const CHANNELS = Object.keys(MIX_CHANNELS) as MixChannelId[]

const strip = (c: MixChannel) => ({
	vol: [dB(c.volL), dB(c.volR)],
	mute: [c.muteL, c.muteR],
	solo: [c.soloL, c.soloR],
	phase: [c.phaseL, c.phaseR],
	pan: { pair: panPercent((c.panL + c.panR) / 2), L: panPercent(c.panL), R: panPercent(c.panR) },
	link: c.link,
})
const route = (r: Loopback) => ({ vol: [dB(r.volL), dB(r.volR)], mute: [r.muteL, r.muteR], source: sourceOfCode(r.source) ?? null })
const each = <T, U>(o: Record<string, T>, f: (v: T) => U) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)]))

export function stateView(conn: E2x2Connection, guard: Pick<AppGuard, 'status'>, language: Language) {
	const s = conn.state
	const { running, block, closedAt = null, error = null } = guard.status()
	return {
		online: conn.online,
		loaded: conn.loaded,
		language,
		workspace: conn.space ?? conn.workspaceName ?? null,
		names: labels().names,
		hidden: labels().hidden,
		sources: { names: Object.fromEntries(SOURCE_ORDER.flatMap((id) => (sourceLabel(id) ? [[id, sourceLabel(id)]] : []))), hidden: hiddenSources() },
		app: { running, block, closedAt, error },
		mixes: s.mixes.map((m) => each(m.channels, strip)),
		inputs: each({ in1: s.inputs.in1, in2: s.inputs.in2, mobile: s.inputs.mobile }, ({ gain, mute, phase, p48v, inst, mon }) => ({ gain: dB(gain), mute, phase, p48v, inst, mon })),
		routes: { ...each<Loopback, ReturnType<typeof route>>(s.outputs, route), ...each(s.loopbacks, route) },
		room: { gain: !!s.outputs.out12.gainBtn, ...s.phones },
	}
}

const METERS = [
	...CHANNELS.map((channel) => meterOf({ kind: 'mix', mix: 0, channel, side: 'pair' })!),
	...(['out12', 'mobile', 'spdif'] as const).map((id) => meterOf({ kind: 'output', id, side: 'pair' })!),
	...(['lp12', 'lp34', 'lp56'] as const).map((id) => meterOf({ kind: 'loopback', id, side: 'pair' })!),
].flat()

/** dBFS as L, R pairs: the six sounds (in12, otg, pb12..pb78), then out12, mobile, spdif, then lp12, lp34, lp56. */
export const meterLevels = (conn: Pick<E2x2Connection, 'meterDb'>): (number | null)[] =>
	METERS.map((m) => {
		const v = conn.meterDb.get(m) ?? -Infinity
		return v <= -60 ? null : round1(v)
	})
