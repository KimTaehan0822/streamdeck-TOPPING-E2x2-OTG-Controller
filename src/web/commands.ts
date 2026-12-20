import type { JsonObject } from '@elgato/utils'
import { FLOOR_DB, gainSpec, GAIN_MAX_DB, GAIN_MIN_DB, MAX_DB, panSpec, setPan, setRaw, setVol } from '../actions/fader-spec.js'
import { TARGET_NAMES } from '../actions/source-spec.js'
import { effectiveSide, targetOf, type Target } from '../actions/target.js'
import { holder, linkSpec, muteSpec, outputRoomSpec, pressToggle, soloSpec, type ToggleSpec } from '../actions/toggle-spec.js'
import { loadWorkspace, saveProblem, saveWorkspace, validName } from '../actions/workspace-spec.js'
import { pick } from '../actions/common.js'
import type { E2x2Connection } from '../connection.js'
import { LOOPBACKS, OUTPUTS, SOURCES } from '../model/e2x2.js'
import { dbToRaw, rawToDb } from '../protocol/report.js'
import type { AppGuard } from '../workspace/app-block.js'
import { isItem } from '../state/labels.js'
import type { Names } from '../workspace/names.js'
import { listWorkspaces } from '../workspace/tpwork.js'

// Commands from the mixer screen. Everything is checked here: the sender is a web page. They act through the same specs as the keys.

export type CommandError = 'bad-command' | 'bad-name' | 'offline' | 'not-loaded' | 'confirm' | 'exists' | 'in-use' | 'missing' | 'failed' | 'kill-failed'
export type Result = { ok: true } | { ok: false; status: 400 | 409 | 500; error: CommandError }
export type CommandDeps = { conn: E2x2Connection; guard: Pick<AppGuard, 'status' | 'enable' | 'disable' | 'allow' | 'resume' | 'closeApp'>; dir: string; names: Pick<Names, 'rename' | 'hide'> }

class Refusal extends Error {
	constructor(readonly status: 400 | 409 | 500, readonly code: CommandError) {
		super(code)
	}
}
const bad = (): never => {
	throw new Refusal(400, 'bad-command')
}
const need = <T>(v: T | undefined): T => v ?? bad()
const flag = (v: unknown): boolean => (typeof v === 'boolean' ? v : bad())
const within = (v: unknown, min: number, max: number): number => (typeof v === 'number' && v >= min && v <= max ? v : bad())

/** What the 'input' command may switch; OTG has no preamp. */
const OPTIONS = { in1: ['p48v', 'inst', 'mon', 'phase', 'mute'], in2: ['p48v', 'inst', 'mon', 'phase', 'mute'], mobile: ['phase', 'mute'] } as const

type Body = JsonObject & Record<string, any>
/** Only what a target needs, with the types a page sends (the key settings also allow text numbers). */
const place = (b: Body, kind = b.kind): JsonObject => {
	if (kind === 'mix' && typeof b.mix !== 'number') bad()
	return { kind, mix: b.mix, channel: b.channel, side: b.side ?? 'pair' }
}
const press = (conn: E2x2Connection, spec: ToggleSpec | undefined, on: unknown) => pressToggle(conn, need(spec), flag(on) ? 'on' : 'off')

/** Moves a pair so its louder side lands on `db`: the difference between L and R stays, and a silent side stays silent. */
function moveTo(pair: { volL: number; volR: number }, db: number | null): void {
	const top = Math.max(pair.volL, pair.volR)
	const to = (raw: number): number => {
		if (db === null) return 0
		if (raw === top) return setRaw(db) // also both sides silent
		return raw <= 0 ? 0 : dbToRaw(Math.max(FLOOR_DB, rawToDb(raw) + db - rawToDb(top)))
	}
	;[pair.volL, pair.volR] = [to(pair.volL), to(pair.volR)]
}

