import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { E2x2Connection } from '../connection.js'
import { readCopies, writeCopies } from '../state/copies.js'
import { isItem, labels, setLabels, type ItemId, type ItemNames } from '../state/labels.js'
import { appRunningAsync } from './app.js'
import { cleanName, inFile, parseNames, writeNamesFile } from './names-file.js'

// The names and hidden items of each workspace. Names live in the workspace file, shared with the TOPPING app; Mix names and
// hidden items have no place there and stay in a file of the plugin, with the names that still wait for the app to close
// (it writes its own over the file on exit).

type Space = { name: string; mix: ItemNames; hidden: ItemId[]; pending: ItemNames }
type Store = { current?: string; spaces: Record<string, Space> }

export type NamesDeps = {
	conn: E2x2Connection
	/** The TOPPING folder. */
	dir: string
	files: string[]
	running?: () => Promise<boolean>
	setTimeout?: (fn: () => void, ms: number) => unknown
	error?: (message: string) => void
}

const SAVE_MS = 1000
const APP_MS = 2000
const RETRY_MS = 10_000
/** Checks without the app before its file is written: the one it saves on exit has to be read first. */
const GONE_CHECKS = 2

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))
const object = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const namesIn = (v: unknown, file: boolean): ItemNames =>
	Object.fromEntries(Object.entries(object(v)).flatMap(([id, name]) => (isItem(id) && inFile(id) === file && typeof name === 'string' ? [[id, cleanName(id, name)]] : [])))

function parseStore(text: string): Store | undefined {
	try {
		const raw = object(JSON.parse(text))
		const spaces: Store['spaces'] = {}
		for (const s of Object.values(object(raw.spaces)).map(object)) {
			if (typeof s.name !== 'string') continue
			spaces[s.name.toLowerCase()] = { name: s.name, mix: namesIn(s.mix, false), hidden: Array.isArray(s.hidden) ? s.hidden.filter(isItem) : [], pending: namesIn(s.pending, true) }
		}
		return { current: typeof raw.current === 'string' ? raw.current : undefined, spaces }
	} catch {
		return undefined
	}
}

export class Names {
	private store: Store = { spaces: {} }
	/** Names in the file of the current workspace. */
	private fromFile: ItemNames = {}
	private seen = -1
	private waiting = false
	private gone = 0
	private error = false
	private readonly listeners = new Set<() => void>()
	private readonly d: Required<NamesDeps>

	constructor(deps: NamesDeps) {
		this.d = { running: appRunningAsync, setTimeout: (fn, ms) => setTimeout(fn, ms), error: (m) => console.error(m), ...deps }
	}

	/** Before the connection starts: it asks for the workspace its saved values belong to. */
	start(): void {
		this.store = readCopies(this.d.files, this.d.error).map(({ text }) => parseStore(text)).find(Boolean) ?? { spaces: {} }
		this.d.conn.onChange(() => this.sync())
		if (this.unwritten().length) this.later(SAVE_MS)
	}

	onChange(cb: () => void): () => void {
		this.listeners.add(cb)
		return () => this.listeners.delete(cb)
	}

	/** The workspace the names belong to. */
	current(): string | undefined {
		return this.store.current
	}

	/** True while names could not be written to the workspace file. */
	failed(): boolean {
		return this.error
	}

	/** Follows the workspace of the connection. */
	sync(): void {
		const { conn } = this.d
		if (!conn.loaded || conn.spaceRev === this.seen) return
		this.seen = conn.spaceRev
		const { names, hidden } = labels()
		const moved = this.store.current !== conn.space
		this.store.current = conn.space
		const space = this.space()
		if (space && conn.spaceSaved) {
			// the file just written already holds the names
			space.mix = Object.fromEntries(Object.entries(names).filter(([id]) => !inFile(id as ItemId)))
			space.hidden = [...hidden]
			space.pending = {}
		}
		this.fromFile = this.readFile(space)
		if (moved || conn.spaceSaved) this.later(SAVE_MS)
		this.apply()
	}

	/** Shown at once, written soon; '' goes back to the original name. False without a workspace. */
	rename(id: ItemId, text: string): boolean {
		const space = this.space()
		if (!space) return false
		const name = cleanName(id, text)
		if ((labels().names[id] ?? '') === name) return true
		if (inFile(id)) space.pending[id] = name
		else if (name) space.mix[id] = name
		else delete space.mix[id]
		this.gone = 0
		this.later(SAVE_MS)
		this.apply()
		return true
	}

	hide(id: ItemId, on: boolean): boolean {
		const space = this.space()
		if (!space) return false
		space.hidden = [...space.hidden.filter((x) => x !== id), ...(on ? [id] : [])]
		this.later(SAVE_MS)
		this.apply()
		return true
	}

	/** Keeps the plugin's own file (also called when the plugin ends). */
	flush(): void {
		const spaces = Object.fromEntries(Object.entries(this.store.spaces).filter(([, s]) => s.hidden.length || Object.keys(s.mix).length || Object.keys(s.pending).length))
		if (this.store.current !== undefined || Object.keys(spaces).length) writeCopies(this.d.files, JSON.stringify({ current: this.store.current, spaces }), false, this.d.error)
	}

	private space(): Space | undefined {
		const name = this.store.current
		return name === undefined ? undefined : (this.store.spaces[name.toLowerCase()] ??= { name, mix: {}, hidden: [], pending: {} })
	}

	private pathOf(s: Space): string {
		return join(this.d.dir, 'E2X2_OTG', `E2X2_OTG_${s.name}.TPwork`)
	}

	private readFile(space: Space | undefined): ItemNames {
		if (!space) return {}
		try {
			return parseNames(readFileSync(this.pathOf(space), 'utf8'))
		} catch (e) {
			this.d.error(`names not read: ${messageOf(e)}`)
			return {}
		}
	}

	private apply(): void {
		const space = this.space()
		const names = Object.fromEntries(Object.entries({ ...this.fromFile, ...space?.pending, ...space?.mix }).filter(([, name]) => name))
		const next = { names, hidden: space?.hidden ?? [] }
		if (JSON.stringify(next) === JSON.stringify(labels())) return
		setLabels(next)
		this.tell()
	}

	private tell(): void {
		for (const cb of this.listeners) cb()
	}

	private unwritten(): Space[] {
		return Object.values(this.store.spaces).filter((s) => Object.keys(s.pending).length)
	}

	private later(ms: number): void {
		if (this.waiting) return
		this.waiting = true
		this.d.setTimeout(() => void this.write(), ms)
	}

	private async write(): Promise<void> {
		this.flush()
		let next: number | undefined
		if (this.unwritten().length) {
			const running = await this.d.running().catch(() => true)
			this.gone = running ? 0 : this.gone + 1
			if (this.gone < GONE_CHECKS) next = running ? APP_MS : SAVE_MS
			else if (!this.writeFiles()) next = RETRY_MS
			else this.gone = 0
		}
		this.waiting = false
		if (next !== undefined) this.later(next)
	}

	private writeFiles(): boolean {
		const before = this.error
		this.error = false
		for (const space of this.unwritten()) {
			try {
				writeNamesFile(this.pathOf(space), space.pending)
				if (space === this.space()) this.fromFile = { ...this.fromFile, ...space.pending }
				space.pending = {}
			} catch (e) {
				// a deleted workspace needs no names
				if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
					space.pending = {}
					continue
				}
				this.error = true
				this.d.error(`names not written: ${messageOf(e)}`)
			}
		}
		this.flush()
		if (this.error !== before) this.tell()
		return !this.error
	}
}
