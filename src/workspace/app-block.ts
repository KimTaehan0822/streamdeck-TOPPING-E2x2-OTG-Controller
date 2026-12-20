import { readCopies, writeCopies } from '../state/copies.js'
import { appRunningAsync, killApp } from './app.js'
import { runStore, type RunEntry, type RunStore } from './run-entry.js'

// Optional: keeps the TOPPING app closed, so its remembered values cannot replace the plugin's. The driver is not touched.
// The app is force-closed (a normal exit would save its old values over the workspace file).

/** ask: the app was already running when blocking began, so the user decides. allowed: left alone until the user says so or it exits. */
export type BlockState = 'off' | 'ask' | 'blocking' | 'allowed'
export type AppStatus = { running: boolean; block: BlockState; closedAt?: number; error?: 'kill-failed' | 'run-entry' }

type Stored = { enabled: boolean; entry?: RunEntry }

export type GuardDeps = {
	files: string[]
	/** Sends the plugin's whole state to the device again. */
	resend: () => void
	/** Saves the plugin's state with a new file time, so it stays newer than what the app wrote on its start. */
	flush: () => void
	running?: () => Promise<boolean>
	kill?: () => Promise<void>
	run?: RunStore
	sleep?: (ms: number) => Promise<void>
	setInterval?: (fn: () => void, ms: number) => unknown
	clearInterval?: (timer: unknown) => void
	now?: () => number
	error?: (message: string) => void
}

const CHECK_MS = 1000
/** Checks without the app before an allowed one counts as closed: time to follow the file it saves on exit, and to sit out a restart by a key. */
const GONE_CHECKS = 5
const EXIT_CHECKS = 10
const EXIT_WAIT_MS = 200

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))

export class AppGuard {
	private block: BlockState = 'off'
	private running = false
	private closedAt?: number
	private error?: AppStatus['error']
	private stored: Stored = { enabled: false }
	private watching = false
	private seen = false
	private gone = 0
	private timer?: unknown
	private busy = false
	private logged = ''
	private told = ''
	private tail: Promise<unknown> = Promise.resolve()
	private readonly listeners = new Set<() => void>()
	private readonly d: Required<GuardDeps>

	constructor(deps: GuardDeps) {
		this.d = {
			running: appRunningAsync,
			kill: killApp,
			run: runStore(),
			sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
			setInterval: (fn, ms) => setInterval(fn, ms),
			clearInterval: (t) => clearInterval(t as NodeJS.Timeout),
			now: Date.now,
			error: (m) => console.error(m),
			...deps,
		}
		this.told = JSON.stringify(this.status())
	}

	status(): AppStatus {
		return { running: this.running, block: this.block, closedAt: this.closedAt, error: this.error }
	}

	blocking(): boolean {
		return this.block === 'blocking'
	}

	onChange(cb: () => void): () => void {
		this.listeners.add(cb)
		return () => this.listeners.delete(cb)
	}

	/** Resolves when everything asked so far is done. */
	async idle(): Promise<void> {
		await this.tail
	}

	start(): Promise<void> {
		return this.queue(async () => {
			this.stored = this.load()
			if (!this.stored.enabled) return this.restore()
			this.running = await this.check()
			this.askOrBlock()
			await this.purge()
		})
	}

	stop(): void {
		this.watching = false
		this.setTimer(false)
	}

	/** Turns blocking on. The app's autostart value is stored first; when that fails nothing is changed. */
	enable(): Promise<void> {
		return this.queue(async () => {
			if (this.block !== 'off') return
			try {
				const entry = await this.d.run.read()
				this.save({ enabled: true, entry: entry ?? this.stored.entry })
				if (entry) await this.d.run.remove()
			} catch (e) {
				if (this.stored.enabled) this.save({ ...this.stored, enabled: false }) // the value stays stored; start() puts it back if it is gone
				this.error = 'run-entry'
				throw e
			}
			this.error = undefined
			this.running = await this.check()
			this.askOrBlock()
		})
	}

	disable(): Promise<void> {
		return this.queue(async () => {
			this.block = 'off'
			this.save({ ...this.stored, enabled: false })
			await this.restore()
		})
	}

	/** Leaves the app alone from now on, also one that is started later. */
	allow(): void {
		if (this.block === 'off') return
		this.block = 'allowed'
		this.seen = false
		this.gone = 0
		this.tell()
	}

	resume(): void {
		if (this.block === 'allowed') this.block = 'blocking'
		this.tell()
	}

