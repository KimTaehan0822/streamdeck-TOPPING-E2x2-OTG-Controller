import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadWorkspace, saveWorkspace } from '../dist/actions/workspace-spec.js'
import { volSpec } from '../dist/actions/fader-spec.js'
import { E2x2Connection } from '../dist/connection.js'
import { mixName } from '../dist/render/theme.js'
import { labels, setLabels, sourceLabel } from '../dist/state/labels.js'
import { Names } from '../dist/workspace/names.js'
import { parseNames, writeNames } from '../dist/workspace/names-file.js'
import { parseWorkspace } from '../dist/workspace/tpwork.js'
import { watchWorkspace } from '../dist/workspace/watch.js'
import { runCommand } from '../dist/web/commands.js'

const FIXTURE = readFileSync(new URL('./fixtures/workspace.TPwork', import.meta.url), 'utf8')
const FILE_ITEMS = ['sound.in12', 'sound.otg', 'sound.pb12', 'sound.pb34', 'sound.pb56', 'sound.pb78', 'input.in1', 'input.in2', 'input.mobile', 'route.out12', 'route.mobile', 'route.spdif', 'route.lp12', 'route.lp34', 'route.lp56']
const PLAIN = writeNames(FIXTURE, Object.fromEntries(FILE_ITEMS.map((id) => [id, ''])))
const settle = async () => {
	for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}

function setup(t, { running = false, spaces = { App: {}, Other: { 'sound.pb12': '다른 이름' } } } = {}) {
	setLabels()
	const dir = mkdtempSync(join(tmpdir(), 'e2x2-names-'))
	t.after(() => (setLabels(), rmSync(dir, { recursive: true, force: true })))
	mkdirSync(join(dir, 'E2X2_OTG'))
	writeFileSync(join(dir, 'sound_card_workspace_file.TPconfig'), JSON.stringify({ LastWorkspaceOpened_E2x2_OTG: 'App' }))
	const path = (name) => join(dir, 'E2X2_OTG', `E2X2_OTG_${name}.TPwork`)
	for (const [name, names] of Object.entries(spaces)) writeFileSync(path(name), writeNames(PLAIN, names))
	const sent = []
	const port = { write: (b) => sent.push(b), onData() {}, onError() {}, close() {} }
	const world = { running, timers: [], onState: undefined }
	const files = [join(dir, 'a', 'names.json'), join(dir, 'b', 'names.json')]
	const make = (saved) => {
		const conn = new E2x2Connection({
			open: () => port,
			read: () => parseWorkspace(readFileSync(path('App'), 'utf8')),
			openName: () => 'App',
			watch: (cb) => ((world.onState = cb), () => {}),
			setInterval: () => 0,
			setTimeout: (f) => f(),
			appRunning: () => false,
			saved,
		})
		const names = new Names({ conn, dir, files, running: async () => world.running, setTimeout: (f, ms) => world.timers.push([f, ms]), error() {} })
		names.start()
		conn.start()
		names.sync()
		return { conn, names }
	}
	/** Runs the waiting timers `times` rounds. */
	const run = async (times = 3) => {
		for (let i = 0; i < times; i++) {
			for (const [f] of world.timers.splice(0)) f()
			await settle()
		}
	}
	return { ...make(), make, dir, path, sent, world, files, run, inFile: (name) => parseNames(readFileSync(path(name), 'utf8')) }
}

test('file names: the app defaults, blanks and "-" are no name', () => {
	assert.deepEqual(parseNames(PLAIN), {})
	const some = { 'sound.pb34': '저작권', 'input.mobile': '게임컴', 'route.out12': '헤드폰/스피커' }
	assert.deepEqual(parseNames(writeNames(PLAIN, some)), some)
	const w = JSON.parse(PLAIN)
	w.Loopback12.OUTParmeter_text = '-'
	w.OUT34.OUTParmeter_text = '  '
	w.OUT56.OUTParmeter_text = 5
	assert.deepEqual(parseNames(JSON.stringify(w)), {})
	// "no name" that is already there stays as it is
	assert.equal(JSON.parse(writeNames(JSON.stringify(w), { 'route.lp12': '' })).Loopback12.OUTParmeter_text, '-')
})

test('a sound name goes into every Mix and the app copy; nothing but names changes', () => {
	const before = JSON.parse(PLAIN)
	for (const end of ['', '\n']) assert.ok(writeNames(PLAIN.trimEnd() + end, { 'sound.pb34': '음악' }).endsWith('}' + end)) // the app ends its files with a line break
	const after = JSON.parse(writeNames(PLAIN, { 'sound.pb34': '음악' }))
	for (const key of ['MixSaveA', 'MixSaveB', 'MixSaveC', 'MixSaveD', 'Mixer']) {
		if (!before[key]) continue
		assert.equal(after[key]['MixParmeter_4.MIXParmeter_text'], '음악', key)
		after[key]['MixParmeter_4.MIXParmeter_text'] = before[key]['MixParmeter_4.MIXParmeter_text']
	}
	assert.deepEqual(after, before)
	assert.deepEqual(JSON.parse(writeNames(writeNames(PLAIN, { 'sound.pb34': '음악' }), { 'sound.pb34': '' })), before)
})