const MIXER: Record<string, (b: Body, conn: E2x2Connection) => void> = {
	vol(b, conn) {
		const t = need(targetOf({ ...place(b), side: 'pair' }))
		const db = b.db === null ? null : within(b.db, FLOOR_DB, MAX_DB)
		conn.update((s) => moveTo(holder(s, t) as { volL: number; volR: number }, db))
	},
	gain: (b, conn) => setVol(conn, need(gainSpec({ input: b.input })), within(b.db, GAIN_MIN_DB, GAIN_MAX_DB)),
	mute: (b, conn) => press(conn, muteSpec(place(b)), b.on),
	solo: (b, conn) => press(conn, soloSpec(place(b)), b.on),
	link: (b, conn) => press(conn, linkSpec(place(b, 'mix')), b.on),
	phase(b, conn) {
		const t: Target = need(targetOf(place(b, 'mix')))
		const on = flag(b.on)
		conn.update((s) => {
			const side = effectiveSide(t, s)
			const c = holder(s, t) as { phaseL: boolean; phaseR: boolean }
			if (side !== 'R') c.phaseL = on
			if (side !== 'L') c.phaseR = on
		})
	},
	pan: (b, conn) => setPan(conn, need(panSpec(place(b, 'mix'))), within(b.value, -100, 100)),
	input(b, conn) {
		const input = need(pick(b.input, OPTIONS))
		const option = need((OPTIONS[input] as readonly ('p48v' | 'inst' | 'mon' | 'phase' | 'mute')[]).find((o) => o === b.option))
		const on = flag(b.on)
		// phantom power can damage what is plugged in: the page has to say that the user confirmed it
		if (option === 'p48v' && on && b.confirm !== true) throw new Refusal(409, 'confirm')
		conn.update((s) => void (s.inputs[input][option] = on))
	},
	source(b, conn) {
		const target = need(pick(b.target, TARGET_NAMES))
		const source = SOURCES[need(pick(b.source, SOURCES))]
		conn.update((s) => void ((target in LOOPBACKS ? s.loopbacks[target as keyof typeof LOOPBACKS] : s.outputs[target as keyof typeof OUTPUTS]).source = source))
	},
	room: (b, conn) => press(conn, outputRoomSpec({ button: b.button }), b.on),
}

function workspace(b: Body, { conn, guard, dir }: CommandDeps): void {
	if (b.action !== 'load' && b.action !== 'save') bad()
	if (!validName(b.name)) throw new Refusal(400, 'bad-name')
	const exists = listWorkspaces(dir).some((n) => n.toLowerCase() === b.name.toLowerCase())
	if (b.action === 'load') {
		if (!exists) throw new Refusal(409, 'missing')
		return loadWorkspace(conn, dir, b.name)
	}
	const closed = !guard.status().running // a running app would save its own values over its open workspace
	if (saveProblem(dir, b.name, closed)) throw new Refusal(409, 'in-use')
	if (exists && b.overwrite !== true) throw new Refusal(409, 'exists')
	saveWorkspace(conn, dir, b.name, true, closed)
}

const APP = { close: 'closeApp', block: 'enable', unblock: 'disable', allow: 'allow', resume: 'resume' } as const

async function run(body: unknown, deps: CommandDeps): Promise<void> {
	if (typeof body !== 'object' || body === null || Array.isArray(body)) bad()
	const b = body as Body
	if (b.op === 'app') {
		const action = need(pick(b.action, APP))
		await deps.guard[APP[action]]()
		if (action === 'close' && deps.guard.status().error === 'kill-failed') throw new Refusal(500, 'kill-failed')
		return
	}
	if (b.op === 'name' || b.op === 'hide') {
		if (!isItem(b.id)) return bad()
		// names are cut to 40 characters later; this only refuses nonsense
		if (b.op === 'name' && (typeof b.name !== 'string' || b.name.length > 200)) bad()
		if (!(b.op === 'name' ? deps.names.rename(b.id, b.name) : deps.names.hide(b.id, flag(b.on)))) throw new Refusal(409, 'not-loaded')
		return
	}
	const mixer = pick(b.op, MIXER)
	if (!mixer && b.op !== 'workspace') bad()
	if (!deps.conn.online) throw new Refusal(409, 'offline')
	if (!deps.conn.loaded && !(b.op === 'workspace' && b.action === 'load')) throw new Refusal(409, 'not-loaded')
	if (mixer) MIXER[mixer](b, deps.conn)
	else workspace(b, deps)
}

export async function runCommand(body: unknown, deps: CommandDeps): Promise<Result> {
	try {
		await run(body, deps)
		return { ok: true }
	} catch (e) {
		if (e instanceof Refusal) return { ok: false, status: e.status, error: e.code }
		console.error(e instanceof Error ? e.message : String(e))
		return { ok: false, status: 500, error: 'failed' }
	}
}
