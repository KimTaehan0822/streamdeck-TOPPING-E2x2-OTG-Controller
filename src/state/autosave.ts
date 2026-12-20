import type { E2x2Connection } from '../connection.js'
import { SOURCES } from '../model/e2x2.js'
import { dbToRaw } from '../protocol/report.js'
import { readCopies, writeCopies } from './copies.js'
import { emptyState, type MixerState } from './mixer-state.js'

// The device never reports its mixer values, so the last ones are kept in a file and sent again at the next start.

const SAVE_MS = 1000
const limit = (v: number, max: number) => Math.min(max, Math.max(0, v))

/** `value` with exactly the template's fields; throws when one is missing or of another type. */
function fit(value: unknown, template: unknown): unknown {
	if (Array.isArray(template)) {
		if (!Array.isArray(value) || value.length !== template.length) throw new Error('list')
		return template.map((t, i) => fit(value[i], t))
	}
	if (typeof template === 'object' && template !== null) {
		if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('section')
		return Object.fromEntries(Object.entries(template).map(([k, t]) => [k, fit((value as Record<string, unknown>)[k], t)]))
	}
	if (typeof value !== typeof template || (typeof value === 'number' && !Number.isFinite(value))) throw new Error('value')
	return value
}

/** A saved state, or undefined when anything in it is missing or wrong: half a state must never reach the device. */
export function parseSaved(json: string): MixerState | undefined {
	try {
		const s = fit(JSON.parse(json), emptyState()) as MixerState
		const routes = [...Object.values(s.outputs), ...Object.values(s.loopbacks)]
		if (routes.some((r) => !(Object.values(SOURCES) as number[]).includes(r.source))) return undefined
		const channels = s.mixes.flatMap((m) => Object.values(m.channels))
		for (const v of [...routes, ...channels]) (v.volL = limit(v.volL, dbToRaw(12))), (v.volR = limit(v.volR, dbToRaw(12)))
		for (const c of channels) (c.panL = limit(c.panL, 1)), (c.panR = limit(c.panR, 1))
		for (const i of Object.values(s.inputs)) i.gain = limit(i.gain, dbToRaw(20))
		return s
	} catch {
		return undefined
	}
}

export type Autosave = {
	load(): { state: MixerState; savedAt: number } | undefined
	start(): void
	/** `force` renews the file time even when nothing changed. */
	flush(force?: boolean): void
	stop(): void
}

export function autosave(
	conn: Pick<E2x2Connection, 'state' | 'loaded' | 'rev' | 'onChange'>,
	files: string[],
	deps: { setTimeout?: (fn: () => void, ms: number) => unknown; error?: (message: string) => void } = {},
): Autosave {
	const later = deps.setTimeout ?? setTimeout
	let seen = conn.rev
	let pending = false
	let unsubscribe: (() => void) | undefined
	const flush = (force = false) => {
		pending = false
		// without a loaded workspace the state is made-up defaults
		if (conn.loaded) writeCopies(files, JSON.stringify(conn.state), force, deps.error)
	}
	return {
		load() {
			for (const { text, savedAt } of readCopies(files, deps.error)) {
				const state = parseSaved(text)
				if (state) return { state, savedAt }
			}
			return undefined
		},
		start() {
			seen = conn.rev
			unsubscribe ??= conn.onChange(() => {
				if (conn.rev === seen) return // a meter
				seen = conn.rev
				if (pending) return
				pending = true
				later(() => pending && flush(), SAVE_MS)
			})
		},
		flush,
		stop() {
			unsubscribe?.()
			unsubscribe = undefined
			if (pending) flush()
		},
	}
}
