import assert from 'node:assert/strict'
import test from 'node:test'
import { meterInput, meterView, pressFader, setMute, setVol, stepVol, volSpec } from '../dist/actions/fader-spec.js'
import { dbToRaw, rawToDb } from '../dist/protocol/report.js'
import { renderButtonFader, renderValueKey, renderVuStrip } from '../dist/render/keys.js'
import { DIAL_ONLY, SHARED_DESIGNS } from '../dist/render/meters/index.js'
import { emptyState } from '../dist/state/mixer-state.js'

// A fader key moves the same channel in the other Mixes ticked in its settings (linkMixes).
const key = (o = {}) => ({ kind: 'mix', mix: '0', channel: 'pb12', linkMixes: ['1', '2'], ...o })
/** pb12 of Mix A..D at these dB values (null = silent), and a fake connection that counts updates. */
function setup(...dbs) {
	const s = emptyState()
	dbs.forEach((db, m) => Object.assign(s.mixes[m].channels.pb12, { volL: db === null ? 0 : dbToRaw(db), volR: db === null ? 0 : dbToRaw(db) }))
	const c = { state: s, updates: 0, update: (f) => (c.updates++, f(s)) }
	const read = () => s.mixes.map((m) => (m.channels.pb12.volL === 0 ? null : Math.round(rawToDb(m.channels.pb12.volL) * 10) / 10))
	return { s, c, read }
}

test('a step moves every linked Mix by the same dB, in one update; unticked Mixes stay', () => {
	const { c, read } = setup(-10, -20, -30, -5)
	stepVol(c, volSpec(key()), 3)
	assert.deepEqual(read(), [-7, -17, -27, -5])
	stepVol(c, volSpec(key()), -6)
	assert.deepEqual(read(), [-13, -23, -33, -5])
	assert.equal(c.updates, 2)
})

test('keys without linked Mixes, with only their own Mix ticked, or on an output move alone', () => {
	for (const linkMixes of [undefined, [], ['0'], 'x', ['7', null]]) {
		const { c, read } = setup(-10, -20, -30, -5)
		const v = volSpec(key({ linkMixes }))
		stepVol(c, v, 1)
		assert.deepEqual(read(), [-9, -20, -30, -5])
		assert.equal(v.mixText, undefined)
	}
	assert.equal(volSpec({ kind: 'output', channel: 'out12', linkMixes: ['1'] }).linked, undefined)
})

test('at +12 dB the linked Mixes stop together, whichever gets there first', () => {
	const { c, read } = setup(0, 10, 11.5, 0)
	stepVol(c, volSpec(key()), 3)
	assert.deepEqual(read(), [0.5, 10.5, 12, 0])
	stepVol(c, volSpec(key()), 3)
	assert.deepEqual(read(), [0.5, 10.5, 12, 0])
})

test('a silent linked Mix is not switched on by a step, and does not hold the others back', () => {
	const { c, read } = setup(-10, null, -20, 0)
	stepVol(c, volSpec(key()), 1)
	assert.deepEqual(read(), [-9, null, -19, 0])
})

test('down: the own Mix goes to silence, linked ones stop at -60 dB and come back up', () => {
	const { c, read } = setup(-59.5, -59.5, -30, 0)
	stepVol(c, volSpec(key()), -1)
	assert.deepEqual(read(), [null, -60, -31, 0])
	stepVol(c, volSpec(key()), -1)
	assert.deepEqual(read(), [null, -60, -32, 0])
	stepVol(c, volSpec(key()), 1)
	assert.deepEqual(read(), [-60, -59, -31, 0])
})

test('a set value puts every linked Mix there, silent ones too', () => {
	const { c, read } = setup(-10, null, -30, -5)
	pressFader(c, volSpec(key()), { set: true, db: -12 })
	assert.deepEqual(read(), [-12, -12, -12, -5])
	setVol(c, volSpec(key()), -60.5)
	assert.deepEqual(read(), [null, null, null, -5])
})

test('mute stays with the own Mix', () => {
	const { s, c } = setup(-10, -20, -30, -5)
	setMute(c, volSpec(key()), 'on')
	assert.deepEqual(s.mixes.map((m) => m.channels.pb12.muteL), [true, false, false, false])
})

test('every drawing names the linked Mixes where MIX A was, uncut', () => {
	const { s } = setup(-10, -20, -30, -5)
	const none = new Map()
	for (const [linkMixes, label] of [[['1'], 'A+B'], [['1', '2', '3'], 'A+BCD']]) {
		const v = volSpec(key({ linkMixes }))
		const [view, input] = [meterView(v, s, none, false), meterInput(v, s, none, false)]
		const svgs = [
			renderVuStrip(view),
			renderButtonFader(view, 'top'),
			renderButtonFader(view, 'left'),
			renderValueKey({ mix: v.mix, mixText: v.mixText, name: v.name, value: '0.0 dB', overlay: 'none' }),
			...Object.values(SHARED_DESIGNS).flatMap((d) => [d.strip(input), d.pair(input, 'top'), d.pair(input, 'left'), d.key({ title: v.name, badge: input.badge, value: '0.0 dB', meter: input, overlay: 'none' })]),
			...Object.values(DIAL_ONLY).map((d) => d.strip(input)),
		]
		svgs.forEach((svg, i) => assert.ok(svg.includes(`>${label}<`) && !svg.includes('MIX A') && svg.includes('#75CB75'), `${label} #${i}`))
	}
	assert.equal(meterInput(volSpec(key({ mix: '2', linkMixes: ['0', '3'] })), s, none, false).badge.text, 'C+AD')
})
