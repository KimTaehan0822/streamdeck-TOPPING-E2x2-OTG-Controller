import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { SHARED_DESIGNS } from '../dist/render/meters/index.js'
import { dialDesign, keyDesign, setMeterStyles } from '../dist/render/meter-style.js'
import { meterInput, volSpec } from '../dist/actions/fader-spec.js'
import { emptyState } from '../dist/state/mixer-state.js'

// The shared meter designs, copied from the TotalMix plugin (src/render/meters); these tests come with them.
mkdirSync(new URL('./out/meters/', import.meta.url), { recursive: true })
const save = (name, svg) => (writeFileSync(new URL(`./out/meters/${name}.svg`, import.meta.url), svg), svg)
const input = (o = {}) => ({
	name: 'NoneLive', leftDb: -12, rightDb: -14, fader: { db: 0 }, faderText: '0.0 dB', levelText: '-12.0 dB',
	muted: false, peek: false, overlay: 'none', ...o,
})
const keyInput = (o = {}, m = {}) => ({ title: 'NoneLive', value: '-6.0 dB', meter: { leftDb: -12, rightDb: -14, fader: { db: -6 }, muted: false, ...m }, overlay: 'none', ...o })
const ROLES = ['top', 'bottom', 'left', 'right']
const clean = (svg, label) => {
	assert.ok(!svg.includes('NaN'), `${label}: NaN`)
	assert.ok(!svg.includes('undefined'), `${label}: undefined`)
	assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'), `${label}: not one svg`)
}

for (const [id, d] of Object.entries(SHARED_DESIGNS)) {
	test(`${id}: every surface draws the name, the values and no stray NaN or cut text`, () => {
		const strip = save(`${id}-strip`, d.strip(input()))
		clean(strip, 'strip')
		assert.ok(strip.includes('NoneLive') && strip.includes('0.0'), 'strip name and fader')
		assert.ok(!strip.includes('…'), 'strip text cut')
		const key = save(`${id}-key`, d.key(keyInput()))
		clean(key, 'key')
		assert.ok(key.includes('NoneLive') && key.includes('-6.0'), 'key name and value')
		assert.ok(!key.includes('…'), 'key text cut')
		const pair = ROLES.map((r) => save(`${id}-${r}`, d.pair(input(), r)))
		pair.forEach((svg, i) => clean(svg, ROLES[i]))
		assert.ok(pair[0].includes('NoneLive') && pair[2].includes('NoneLive'), 'name on the first key of each pair')
		assert.ok(pair.join('').includes('-12.0'), 'level text somewhere on the pair')
	})

	test(`${id}: muted shows MUTED, a peek shows the fader value instead`, () => {
		const strip = save(`${id}-strip-muted`, d.strip(input({ muted: true })))
		assert.ok(strip.includes('MUTED'), 'strip MUTED')
		assert.ok(d.strip(input({ muted: true, peek: true, faderText: '-3.5 dB' })).includes('-3.5'), 'strip peek')
		assert.ok(d.key(keyInput({}, { muted: true })).includes('MUTED'), 'key MUTED')
		for (const role of ['bottom', 'right']) {
			assert.ok(d.pair(input({ muted: true }), role).includes('MUTED'), `${role} MUTED`)
			assert.ok(d.pair(input({ muted: true, peek: true, faderText: '-3.5 dB' }), role).includes('-3.5'), `${role} peek`)
		}
	})

	test(`${id}: silence, NaN, a gain fader, a badge, an empty name and a long name all draw cleanly`, () => {
		for (const [label, o] of [
			['silence', { leftDb: -Infinity, rightDb: -Infinity, levelText: '' }],
			['nan', { leftDb: NaN, rightDb: NaN }],
			['loud', { leftDb: 6, rightDb: 3, fader: { db: 6 } }],
			['gain', { fader: { linear: 0.5 }, faderText: 'Gain +12.0 dB', badge: { text: '48V', fill: 'rgb(40,140,255)' } }],
			['empty', { name: '', faderText: '', levelText: '', fader: undefined, overlay: 'setup' }],
			['long', { name: 'Streaming Mix Bus Left' }],
			['hangul', { name: '보컬 마이크' }],
		]) {
			clean(save(`${id}-strip-${label}`, d.strip(input(o))), `strip ${label}`)
			for (const r of ROLES) clean(d.pair(input(o), r), `${r} ${label}`)
			clean(d.key(keyInput({ title: o.name ?? 'NoneLive' }, { leftDb: o.leftDb ?? -12, rightDb: o.rightDb ?? -14, fader: o.fader })), `key ${label}`)
		}
		assert.ok(d.strip(input({ badge: { text: '48V', fill: 'rgb(40,140,255)' } })).includes('48V'), 'badge shown')
	})
}


