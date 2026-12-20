import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { dbToRaw } from '../dist/protocol/report.js'
import { autosave, parseSaved } from '../dist/state/autosave.js'
import { emptyState } from '../dist/state/mixer-state.js'

function setup(t) {
	const dir = mkdtempSync(join(tmpdir(), 'e2x2-save-'))
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const files = [join(dir, 'a', 'mixer-state.json'), join(dir, 'b', 'mixer-state.json')]
	const conn = { state: emptyState(), loaded: true, rev: 0, cb: undefined, onChange: (cb) => ((conn.cb = cb), () => (conn.cb = undefined)) }
	const timers = []
	const errors = []
	const save = autosave(conn, files, { setTimeout: (fn, ms) => timers.push({ fn, ms }), error: (m) => errors.push(m) })
	const change = (volL) => ((conn.state.outputs.out12.volL = volL), conn.rev++, conn.cb())
	const fire = () => timers.splice(0).forEach((x) => x.fn())
	return { conn, files, timers, errors, save, change, fire }
}
const volIn = (file) => JSON.parse(readFileSync(file, 'utf8')).outputs.out12.volL

test('saves one second after a change, with the latest value, into every file', (t) => {
	const { files, timers, save, change, fire } = setup(t)
	save.start()
	change(1)
	change(2)
	assert.deepEqual(timers.map((x) => x.ms), [1000])
	assert.ok(!existsSync(files[0]))
	fire()
	assert.deepEqual(files.map(volIn), [2, 2])
	change(3)
	fire()
	assert.deepEqual(files.map(volIn), [3, 3])
})

test('a meter does not cause a save', (t) => {
	const { conn, timers, save } = setup(t)
	save.start()
	conn.cb()
	assert.equal(timers.length, 0)
})

test('nothing is saved before a workspace is loaded', (t) => {
	const { conn, files, save, change, fire } = setup(t)
	conn.loaded = false
	save.start()
	change(5)
	fire()
	save.flush(true)
	assert.ok(!existsSync(files[0]))
})

test('stop saves what is pending', (t) => {
	const { conn, files, save, change } = setup(t)
	save.start()
	change(7)
	save.stop()
	assert.equal(volIn(files[0]), 7)
	assert.equal(conn.cb, undefined)
})

test('flush(true) renews the time of an unchanged file', (t) => {
	const { files, save } = setup(t)
	save.flush(true)
	utimesSync(files[0], 1, 1)
	utimesSync(files[1], 1, 1)
	save.flush()
	assert.equal(save.load().savedAt, 1000)
	save.flush(true)
	assert.ok(save.load().savedAt > 1000)
})

test('load: a broken copy falls back to the other, else the newest wins', (t) => {
	const { files, save, change } = setup(t)
	assert.equal(save.load(), undefined)
	save.start()
	change(9)
	save.flush()
	writeFileSync(files[0], '{"mixes":[')
	assert.equal(save.load().state.outputs.out12.volL, 9)
	const s = emptyState()
	s.outputs.out12.volL = 10
	writeFileSync(files[0], JSON.stringify(s))
	utimesSync(files[1], 1, 1)
	assert.equal(save.load().state.outputs.out12.volL, 10)
})

test('a folder that cannot be written is logged, the other copy is kept', (t) => {
	const { files, errors, save } = setup(t)
	writeFileSync(join(files[0], '..', '..', 'a'), 'a file where the folder should be')
	assert.doesNotThrow(() => save.flush(true))
	assert.ok(existsSync(files[1]))
	assert.equal(errors.length, 1)
})

test('parseSaved refuses a missing section, a wrong type, an unknown source and three mixes', () => {
	assert.deepEqual(parseSaved(JSON.stringify(emptyState())), emptyState())
	const broken = [
		(s) => delete s.inputs.in2,
		(s) => (s.outputs.out12.volL = '1'),
		(s) => (s.outputs.out12.volL = null), // NaN and Infinity become null in JSON
		(s) => (s.inputs.in1.p48v = 1),
		(s) => (s.outputs.out12.source = 99),
		(s) => s.mixes.pop(),
		(s) => (s.mixes = {}),
	]
	for (const f of broken) {
		const s = emptyState()
		f(s)
		assert.equal(parseSaved(JSON.stringify(s)), undefined, String(f))
	}
	for (const text of ['', 'null', '[]', '3']) assert.equal(parseSaved(text), undefined)
})

test('parseSaved limits volumes to +12 dB, gains to +20 dB and pan to 0..1', () => {
	const s = emptyState()
	s.outputs.out12.volL = 2 ** 31
	s.mixes[2].channels.otg.volR = -5
	s.mixes[2].channels.otg.panL = 4
	s.inputs.in1.gain = 2 ** 33
	const p = parseSaved(JSON.stringify(s))
	assert.equal(p.outputs.out12.volL, dbToRaw(12))
	assert.equal(p.mixes[2].channels.otg.volR, 0)
	assert.equal(p.mixes[2].channels.otg.panL, 1)
	assert.equal(p.inputs.in1.gain, dbToRaw(20))
})