test('names come from the loaded workspace and follow a load', (t) => {
	const x = setup(t, { spaces: { App: { 'sound.pb12': '송출컴' }, Other: { 'sound.pb12': '다른 이름' } } })
	assert.equal(volSpec({ channel: 'pb12' }).name, '송출컴')
	assert.equal(volSpec({ channel: 'pb12', name: '내 이름' }).name, '내 이름')
	assert.equal(volSpec({ channel: 'pb34' }).name, 'PB 3/4')
	loadWorkspace(x.conn, x.dir, 'Other')
	assert.equal(volSpec({ channel: 'pb12' }).name, '다른 이름')
})

test('rename: shown at once, then written without touching volumes, unsaved values or the file time', async (t) => {
	const x = setup(t)
	const old = new Date('2026-01-02T03:04:05Z')
	utimesSync(x.path('App'), old, old)
	x.conn.update((s) => void (s.mixes[0].channels.pb34.volL = 1))
	const [state, sent, values] = [x.conn.state, x.sent.length, parseWorkspace(readFileSync(x.path('App'), 'utf8'))]
	x.names.rename('sound.pb34', '  음악 ')
	assert.equal(labels().names['sound.pb34'], '음악')
	await x.run()
	assert.equal(x.inFile('App')['sound.pb34'], '음악')
	assert.deepEqual(parseWorkspace(readFileSync(x.path('App'), 'utf8')), values)
	assert.equal(statSync(x.path('App')).mtimeMs, old.getTime())
	assert.equal(x.conn.state, state)
	assert.equal(x.sent.length, sent)
	assert.equal(x.world.timers.length, 0)
	x.names.rename('sound.pb34', '')
	assert.equal(labels().names['sound.pb34'], undefined)
	await x.run()
	assert.deepEqual(x.inFile('App'), {})
})

test('while the app runs the file is left alone; the name is written once the app is gone for two checks', async (t) => {
	const x = setup(t, { running: true })
	x.names.rename('route.out12', '스피커')
	await x.run(5)
	assert.deepEqual(x.inFile('App'), {})
	assert.equal(labels().names['route.out12'], '스피커')
	// the app saves its own names on exit: the new one stays on the screen
	x.world.onState(parseWorkspace(PLAIN))
	assert.equal(labels().names['route.out12'], '스피커')
	x.world.running = false
	await x.run(1)
	assert.deepEqual(x.inFile('App'), {}, 'one check is not enough: its exit save is still being read')
	await x.run(1)
	assert.equal(x.inFile('App')['route.out12'], '스피커')
})

test('a name waiting for the app survives a restart of the plugin and goes to its own workspace', async (t) => {
	const x = setup(t, { running: true })
	x.names.rename('sound.pb12', '방송')
	loadWorkspace(x.conn, x.dir, 'Other')
	x.names.flush()
	x.world.timers.length = 0
	x.world.running = false
	x.make()
	assert.equal(labels().names['sound.pb12'], '방송')
	await x.run(4)
	assert.equal(x.inFile('App')['sound.pb12'], '방송')
	assert.equal(x.inFile('Other')['sound.pb12'], '다른 이름')
})

test('Mix names and hidden items are kept per workspace, and over a restart of the plugin', (t) => {
	const x = setup(t)
	x.names.rename('mix.1', '방송')
	x.names.hide('sound.pb78', true)
	assert.equal(mixName(1), '방송')
	assert.equal(sourceLabel('mixB'), '방송')
	loadWorkspace(x.conn, x.dir, 'Other')
	assert.equal(mixName(1), 'MIX B')
	assert.deepEqual(labels().hidden, [])
	x.names.hide('mix.3', true)
	x.names.flush()
	// the values come back from the autosave, which belongs to "Other", not to the workspace the app has open
	const state = structuredClone(x.conn.state)
	const again = x.make(() => ({ state, savedAt: Date.now(), space: x.names.current() }))
	assert.equal(again.conn.space, 'Other')
	assert.deepEqual(labels().hidden, ['mix.3'])
	loadWorkspace(again.conn, x.dir, 'App')
	assert.equal(mixName(1), '방송')
	assert.deepEqual(labels().hidden, ['sound.pb78'])
	again.names.hide('sound.pb78', false)
	assert.deepEqual(labels().hidden, [])
})