test('the meter design setting: plugin keeps the own drawing, buttons follow the dials on same', () => {
	setMeterStyles('plugin', 'same')
	assert.equal(dialDesign(), undefined)
	assert.equal(keyDesign(), undefined)
	setMeterStyles('vu', 'same')
	assert.equal(dialDesign(), SHARED_DESIGNS.vu)
	assert.equal(keyDesign(), SHARED_DESIGNS.vu)
	setMeterStyles('vu', 'topping')
	assert.equal(keyDesign(), SHARED_DESIGNS.topping)
	setMeterStyles('abc', undefined)
	assert.equal(dialDesign(), undefined)
	assert.equal(keyDesign(), undefined)
	setMeterStyles('obs', 'plugin')
	assert.equal(keyDesign(), undefined)
	setMeterStyles('plugin', 'same')
})

test('meterInput gives the designs dB levels, the fader in dB and the Mix as a badge in its colour', () => {
	const s = emptyState()
	const v = volSpec({ kind: 'mix', mix: '1', channel: 'pb12' })
	const levels = new Map([['pb12L_A', -12], ['pb12R_A', -14]])
	v.map(s, () => 0x02000000) // fader at 0 dB
	const i = meterInput(v, s, levels, false)
	assert.deepEqual([i.leftDb, i.rightDb, i.name, i.badge], [-12, -14, 'PB 1/2', { text: 'MIX B', fill: '#309BE8' }])
	assert.deepEqual(i.fader, { db: 0 })
	assert.equal(i.faderText, '0.0 dB')
	assert.equal(i.levelText, '-12 dB')
	// no levels yet: silence, not NaN; a loopback has no Mix badge
	const lp = meterInput(volSpec({ kind: 'loopback', channel: 'lp12' }), s, new Map(), false)
	assert.deepEqual([lp.leftDb, lp.rightDb, lp.badge, lp.levelText], [-Infinity, -Infinity, undefined, '-∞'])
	for (const [id, d] of Object.entries(SHARED_DESIGNS)) assert.ok(!d.strip(i).includes('NaN') && d.strip(i).includes('MIX B'), id)
})

test('the VU needle eases toward a new level per key and asks for more frames until it settles', async () => {
	const { smoothNeedle, needleMoving, forgetNeedle, setNeedleClock } = await import('../dist/render/meters/vu.js')
	const d = SHARED_DESIGNS.vu
	let now = 0
	setNeedleClock(() => now)
	const loud = d.strip(input({ leftDb: -14, rightDb: -14 }))
	const quiet = d.strip(input({ leftDb: -Infinity, rightDb: -Infinity }))
	smoothNeedle('k1')
	assert.equal(d.strip(input({ leftDb: -14, rightDb: -14 })), loud, 'first frame jumps straight to the level')
	needleMoving()
	now = 40
	const falling = d.strip(input({ leftDb: -Infinity, rightDb: -Infinity }))
	assert.ok(falling !== quiet && falling !== loud, 'needle is between the two levels after 40 ms')
	assert.equal(needleMoving(), true, 'still moving, so another frame is wanted')
	assert.equal(needleMoving(), false, 'the flag clears once read')
	now = 3000
	assert.equal(d.strip(input({ leftDb: -Infinity, rightDb: -Infinity })), quiet, 'settled after a long pause')
	assert.equal(needleMoving(), false)
	smoothNeedle('k2')
	assert.equal(d.strip(input({ leftDb: -14, rightDb: -14 })), loud, 'another key keeps its own needle')
	smoothNeedle(undefined)
	forgetNeedle('k1')
	forgetNeedle('k2')
	setNeedleClock(Date.now)
})

