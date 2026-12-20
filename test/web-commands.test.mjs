import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { E2x2Connection } from '../dist/connection.js'
import { dbToRaw, rawToDb } from '../dist/protocol/report.js'
import { emptyState } from '../dist/state/mixer-state.js'
import { runCommand } from '../dist/web/commands.js'
import { meterLevels, stateView } from '../dist/web/view.js'

function setup(t, { online = true, loaded = true, running = false } = {}) {
	const dir = mkdtempSync(join(tmpdir(), 'e2x2-web-'))
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	mkdirSync(join(dir, 'E2X2_OTG'))
	const fixture = readFileSync(new URL('./fixtures/workspace.TPwork', import.meta.url), 'utf8')
	writeFileSync(join(dir, 'sound_card_workspace_file.TPconfig'), JSON.stringify({ LastWorkspaceOpened_E2x2_OTG: 'App' }))
	for (const n of ['App', 'Other']) writeFileSync(join(dir, 'E2X2_OTG', `E2X2_OTG_${n}.TPwork`), fixture)
	const s = emptyState()
	for (const m of s.mixes) m.channels.pb12.volL = m.channels.pb12.volR = dbToRaw(0)
	const port = { written: [], write: (b) => port.written.push(b), onData() {}, onError() {}, close() {} }
	const conn = new E2x2Connection({ open: () => (online ? port : undefined), read: () => (loaded ? s : undefined), watch: () => () => {}, setInterval: () => 0, setTimeout: (fn) => fn() })
	conn.start()
	const calls = []
	const status = { running, block: 'off' }
	const guard = { status: () => status, blocking: () => false, ...Object.fromEntries(['enable', 'disable', 'allow', 'resume', 'closeApp'].map((k) => [k, async () => void calls.push(k)])) }
	const run = (body) => runCommand(body, { conn, guard, dir })
	return { dir, conn, port, guard, status, calls, run }
}
const pb = { kind: 'mix', mix: 1, channel: 'pb12' }
const dbOf = (c) => [c.volL, c.volR].map((r) => Math.round(rawToDb(r) * 10) / 10)

/** Refused with this status and code, the state and the device untouched. */
async function refused(t, body, status, error) {
	const before = JSON.stringify(t.conn.state)
	const sent = t.port.written.length
	assert.deepEqual(await t.run(body), { ok: false, status, error }, JSON.stringify(body))
	assert.equal(JSON.stringify(t.conn.state), before)
	assert.equal(t.port.written.length, sent)
}

test('vol sets both sides when they are equal, and silence', async (t) => {
	const x = setup(t)
	const c = () => x.conn.state.mixes[1].channels.pb12
	assert.deepEqual(await x.run({ op: 'vol', ...pb, db: -10 }), { ok: true })
	assert.deepEqual(dbOf(c()), [-10, -10])
	await x.run({ op: 'vol', ...pb, db: null })
	assert.deepEqual([c().volL, c().volR], [0, 0])
	await x.run({ op: 'vol', ...pb, db: -20 })
	assert.deepEqual(dbOf(c()), [-20, -20])
	await x.run({ op: 'vol', kind: 'output', channel: 'out12', db: 3 })
	assert.deepEqual(dbOf(x.conn.state.outputs.out12), [3, 3])
	await x.run({ op: 'vol', kind: 'loopback', channel: 'lp34', db: -3 })
	assert.deepEqual(dbOf(x.conn.state.loopbacks.lp34), [-3, -3])
})

test('vol keeps the difference between L and R', async (t) => {
	const x = setup(t)
	x.conn.update((s) => (s.mixes[1].channels.pb12.volR = dbToRaw(-6)))
	await x.run({ op: 'vol', ...pb, db: -10 })
	assert.deepEqual(dbOf(x.conn.state.mixes[1].channels.pb12), [-10, -16])
	await x.run({ op: 'vol', ...pb, db: -58 }) // the quieter side stops at the floor instead of falling silent for good
	assert.deepEqual(dbOf(x.conn.state.mixes[1].channels.pb12), [-58, -60])
})

test('vol keeps a silent side silent', async (t) => {
	const x = setup(t)
	x.conn.update((s) => (s.mixes[1].channels.pb12.volR = 0))
	await x.run({ op: 'vol', ...pb, db: -10 })
	assert.deepEqual(dbOf(x.conn.state.mixes[1].channels.pb12), [-10, -Infinity])
})

test('values out of range or of the wrong type are refused', async (t) => {
	const x = setup(t)
	for (const db of [12.1, -60.1, NaN, Infinity, '0', undefined, true, [0]]) await refused(x, { op: 'vol', ...pb, db }, 400, 'bad-command')
	for (const db of [-1, 21, null]) await refused(x, { op: 'gain', input: 'in1', db }, 400, 'bad-command')
	for (const value of [-101, 101, '5', null]) await refused(x, { op: 'pan', ...pb, value }, 400, 'bad-command')
	for (const on of ['toggle', 1, 'true', undefined]) await refused(x, { op: 'mute', ...pb, on }, 400, 'bad-command')
	for (const mix of [4, -1, '1', 1.5]) await refused(x, { op: 'vol', ...pb, mix, db: 0 }, 400, 'bad-command')
	for (const side of ['X', 0]) await refused(x, { op: 'mute', ...pb, side, on: true }, 400, 'bad-command')
})

