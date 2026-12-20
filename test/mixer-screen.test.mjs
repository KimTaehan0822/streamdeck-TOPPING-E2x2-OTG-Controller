import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { mixerScreenActions } from '../dist/actions/mixer-screen.js'
import { renderMixerKey } from '../dist/render/keys.js'

function setup({ state = 'on', block = 'off', open } = {}) {
	const calls = []
	const [action] = mixerScreenActions({ online: false, loaded: false }, { status: () => ({ port: 9123, state }) }, { status: () => ({ running: false, block }) }, open ?? (async (url) => void calls.push(url)))
	const press = () => action.onKeyDown({ action: { showAlert: async () => void calls.push('alert') }, payload: { settings: {} } })
	const image = () => action.render({}, { dial: false, overlay: 'offline', userTitle: false })
	return { calls, press, image }
}

test('pressing opens http://127.0.0.1:<port>/, also while the device is away', async () => {
	const { calls, press, image } = setup()
	await press()
	assert.deepEqual(calls, ['http://127.0.0.1:9123/'])
	assert.equal(image(), renderMixerKey('open'))
})

test('a busy port shows PORT IN USE and alerts instead of opening', async () => {
	for (const state of ['port-busy', 'starting']) {
		const { calls, press } = setup({ state })
		await press()
		assert.deepEqual(calls, ['alert'], state)
	}
	assert.equal(setup({ state: 'port-busy' }).image(), renderMixerKey('busy'))
	assert.match(renderMixerKey('busy'), /PORT[\s\S]*IN USE/)
})

test('a waiting question shows CHECK APP and the press opens the screen that asks it', async () => {
	const { calls, press, image } = setup({ block: 'ask' })
	assert.equal(image(), renderMixerKey('ask'))
	assert.match(image(), /CHECK APP/)
	await press()
	assert.deepEqual(calls, ['http://127.0.0.1:9123/'])
})

test('a browser that cannot be opened shows the alert', async () => {
	const calls = []
	const { press, calls: alerts } = setup({ open: async () => (calls.push('open'), Promise.reject(new Error('no browser'))) })
	await press()
	assert.deepEqual([calls, alerts], [['open'], ['alert']])
})

test('the manifest and both translations name the key', () => {
	const read = (f) => JSON.parse(readFileSync(`com.haeunga0822.topping-e2x2.sdPlugin/${f}`, 'utf8'))
	const uuid = 'com.haeunga0822.topping-e2x2.mixer-screen'
	assert.equal(read('manifest.json').Actions.find((a) => a.UUID === uuid)?.Name, 'Open mixer screen')
	assert.equal(read('ko.json')[uuid].Name, '믹서 화면 열기')
	assert.equal(read('ja.json')[uuid].Name, 'ミキサー画面を開く')
})
