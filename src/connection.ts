import { readFileSync } from 'node:fs'
import { INPUT_GROUPS, INPUT_ITEMS, OUTPUTS, STORE } from './model/e2x2.js'
import { createMeterParser, type MeterChannel } from './protocol/meter.js'
import { encodeReport } from './protocol/report.js'
import { diffReports, stateReports } from './state/crosspoints.js'
import { emptyState, type MixerState } from './state/mixer-state.js'
import { openE2x2, type HidPort } from './usb/hid-device.js'
import { currentWorkspacePath, nameOfPath, parseWorkspace } from './workspace/tpwork.js'
import { watchWorkspace } from './workspace/watch.js'

export type ConnectionDeps = {
	open?: () => HidPort | undefined
	setInterval?: (fn: () => void, ms: number) => unknown
	setTimeout?: (fn: () => void, ms: number) => unknown
	now?: () => number
	/** Reports the workspace the TOPPING app has open; returns the stop function. */
	/** Reads the workspace the app has open right now; undefined when there is none. */
	read?: () => MixerState | undefined
	watch?: (onState: (s: MixerState) => void) => () => void
	/** Asked once at start: while the TOPPING app runs it owns the values, so nothing is sent then (also the answer when unknown). */
	appRunning?: () => boolean
	/** The last state this plugin saved (see state/autosave.ts), with its file time. */
	saved?: () => { state: MixerState; savedAt: number; space?: string } | undefined
	/** Name of the workspace `read` and `watch` read. */
	openName?: () => string | undefined
	/** File time of the workspace `read` reads. */
	workspaceSavedAt?: () => number | undefined
	/** false: changes of the workspace file are ignored (a blocked TOPPING app rewrites it within a second of starting). */
	followApp?: () => boolean
}

const RECONNECT_MS = 5000
const WRITE_GAP_MS = 2
const METER_TIMEOUT_MS = 500
const METER_CHECK_MS = 100

export class E2x2Connection {
	state: MixerState = emptyState()
	online = false
	/** Moves with every change of the mixer values, not with meters. */
	rev = 0
	/** The workspace file this plugin loaded last. */
	workspaceName?: string
	/** The workspace the values came from, or were saved as last. */
	space?: string
	/** Moves each time a workspace was read or saved. */
	spaceRev = 0
	/** The last move was a save: that workspace now holds what was here already. */
	spaceSaved = false
	readonly meters = new Map<MeterChannel, number>()
	/** The same meters in dBFS as the device sends them (-Infinity once they go quiet), for the shared meter designs. */
	readonly meterDb = new Map<MeterChannel, number>()
	private readonly listeners = new Set<() => void>()
	private port?: HidPort
	private queue: Buffer[] = []
	private pumping = false
	private timers: unknown[] = []
	// false until a real workspace is known: pushing defaults would overwrite the device's mix
	loaded = false
	private stopWatch?: () => void
	private lastMeterAt = 0
	private parse = createMeterParser()
	private readonly open: NonNullable<ConnectionDeps['open']>
	private readonly setIntervalFn: NonNullable<ConnectionDeps['setInterval']>
	private readonly setTimeoutFn: NonNullable<ConnectionDeps['setTimeout']>
	private readonly now: () => number
	private readonly read: NonNullable<ConnectionDeps['read']>
	private readonly watch: NonNullable<ConnectionDeps['watch']>
	private readonly openName: NonNullable<ConnectionDeps['openName']>
	private readonly deps: ConnectionDeps

	constructor(deps: ConnectionDeps = {}) {
		this.deps = deps
		this.open = deps.open ?? openE2x2
		this.setIntervalFn = deps.setInterval ?? ((fn, ms) => setInterval(fn, ms))
		this.setTimeoutFn = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
		this.now = deps.now ?? Date.now
		this.read =
			deps.read ??
			(() => {
				const path = currentWorkspacePath()
				return path ? parseWorkspace(readFileSync(path, 'utf8')) : undefined
			})
		this.openName = deps.openName ?? (() => (deps.read ? undefined : nameOfPath(currentWorkspacePath())))
		this.watch = deps.watch ?? ((cb) => watchWorkspace(cb))
	}

	onChange(cb: () => void): () => void {
		this.listeners.add(cb)
		return () => this.listeners.delete(cb)
	}

	/** Connects, then follows the app's workspace. While the app runs the device already holds what it sent; otherwise the last values are sent. */
	start(): void {
		this.stop()
		const owns = this.deps.appRunning?.() === false
		const saved = owns ? this.deps.saved?.() : undefined
		// a newer workspace file means the app was used while this plugin was not running
		const stale = saved !== undefined && (this.deps.workspaceSavedAt?.() ?? 0) > saved.savedAt
		if (saved && !stale) this.take(saved.state, saved.space ?? this.openName())
		else if (!this.readApp() && saved) this.take(saved.state, saved.space)
		if (this.connect() && owns) this.resend()
		this.stopWatch = this.watch((s) => {
			if (this.deps.followApp?.() === false) return
			// the app wrote its file (save or exit): make the device match it, as the keys will; a first read is what the device already holds
			if (this.loaded) this.send(diffReports(this.state, s))
			this.take(s, this.openName())
			this.emit()
		})
		this.timers.push(
			this.setIntervalFn(() => {
				if (!this.loaded && this.readApp()) this.emit()
				if (!this.port && this.connect()) this.resend()
			}, RECONNECT_MS),
			this.setIntervalFn(() => this.checkMeters(), METER_CHECK_MS),
		)
	}

