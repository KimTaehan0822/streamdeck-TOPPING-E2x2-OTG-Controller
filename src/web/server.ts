import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { int } from '../actions/common.js'
import { openWorkspaceName } from '../actions/workspace-spec.js'
import type { E2x2Connection } from '../connection.js'
import type { AppGuard } from '../workspace/app-block.js'
import type { Names } from '../workspace/names.js'
import { listWorkspaces } from '../workspace/tpwork.js'
import { runCommand } from './commands.js'
import { meterLevels, stateView, type Language } from './view.js'

// The mixer screen: a page on this computer only. Any web site open in a browser can send requests to a local port too,
// so every request must name our own Host, and a command our own Origin.

export const DEFAULT_PORT = 8756
/** The port setting; anything unusable means the default. */
export const portOf = (v: unknown): number => int(v, 1024, 65535) ?? DEFAULT_PORT

const FILES: Record<string, [file: string, type: string]> = {
	'/': ['index.html', 'text/html'],
	'/mixer.css': ['mixer.css', 'text/css'],
	'/mixer.js': ['mixer.js', 'text/javascript'],
	'/i18n.js': ['i18n.js', 'text/javascript'],
}
const HEADERS = {
	'Cache-Control': 'no-store',
	'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'no-referrer',
}
const STATE_MS = 30
const METER_MS = 68
const LIST_MS = 5000
const RETRY_MS = 3000
const MAX_BODY = 4096
/** A screen this far behind gets no meters; past the second limit it is dropped, and the page connects again by itself. */
const SLOW = 64 * 1024
const STUCK = 1024 * 1024

export type ServerStatus = { port: number; state: 'starting' | 'on' | 'port-busy' }
export type ServerDeps = {
	conn: E2x2Connection
	guard: AppGuard
	names: Pick<Names, 'rename' | 'hide' | 'failed'>
	/** The TOPPING folder (workspaces). */
	dir: string
	pageDir: string
	language: () => Language
	retryMs?: number
}

export class MixerServer {
	private server?: Server
	private wanted?: number
	private current: ServerStatus = { port: DEFAULT_PORT, state: 'starting' }
	private retry?: NodeJS.Timeout
	private readonly screens = new Set<ServerResponse>()
	private timers: NodeJS.Timeout[] = []
	private unsubscribe: (() => void)[] = []
	private pending?: NodeJS.Timeout
	private openName?: string
	private readonly last: Record<string, string> = {}
	private readonly listeners = new Set<() => void>()

	constructor(private readonly d: ServerDeps) {}

	status(): ServerStatus {
		return this.current
	}

	onChange(cb: () => void): () => void {
		this.listeners.add(cb)
		return () => this.listeners.delete(cb)
	}

	/** Opens the port, or moves to another one. A busy port is tried again and never swapped: it is written down in OBS docks. */
	listen(port: number): void {
		if (port === this.wanted || (port === this.current.port && this.current.state === 'on')) return
		this.close()
		this.wanted = port
		this.tell({ port, state: 'starting' })
		this.open(port)
	}

	close(): void {
		clearTimeout(this.retry)
		this.wanted = undefined
		for (const s of [...this.screens]) s.destroy()
		this.server?.close()
		this.server?.closeAllConnections()
		this.server = undefined
	}

	/** Something outside the mixer values changed (the language). */
	refresh(): void {
		if (this.screens.size) this.pending ??= setTimeout(() => this.pushNow(), STATE_MS)
	}

	/** Sends the state if it differs from what the screens have. */
	pushNow(): void {
		clearTimeout(this.pending)
		this.pending = undefined
		this.push('state', this.state())
	}

	/** Bytes the screens have not taken yet. */
	waiting(): number {
		return [...this.screens].reduce((n, s) => n + s.writableLength, 0)
	}

	address(): string | undefined {
		return (this.server?.address() as AddressInfo | null)?.address
	}

	private open(port: number): void {
		const server = createServer((req, res) => {
			this.handle(req, res).catch((e) => {
				console.error(e instanceof Error ? e.message : String(e))
				if (!res.headersSent) this.answer(res, 500)
				else res.destroy()
			})
		})
		this.server = server
		server.on('error', (e: NodeJS.ErrnoException) => {
			if (this.server !== server) return
			if (this.current.state !== 'port-busy') console.error(`mixer screen: port ${port} could not be opened (${e.code})`)
			this.tell({ port, state: 'port-busy' })
			this.retry = setTimeout(() => this.open(port), this.d.retryMs ?? RETRY_MS)
		})
		server.listen(port, '127.0.0.1', () => this.server === server && this.tell({ port: (server.address() as AddressInfo).port, state: 'on' }))
	}