test('the VU needle reads the peak minus the user offset against a 0 VU set in dBFS; the key shows the device peak level', async () => {
	const { setVuCalibration } = await import('../dist/render/meters/vu.js')
	const d = SHARED_DESIGNS.vu
	const angle = (svg) => {
		const m = [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" stroke="#111"/g)][0]
		return Math.atan2(+m[3] - +m[1], +m[2] - +m[4])
	}
	const at = (db) => d.strip(input({ leftDb: db, rightDb: db }))
	setVuCalibration(undefined, undefined)
	const zeroVu = angle(at(-13)) // defaults: 5 dB offset, 0 VU = -18 dBFS
	assert.ok(d.pair(input({ leftDb: -13, rightDb: -13, levelText: '-13.0 dB' }), 'bottom').includes('-13.0 dB'), 'the text is the peak level, not the estimate')
	assert.ok(!at(-13).includes('dBFS'), 'the face carries no calibration text')
	assert.deepEqual([...at(-13).matchAll(/>(\d+)</g)].map((m) => m[1]), ['20', '10', '7', '5', '3', '0', '3'], 'classic VU numbers')
	setVuCalibration(-20, 3)
	assert.ok(Math.abs(angle(at(-17)) - zeroVu) < 1e-6, '-17 peak - 3 = -20 = 0 VU at -20 reference')
	setVuCalibration('abc', '')
	assert.ok(Math.abs(angle(at(-13)) - zeroVu) < 1e-6, 'a bad reference falls back to -18 and an empty offset to 5')
	setVuCalibration(-18, 99)
	assert.ok(Math.abs(angle(at(-3)) - zeroVu) < 1e-6, 'offset clamped to 15')
	setVuCalibration(-18, -4)
	assert.ok(Math.abs(angle(at(-18)) - zeroVu) < 1e-6, 'a negative offset is held at 0')
	setVuCalibration(undefined, undefined)
})

test('the VU needle reads an average over about 300 ms, so a short burst stays low and it falls just as slowly', async () => {
	const { smoothNeedle, forgetNeedle, setNeedleClock } = await import('../dist/render/meters/vu.js')
	const d = SHARED_DESIGNS.vu
	const angle = (svg) => {
		const m = [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" stroke="#111"/g)][0]
		return Math.atan2(+m[3] - +m[1], +m[2] - +m[4])
	}
	const steady = (db) => angle(d.strip(input({ leftDb: db, rightDb: db })))
	const [at20, at22] = [steady(-20), steady(-22)] // before naming a key, so these do not feed the average
	let now = 0
	setNeedleClock(() => now)
	smoothNeedle('avg')
	d.strip(input({ leftDb: -Infinity, rightDb: -Infinity }))
	now = 40
	assert.ok(angle(d.strip(input({ leftDb: -6, rightDb: -6 }))) < at20, '40 ms of -6 dBFS still reads below -20 dBFS')
	now = 2000
	d.strip(input({ leftDb: -20, rightDb: -20 }))
	now = 2040
	assert.ok(angle(d.strip(input({ leftDb: -Infinity, rightDb: -Infinity }))) > at22, '40 ms after the sound stops it is still near -20 dBFS')
	smoothNeedle(undefined)
	forgetNeedle('avg')
	setNeedleClock(Date.now)
})

test('every design shows the Mix badge on the first key of a pair and on the Fader key, beside the name', () => {
	const badge = { text: 'MIX B', fill: '#309BE8' }
	for (const [id, d] of Object.entries(SHARED_DESIGNS)) {
		for (const role of ['top', 'left']) {
			const svg = d.pair(input({ badge }), role)
			assert.ok(svg.includes('MIX B') && svg.includes('#309BE8') && svg.includes('NoneLive'), `${id} ${role}`)
			assert.ok(!svg.includes('…') || id === 'vu', `${id} ${role}: name cut`)
		}
		const key = d.key(keyInput({ badge }))
		assert.ok(key.includes('MIX B') && key.includes('NoneLive'), `${id} key`)
		assert.ok(!d.pair(input(), 'top').includes('MIX'), `${id}: no badge, no tag`)
	}
})