	stop(): void {
		for (const t of this.timers) clearInterval(t as NodeJS.Timeout)
		this.timers = []
		this.stopWatch?.()
		this.stopWatch = undefined
		this.offline()
	}

	loadState(s: MixerState, space?: string): void {
		this.take(s, space)
		this.resend()
		this.emit()
	}

	/** Sends every value again (after a reconnect, or after something else wrote to the device). */
	resend(): void {
		if (this.loaded) this.send(stateReports(this.state))
	}

	/** The current values were saved as this workspace. */
	savedAs(space: string): void {
		this.moveTo(space, true)
		this.emit()
	}

	private take(s: MixerState, space?: string): void {
		this.state = s
		this.loaded = true
		this.rev++
		this.moveTo(space, false)
	}

	private moveTo(space: string | undefined, saved: boolean): void {
		this.space = space
		this.spaceSaved = saved
		this.spaceRev++
	}

	/** Does nothing until a workspace is loaded (a step from made-up defaults could jump the device) or while the device is away (a held key would add up to one jump on reconnect). */
	update(mutator: (s: MixerState) => void): void {
		if (!this.loaded || !this.port) return
		const next = structuredClone(this.state)
		mutator(next)
		this.send(diffReports(this.state, next))
		this.state = next
		this.rev++
		this.emit()
	}

	/** Asks the device to keep its current values after power off (queued after any pending changes); false when it is not connected. */
	storeOnDevice(): boolean {
		if (!this.port) return false
		this.send([STORE])
		return true
	}

	/** Takes the app's workspace if one can be read; true once a state is loaded. */
	private readApp(): boolean {
		try {
			const s = this.read()
			if (s) this.take(s, this.openName())
		} catch (err) {
			console.error('could not read the workspace', err)
		}
		return this.loaded
	}

	private connect(): boolean {
		const port = this.open()
		if (!port) return false
		this.port = port
		this.online = true
		this.lastMeterAt = this.now()
		port.onData((buf) => this.port === port && this.onData(buf))
		port.onError(() => this.port === port && this.offline())
		this.emit()
		return true
	}

	private offline(): void {
		const was = this.online
		try {
			this.port?.close()
		} catch {
			// already gone
		}
		this.port = undefined
		this.online = false
		this.queue = []
		if (was) this.emit()
	}

	private send(reports: Parameters<typeof encodeReport>[0][]): void {
		if (!this.port) return // a reconnect sends the whole state; a queue kept until then would play old values first
		this.queue.push(...reports.map(encodeReport))
		this.pump()
	}

	private pump(): void {
		if (this.pumping || !this.port) return
		const buf = this.queue.shift()
		if (!buf) return
		try {
			this.port.write(buf)
		} catch {
			return this.offline()
		}
		this.pumping = true
		this.setTimeoutFn(() => {
			this.pumping = false
			this.pump()
		}, WRITE_GAP_MS)
	}

	private onData(buf: Buffer): void {
		if (this.deviceButton(buf)) return
		const m = this.parse(buf)
		if (!m) return
		this.lastMeterAt = this.now()
		this.meters.set(m.channel, m.level)
		this.meterDb.set(m.channel, m.db)
		this.emit()
	}

	/** A front-panel press (INST, MON, 48V, Gain) reported by the device: value in bytes 7..10, meters have FF there (capture 2026-11-14). */
	private deviceButton(b: Buffer): boolean {
		if (b.length < 16 || b[7] === 0xff || b[13] !== 0x66 || b[14] !== 0x77 || [0x22, 0x33, 0x20, 0x01, 0x01].some((x, i) => b[i] !== x)) return false
		const [group, item, on] = [b[5], b[6], b.readInt32BE(7) === 1]
		const input = group === INPUT_GROUPS.in1 ? 'in1' : group === INPUT_GROUPS.in2 ? 'in2' : undefined
		const key = (['mon', 'p48v', 'inst'] as const).find((k) => INPUT_ITEMS[k] === item)
		if (input && key) this.state.inputs[input][key] = on
		else if (group === OUTPUTS.out12.gain.group && item === OUTPUTS.out12.gain.item) this.state.outputs.out12.gainBtn = on
		else return false
		// the device already has the value, so nothing is sent
		this.rev++
		this.emit()
		return true
	}

	// Meters only flow while the audio stream runs: silence the bars when they stop.
	private checkMeters(): void {
		if (this.now() - this.lastMeterAt <= METER_TIMEOUT_MS) return
		let changed = false
		for (const [ch, v] of this.meters) if (v !== 0) (this.meters.set(ch, 0), this.meterDb.set(ch, -Infinity), (changed = true))
		if (changed) this.emit()
	}

	/** Redraws every key (a display setting such as the meter design changed). */
	redraw(): void {
		this.emit()
	}

	private emit(): void {
		for (const cb of this.listeners) cb()
	}
}