test('__proto__ and unknown names are refused', async (t) => {
	const x = setup(t)
	for (const body of [null, [], 'x', 3, {}, { op: 'nope' }, { op: '__proto__' }, { op: 'constructor' }]) await refused(x, body, 400, 'bad-command')
	for (const channel of ['__proto__', 'constructor', 'in4', undefined]) await refused(x, { op: 'vol', ...pb, channel, db: 0 }, 400, 'bad-command')
	await refused(x, { op: 'source', target: 'out12', source: 'toString' }, 400, 'bad-command')
	await refused(x, { op: 'source', target: '__proto__', source: 'mixA' }, 400, 'bad-command')
	await refused(x, { op: 'room', button: 'hasOwnProperty', on: true }, 400, 'bad-command')
	await refused(x, { op: 'app', action: 'constructor' }, 400, 'bad-command')
	await refused(x, { op: 'solo', kind: 'output', channel: 'out12', on: true }, 400, 'bad-command')
})

test('strip buttons: mute and solo by side, phase, link and pan', async (t) => {
	const x = setup(t)
	const c = () => x.conn.state.mixes[1].channels.pb12
	await x.run({ op: 'link', ...pb, on: false })
	assert.deepEqual([c().link, c().panL, c().panR], [false, 0.5, 0.5])
	await x.run({ op: 'mute', ...pb, side: 'R', on: true })
	assert.deepEqual([c().muteL, c().muteR], [false, true])
	await x.run({ op: 'solo', ...pb, side: 'L', on: true })
	assert.deepEqual([c().soloL, c().soloR], [true, false])
	await x.run({ op: 'phase', ...pb, side: 'R', on: true })
	assert.deepEqual([c().phaseL, c().phaseR], [false, true])
	await x.run({ op: 'pan', ...pb, side: 'L', value: -100 })
	assert.deepEqual([c().panL, c().panR], [0, 0.5])
	await x.run({ op: 'link', ...pb, on: true })
	await x.run({ op: 'phase', ...pb, side: 'L', on: true }) // linked: both
	assert.deepEqual([c().phaseL, c().phaseR], [true, true])
	assert.ok(x.port.written.length > 0)
})

test('inputs, sources and the phone buttons', async (t) => {
	const x = setup(t)
	await x.run({ op: 'gain', input: 'in2', db: 6 })
	assert.equal(Math.round(rawToDb(x.conn.state.inputs.in2.gain)), 6)
	await x.run({ op: 'input', input: 'in1', option: 'mon', on: true })
	await x.run({ op: 'input', input: 'mobile', option: 'mute', on: true })
	assert.equal(x.conn.state.inputs.in1.mon, true)
	assert.equal(x.conn.state.inputs.mobile.mute, true)
	await x.run({ op: 'source', target: 'lp12', source: 'mixC' })
	assert.equal(x.conn.state.loopbacks.lp12.source, 0x0d)
	await x.run({ op: 'room', button: 'gain', on: true })
	await x.run({ op: 'room', button: 'trs', on: false })
	assert.equal(x.conn.state.outputs.out12.gainBtn, true)
	assert.equal(x.conn.state.phones.trs, false)
})

test('48V on without confirm is refused; with it, or off, it goes through', async (t) => {
	const x = setup(t)
	const p48v = { op: 'input', input: 'in1', option: 'p48v' }
	await refused(x, { ...p48v, on: true }, 409, 'confirm')
	await refused(x, { ...p48v, on: true, confirm: 'yes' }, 409, 'confirm')
	assert.deepEqual(await x.run({ ...p48v, on: true, confirm: true }), { ok: true })
	assert.equal(x.conn.state.inputs.in1.p48v, true)
	assert.deepEqual(await x.run({ ...p48v, on: false }), { ok: true })
	assert.equal(x.conn.state.inputs.in1.p48v, false)
})

test('OTG has no 48V, INST or monitor', async (t) => {
	const x = setup(t)
	for (const option of ['p48v', 'inst', 'mon']) await refused(x, { op: 'input', input: 'mobile', option, on: true, confirm: true }, 400, 'bad-command')
	await refused(x, { op: 'input', input: 'in4', option: 'mute', on: true }, 400, 'bad-command')
})

const ALL = [
	{ op: 'vol', ...pb, db: 0 }, { op: 'gain', input: 'in1', db: 1 }, { op: 'mute', ...pb, on: true }, { op: 'solo', ...pb, on: true }, { op: 'phase', ...pb, on: true },
	{ op: 'link', ...pb, on: false }, { op: 'pan', ...pb, value: 1 }, { op: 'input', input: 'in1', option: 'p48v', on: true, confirm: true }, { op: 'source', target: 'out12', source: 'mixB' },
	{ op: 'room', button: 'hp', on: false }, { op: 'workspace', action: 'save', name: 'X' },
]