test('saving as another workspace takes names, Mix names and hidden items along', async (t) => {
	const x = setup(t)
	x.names.rename('sound.pb12', '게임')
	x.names.rename('mix.0', '헤드폰')
	x.names.hide('route.lp56', true)
	saveWorkspace(x.conn, x.dir, 'Fresh')
	assert.equal(x.inFile('Fresh')['sound.pb12'], '게임')
	assert.equal(x.conn.space, 'Fresh')
	assert.deepEqual([mixName(0), labels().hidden], ['헤드폰', ['route.lp56']])
	x.names.rename('sound.pb12', '새 이름')
	await x.run()
	assert.equal(x.inFile('Fresh')['sound.pb12'], '새 이름')
	assert.equal(x.inFile('App')['sound.pb12'], '게임')
})

test('names are cleaned: 40 characters, no control characters, "-" and the default are no name', (t) => {
	const x = setup(t)
	x.names.rename('sound.pb12', 'a\u0000b\n' + '가'.repeat(60))
	assert.equal(labels().names['sound.pb12'], 'ab' + '가'.repeat(38))
	for (const text of ['-', ' ', 'playback 1/2']) {
		x.names.rename('sound.pb12', text)
		assert.equal(labels().names['sound.pb12'], undefined, text)
	}
})

test('a workspace that cannot be written is reported and tried again', async (t) => {
	const x = setup(t)
	const blocked = join(x.dir, 'E2X2_OTG', '.E2X2_OTG_App.tmp')
	mkdirSync(blocked) // the temp file cannot be made
	x.names.rename('sound.pb12', '방송')
	await x.run()
	assert.equal(x.names.failed(), true)
	assert.equal(labels().names['sound.pb12'], '방송')
	rmSync(blocked, { recursive: true })
	await x.run()
	assert.equal(x.names.failed(), false)
	assert.equal(x.inFile('App')['sound.pb12'], '방송')
})

test('our own name write is not read back as values; the next change of the file is', async (t) => {
	const x = setup(t)
	const reads = []
	const timers = []
	let changed
	const stop = watchWorkspace((s) => reads.push(s), {
		dir: x.dir,
		watch: (p, cb) => (p.endsWith('E2X2_OTG') && (changed = cb), { on() {}, close() {} }),
		setTimeout: (f) => timers.push(f),
		clearTimeout() {},
		setInterval: () => 0,
		clearInterval() {},
	})
	x.names.rename('sound.pb12', '방송')
	await x.run()
	changed('rename', 'E2X2_OTG_App.TPwork')
	timers.splice(0).forEach((f) => f())
	assert.equal(reads.length, 0)
	// the app writes the very same text: that is a save, so it counts
	changed('change', 'E2X2_OTG_App.TPwork')
	timers.splice(0).forEach((f) => f())
	assert.equal(reads.length, 1)
	stop()
})

test('broken or foreign data in the names file is dropped', (t) => {
	const x = setup(t)
	for (const text of ['{', '[]', '{"current":5,"spaces":{"app":{"name":"App","mix":{"mix.9":"x","mix.1":7},"hidden":["nope",3,"mix.1"],"pending":[]}}}']) {
		for (const f of x.files) (mkdirSync(join(f, '..'), { recursive: true }), writeFileSync(f, text))
		x.make()
		assert.equal(mixName(1), 'MIX B')
	}
	assert.deepEqual(labels().hidden, ['mix.1'])
})

test('commands: name and hide are checked, and work while the interface is unplugged', async (t) => {
	const x = setup(t)
	const run = (body) => runCommand(body, { conn: x.conn, guard: { status: () => ({ running: false }) }, dir: x.dir, names: x.names })
	assert.deepEqual(await run({ op: 'name', id: 'mix.2', name: '녹음' }), { ok: true })
	assert.equal(mixName(2), '녹음')
	assert.deepEqual(await run({ op: 'hide', id: 'mix.2', on: true }), { ok: true })
	assert.deepEqual(labels().hidden, ['mix.2'])
	const wrong = [
		{ op: 'name', id: 'mix.4', name: 'x' },
		{ op: 'name', id: '__proto__', name: 'x' },
		{ op: 'name', id: 'mix.1', name: 5 },
		{ op: 'name', id: 'mix.1', name: 'x'.repeat(201) },
		{ op: 'hide', id: 'mix.1', on: 1 },
		{ op: 'hide', on: true },
	]
	for (const body of wrong) assert.equal((await run(body)).error, 'bad-command', JSON.stringify(body))
	x.conn.online = false
	assert.deepEqual(await run({ op: 'hide', id: 'mix.2', on: false }), { ok: true })
})