	/** Closes the app now; with the option on, blocking (again) begins. */
	closeApp(): Promise<void> {
		return this.queue(async () => {
			if (this.block !== 'off') this.block = 'blocking'
			await this.close()
		})
	}

	/** A screen that shows the app's state is open. */
	watch(on: boolean): void {
		this.watching = on
		this.setTimer(on || this.block !== 'off')
		if (on) this.tick()
	}

	private readonly tick = (): void => {
		if (this.busy) return
		this.busy = true
		void this.queue(async () => {
			this.running = await this.check()
			if (this.block === 'ask' || this.block === 'allowed') {
				// blocking waits a few checks after the app is gone: the file it saves on exit is still followed, and a restart is not an exit
				if (this.running) (this.seen = true), (this.gone = 0)
				else if (this.seen && ++this.gone >= GONE_CHECKS) await this.begin()
			} else if (this.blocking() && this.running) await this.close()
		})
			.catch((e) => this.log(messageOf(e)))
			.finally(() => (this.busy = false))
	}

	/** A running app is asked about first. */
	private askOrBlock(): void {
		this.block = this.running ? 'ask' : 'blocking'
		this.seen = true
		this.gone = 0
	}

	private async begin(): Promise<void> {
		this.block = 'blocking'
		await this.purge()
	}

	private async close(): Promise<void> {
		try {
			await this.d.kill()
		} catch (e) {
			this.log(messageOf(e))
		}
		this.running = await this.check()
		for (let i = 0; this.running && i < EXIT_CHECKS; i++) {
			await this.d.sleep(EXIT_WAIT_MS)
			this.running = await this.check()
		}
		if (this.running) {
			this.error = 'kill-failed'
			return this.log('The TOPPING app did not close.')
		}
		if (this.error === 'kill-failed') this.error = undefined
		this.logged = ''
		this.closedAt = this.d.now()
		this.d.resend()
		this.d.flush()
		await this.purge()
	}

	private check(): Promise<boolean> {
		return this.d.running()
	}

	/** Removes the app's autostart value while the option is on (the app may make it again when it runs). */
	private async purge(): Promise<void> {
		if (!this.stored.enabled) return
		try {
			const entry = await this.d.run.read()
			if (!entry) return
			this.save({ enabled: true, entry })
			await this.d.run.remove()
			if (this.error === 'run-entry') this.error = undefined
		} catch (e) {
			this.error = 'run-entry'
			this.log(messageOf(e))
		}
	}

	/** Puts the stored autostart value back, unless there is one already; kept for the next start when that fails. */
	private async restore(): Promise<void> {
		const { entry } = this.stored
		if (!entry) return
		try {
			if (!(await this.d.run.read())) await this.d.run.write(entry)
			this.save({ enabled: false })
			this.error = undefined
		} catch (e) {
			this.error = 'run-entry'
			this.log(messageOf(e))
		}
	}

	private load(): Stored {
		for (const { text } of readCopies(this.d.files, this.d.error))
			try {
				const { enabled, entry } = JSON.parse(text)
				const usable = (entry?.kind === 'String' || entry?.kind === 'ExpandString') && typeof entry.value === 'string'
				if (typeof enabled === 'boolean') return usable ? { enabled, entry: { kind: entry.kind, value: entry.value } } : { enabled }
			} catch {
				// broken copy: the other one
			}
		return { enabled: false }
	}

	private save(stored: Stored): void {
		if (!writeCopies(this.d.files, JSON.stringify(stored), false, this.d.error)) throw new Error('The app block setting could not be saved.')
		this.stored = stored
	}

	/** One job at a time; the timer and the listeners follow each. */
	private queue(job: () => Promise<void>): Promise<void> {
		const run = this.tail.then(job).finally(() => {
			this.setTimer(this.watching || this.block !== 'off')
			this.tell()
		})
		this.tail = run.catch(() => {})
		return run
	}

	private setTimer(on: boolean): void {
		if (on) this.timer ??= this.d.setInterval(this.tick, CHECK_MS)
		else if (this.timer !== undefined) this.d.clearInterval(this.timer), (this.timer = undefined)
	}

	private tell(): void {
		const now = JSON.stringify(this.status())
		if (now === this.told) return
		this.told = now
		for (const cb of this.listeners) cb()
	}

	/** The check runs every second, so the same message is logged once. */
	private log(message: string): void {
		if (message !== this.logged) this.d.error(message)
		this.logged = message
	}
}