test('disconnected: every mixer command is refused, app commands are not', async (t) => {
	const x = setup(t, { online: false })
	for (const body of [...ALL, { op: 'workspace', action: 'load', name: 'App' }]) await refused(x, body, 409, 'offline')
	assert.deepEqual(await x.run({ op: 'app', action: 'close' }), { ok: true })
})

test('not loaded: only workspace load works', async (t) => {
	const x = setup(t, { loaded: false })
	for (const body of ALL) await refused(x, body, 409, 'not-loaded')
	assert.deepEqual(await x.run({ op: 'workspace', action: 'load', name: 'App' }), { ok: true })
	assert.equal(x.conn.loaded, true)
	assert.equal(x.conn.workspaceName, 'App')
})

test('saving over an existing workspace needs overwrite, in any letter case', async (t) => {
	const x = setup(t)
	await refused(x, { op: 'workspace', action: 'save', name: 'other' }, 409, 'exists')
	assert.deepEqual(await x.run({ op: 'workspace', action: 'save', name: 'Other', overwrite: true }), { ok: true })
	assert.deepEqual(await x.run({ op: 'workspace', action: 'save', name: '새 이름' }), { ok: true })
	assert.ok(existsSync(join(x.dir, 'E2X2_OTG', 'E2X2_OTG_새 이름.TPwork')))
})

test('the open workspace can be saved only while the app is closed', async (t) => {
	const x = setup(t, { running: true })
	await refused(x, { op: 'workspace', action: 'save', name: 'App', overwrite: true }, 409, 'in-use')
	x.status.running = false
	assert.deepEqual(await x.run({ op: 'workspace', action: 'save', name: 'App', overwrite: true }), { ok: true })
})

test('a bad workspace name, a missing and a broken file are refused', async (t) => {
	const x = setup(t)
	for (const name of ['..\\x', '../x', '', ' a', 3, undefined, 'a'.repeat(61)]) for (const action of ['load', 'save']) await refused(x, { op: 'workspace', action, name }, 400, 'bad-name')
	await refused(x, { op: 'workspace', action: 'load', name: 'Gone' }, 409, 'missing')
	writeFileSync(join(x.dir, 'E2X2_OTG', 'E2X2_OTG_Bad.TPwork'), '{')
	await refused(x, { op: 'workspace', action: 'load', name: 'Bad' }, 500, 'failed')
	await refused(x, { op: 'workspace', action: 'delete', name: 'App' }, 400, 'bad-command')
})

test('app commands reach the guard, and its failures come back', async (t) => {
	const x = setup(t)
	for (const action of ['close', 'block', 'unblock', 'allow', 'resume']) assert.deepEqual(await x.run({ op: 'app', action }), { ok: true })
	assert.deepEqual(x.calls, ['closeApp', 'enable', 'disable', 'allow', 'resume'])
	x.guard.enable = async () => {
		throw new Error('denied')
	}
	assert.deepEqual(await x.run({ op: 'app', action: 'block' }), { ok: false, status: 500, error: 'failed' })
	x.status.error = 'kill-failed'
	assert.deepEqual(await x.run({ op: 'app', action: 'close' }), { ok: false, status: 500, error: 'kill-failed' })
})

test('stateView: dB, null for silence, source names, and it survives JSON unchanged', (t) => {
	const x = setup(t)
	const v = stateView(x.conn, x.guard, 'ko')
	assert.deepEqual(JSON.parse(JSON.stringify(v)), v)
	assert.deepEqual([v.names, v.hidden, v.sources], [{}, [], { names: {}, hidden: [] }])
	assert.deepEqual([v.online, v.loaded, v.language, v.app.block], [true, true, 'ko', 'off'])
	assert.deepEqual(v.mixes[1].pb12, { vol: [0, 0], mute: [false, false], solo: [false, false], phase: [false, false], pan: { pair: 0, L: -100, R: 100 }, link: true })
	assert.deepEqual(v.mixes[0].otg.vol, [null, null])
	assert.equal(v.routes.out12.source, 'mixA')
	assert.equal(v.routes.lp56.source, 'pb78')
	assert.deepEqual(v.inputs.in1, { gain: 0, mute: false, phase: false, p48v: false, inst: false, mon: false })
	assert.deepEqual(v.room, { gain: false, hp: true, trs: true, aux: true })
})

test('meterLevels: L/R per sound, output and loopback, null when silent', (t) => {
	const x = setup(t)
	assert.deepEqual(meterLevels(x.conn), Array(24).fill(null))
	x.conn.meterDb.set('pb12L_A', -12.34)
	x.conn.meterDb.set('spdifR_B', -3)
	x.conn.meterDb.set('lp56R_A', -96)
	const m = meterLevels(x.conn)
	assert.equal(m[4], -12.3) // third sound
	assert.equal(m[17], -3) // third output
	assert.equal(m[23], null)
})