	private tell(s: ServerStatus): void {
		if (s.port === this.current.port && s.state === this.current.state) return
		this.current = s
		for (const cb of this.listeners) cb()
	}

	private answer(res: ServerResponse, status: number, body: string | Buffer = '', type = 'text/plain'): void {
		res.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` }).end(body)
	}

	private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const { host, origin } = req.headers
		const own = [`127.0.0.1:${this.current.port}`, `localhost:${this.current.port}`]
		if (!host || !own.includes(host)) return this.answer(res, 403)
		const ours = origin === `http://${host}`
		const path = (req.url ?? '').split('?')[0]
		if (path === '/command') {
			if (req.method !== 'POST') return this.answer(res, 405)
			if (!ours) return this.answer(res, 403)
			return this.command(req, res)
		}
		if (req.method !== 'GET') return this.answer(res, 405)
		if (path === '/events') {
			const site = req.headers['sec-fetch-site']
			if ((origin !== undefined && !ours) || site === 'cross-site' || site === 'same-site') return this.answer(res, 403)
			return this.join(res)
		}
		if (!Object.hasOwn(FILES, path)) return this.answer(res, 404)
		const [file, type] = FILES[path]
		this.answer(res, 200, await readFile(join(this.d.pageDir, file)), type)
	}

	private async command(req: IncomingMessage, res: ServerResponse): Promise<void> {
		// a form or a plain-text request needs no permission from us to be sent from another site; JSON does
		if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return this.answer(res, 415)
		const parts: Buffer[] = []
		let size = 0
		for await (const part of req as AsyncIterable<Buffer>) {
			size += part.length
			if (size <= MAX_BODY) parts.push(part)
			else if (size > 64 * MAX_BODY) return void req.destroy()
		}
		if (size > MAX_BODY) return this.answer(res, 413)
		let body: unknown
		try {
			body = JSON.parse(Buffer.concat(parts).toString('utf8'))
		} catch {
			return this.answer(res, 400, JSON.stringify({ ok: false, error: 'bad-command' }), 'application/json')
		}
		const r = await runCommand(body, this.d)
		this.answer(res, r.ok ? 200 : r.status, JSON.stringify(r.ok ? r : { ok: false, error: r.error }), 'application/json')
		if (r.ok && (body as { op?: unknown }).op === 'workspace') this.lists()
	}

	private state() {
		const s = stateView(this.d.conn, this.d.guard, this.d.language())
		return { ...s, workspace: s.workspace ?? this.openName ?? null, namesFailed: this.d.names.failed() }
	}

	/** The workspaces, and the one the app has open: that is where the values came from until something else is loaded. */
	private lists(): void {
		const name = openWorkspaceName(this.d.dir)
		if (name !== this.openName) {
			this.openName = name
			this.refresh()
		}
		this.push('workspaces', listWorkspaces(this.d.dir))
	}

	/** A screen opened: it gets everything once, then what changes. */
	private join(res: ServerResponse): void {
		res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8' })
		res.on('error', () => {})
		res.on('close', () => this.leave(res))
		// the open screens get what is new, then this one gets all of it
		this.lists()
		this.pushNow()
		this.push('meters', meterLevels(this.d.conn))
		for (const [event, data] of Object.entries(this.last)) res.write(`event: ${event}\ndata: ${data}\n\n`)
		this.screens.add(res)
		if (this.screens.size === 1) this.follow()
	}

	private leave(res: ServerResponse): void {
		if (!this.screens.delete(res) || this.screens.size) return
		this.timers.splice(0).forEach(clearInterval)
		this.unsubscribe.splice(0).forEach((f) => f())
		clearTimeout(this.pending)
		this.pending = undefined
		this.d.guard.watch(false)
	}

	private follow(): void {
		const { conn, guard } = this.d
		const mark = () => `${conn.rev} ${conn.online} ${conn.loaded}`
		let seen = mark()
		this.unsubscribe = [
			conn.onChange(() => {
				const now = mark()
				if (now === seen) return // a meter
				seen = now
				this.refresh()
			}),
			guard.onChange(() => this.refresh()),
		]
		this.timers = [setInterval(() => this.push('meters', meterLevels(conn)), METER_MS), setInterval(() => this.lists(), LIST_MS)]
		guard.watch(true)
	}

	private push(event: 'state' | 'meters' | 'workspaces', value: unknown): void {
		const data = JSON.stringify(value)
		if (data === this.last[event]) return
		this.last[event] = data
		for (const s of [...this.screens]) {
			if (s.writableLength > STUCK) s.destroy()
			else if (event !== 'meters' || s.writableLength < SLOW) s.write(`event: ${event}\ndata: ${data}\n\n`)
		}
	}
}
