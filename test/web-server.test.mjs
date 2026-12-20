import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { E2x2Connection } from '../dist/connection.js'
import { emptyState } from '../dist/state/mixer-state.js'
import { MixerServer, portOf } from '../dist/web/server.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(f, ms = 3000) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) if (f()) return
	assert.fail('timed out: ' + f)
}

async function setup(t, { port = 0 } = {}) {
	const pageDir = mkdtempSync(join(tmpdir(), 'e2x2-page-'))
	for (const f of ['index.html', 'mixer.css', 'mixer.js', 'i18n.js']) writeFileSync(join(pageDir, f), `file ${f}`)
	let data
	const device = { write() {}, onData: (cb) => (data = cb), onError() {}, close() {} }
	const conn = new E2x2Connection({ open: () => device, read: () => emptyState(), watch: () => () => {}, setInterval: () => 0, setTimeout: (fn) => fn() })
	conn.start()
	const guard = { watched: [], listeners: new Set(), app: { running: false, block: 'off' }, status: () => guard.app, watch: (on) => guard.watched.push(on), onChange: (cb) => (guard.listeners.add(cb), () => guard.listeners.delete(cb)) }
	const server = new MixerServer({ conn, guard, names: { failed: () => false }, dir: pageDir, pageDir, language: () => 'ko', retryMs: 30 })
	server.listen(port)
	t.after(() => (server.close(), rmSync(pageDir, { recursive: true, force: true })))
	if (!port) await until(() => server.status().state === 'on')
	const own = () => `127.0.0.1:${server.status().port}`
	const ask = (path, { method = 'GET', headers = {}, body } = {}) =>
		new Promise((resolve, reject) => {
			const req = request({ host: '127.0.0.1', port: server.status().port, path, method, headers: { host: own(), ...headers } }, (res) => {
				let text = ''
				res.setEncoding('utf8').on('data', (d) => (text += d)).on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }))
			})
			req.on('error', reject)
			req.end(body)
		})
	const post = (body, headers = {}) => ask('/command', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', origin: `http://${own()}`, ...headers } })
	/** An open screen: the events it received, in order. */
	const open = () =>
		new Promise((resolve) => {
			const events = []
			const req = request({ host: '127.0.0.1', port: server.status().port, path: '/events', headers: { host: own() } }, (res) => {
				let text = ''
				res.setEncoding('utf8').on('data', (d) => {
					text += d
					for (let i; (i = text.indexOf('\n\n')) >= 0; text = text.slice(i + 2)) {
						const m = /^event: (\w+)\ndata: (.*)$/.exec(text.slice(0, i))
						if (m) events.push({ event: m[1], data: JSON.parse(m[2]) })
					}
				})
				res.on('error', () => {})
				resolve({ events, res, of: (e) => events.filter((x) => x.event === e), close: () => req.destroy() })
			})
			req.on('error', () => {})
			req.end()
		})
	const meter = () => data(Buffer.from('22332001013101FFFFFF391AFA667700', 'hex'))
	return { conn, guard, server, ask, post, open, meter, dir: pageDir }
}
const MUTE = { op: 'mute', kind: 'output', channel: 'out12', on: true }

test('serves the four page files and nothing else', async (t) => {
	const { ask } = await setup(t)
	const page = await ask('/')
	assert.equal(page.text, 'file index.html')
	assert.match(page.headers['content-type'], /^text\/html; charset=utf-8/)
	assert.match((await ask('/mixer.js')).headers['content-type'], /^text\/javascript/)
	assert.match((await ask('/mixer.css')).headers['content-type'], /^text\/css/)
	assert.equal((await ask('/i18n.js?x=1')).status, 200)
	for (const path of ['/../manifest.json', '/..%2fmanifest.json', '/__proto__', '/constructor', '/index.html/..', '//x']) assert.equal((await ask(path)).status, 404, path)
})

test('listens on 127.0.0.1 only', async (t) => {
	const { server } = await setup(t)
	assert.equal(server.address(), '127.0.0.1')
})

test('a foreign Host is refused everywhere', async (t) => {
	const { ask, post, conn } = await setup(t)
	for (const host of ['evil.example', 'evil.example:8756', '127.0.0.1', '127.0.0.1:1']) {
		assert.equal((await ask('/', { headers: { host } })).status, 403)
		assert.equal((await ask('/events', { headers: { host } })).status, 403)
		assert.equal((await post(MUTE, { host })).status, 403)
	}
	assert.equal(conn.state.outputs.out12.muteL, false)
})

test('localhost works as well', async (t) => {
	const { server, ask, post, conn } = await setup(t)
	const host = `localhost:${server.status().port}`
	assert.equal((await ask('/', { headers: { host } })).status, 200)
	assert.equal((await post(MUTE, { host, origin: `http://${host}` })).status, 200)
	assert.equal(conn.state.outputs.out12.muteL, true)
})

test('a command needs our Origin', async (t) => {
	const { ask, post, server, conn } = await setup(t)
	for (const origin of ['null', 'https://evil.example', `https://127.0.0.1:${server.status().port}`, 'http://127.0.0.1:1']) assert.equal((await post(MUTE, { origin })).status, 403, origin)
	assert.equal((await ask('/command', { method: 'POST', body: JSON.stringify(MUTE), headers: { 'content-type': 'application/json' } })).status, 403)
	assert.equal(conn.state.outputs.out12.muteL, false)
})

test('a command must be a JSON POST of at most 4 KB', async (t) => {
	const { ask, post, conn } = await setup(t)
	for (const type of ['text/plain', 'application/x-www-form-urlencoded', '']) assert.equal((await post(MUTE, { 'content-type': type })).status, 415)
	assert.equal((await post('{nope')).status, 400)
	assert.equal((await post({ ...MUTE, pad: 'x'.repeat(5000) })).status, 413)
	for (const method of ['GET', 'PUT', 'OPTIONS']) assert.equal((await ask('/command', { method })).status, 405)
	assert.equal(conn.state.outputs.out12.muteL, false)
	const ok = await post(MUTE, { 'content-type': 'application/json; charset=utf-8' })
	assert.deepEqual([ok.status, JSON.parse(ok.text)], [200, { ok: true }])
	const no = await post({ op: 'nope' })
	assert.deepEqual([no.status, JSON.parse(no.text)], [400, { ok: false, error: 'bad-command' }])
})

test('events for another site are refused', async (t) => {
	const { ask } = await setup(t)
	assert.equal((await ask('/events', { headers: { origin: 'https://evil.example' } })).status, 403)
	for (const site of ['cross-site', 'same-site']) assert.equal((await ask('/events', { headers: { 'sec-fetch-site': site } })).status, 403)
})

test('no answer opens itself to other sites, and the page cannot be framed', async (t) => {
	const { ask, post } = await setup(t)
	for (const r of [await ask('/'), await ask('/nope'), await post(MUTE), await post(MUTE, { origin: 'https://evil.example' })]) {
		assert.ok(!Object.keys(r.headers).some((h) => h.startsWith('access-control')))
		assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/)
		assert.equal(r.headers['x-content-type-options'], 'nosniff')
	}
})

test('a new screen gets the state, the meters and the workspaces at once', async (t) => {
	const { open, guard } = await setup(t)
	const s = await open()
	await until(() => s.of('state').length && s.of('meters').length && s.of('workspaces').length)
	assert.equal(s.of('state')[0].data.language, 'ko')
	assert.equal(s.of('meters')[0].data.length, 24)
	assert.deepEqual(s.of('workspaces')[0].data, [])
	assert.deepEqual(guard.watched, [true])
})

test('the screen knows the workspace the app has open until a key or the screen loads another', async (t) => {
	const { open, conn, dir } = await setup(t)
	mkdirSync(join(dir, 'E2X2_OTG'))
	for (const n of ['New1', 'streaming']) writeFileSync(join(dir, 'E2X2_OTG', `E2X2_OTG_${n}.TPwork`), '{}')
	writeFileSync(join(dir, 'sound_card_workspace_file.TPconfig'), JSON.stringify({ LastWorkspaceOpened_E2x2_OTG: 'streaming' }))
	const s = await open()
	await until(() => s.of('state').length && s.of('workspaces').length)
	assert.equal(s.of('state')[0].data.workspace, 'streaming')
	assert.deepEqual(s.of('workspaces')[0].data, ['New1', 'streaming'])
	conn.workspaceName = 'New1'
	conn.loadState(conn.state)
	await until(() => s.of('state').length === 2)
	assert.equal(s.of('state')[1].data.workspace, 'New1')
})

test('a key change reaches every open screen; five quick changes arrive as one, with the last value', async (t) => {
	const { open, conn } = await setup(t)
	const [a, b] = [await open(), await open()]
	await until(() => a.of('state').length && b.of('state').length)
	for (let i = 1; i <= 5; i++) conn.update((s) => (s.outputs.out12.source = [0x0b, 0x0c, 0x0d, 0x0e, 0x01][i - 1]))
	await until(() => a.of('state').length > 1 && b.of('state').length > 1)
	await sleep(100)
	assert.deepEqual([a.of('state').length, b.of('state').length], [2, 2])
	assert.equal(a.of('state')[1].data.routes.out12.source, 'in1')
})

test('meters alone send no state event; an unchanged meter is not sent again', async (t) => {
	const { open, meter } = await setup(t)
	const s = await open()
	await until(() => s.of('meters').length === 1)
	for (let i = 0; i < 50; i++) meter()
	await until(() => s.of('meters').length === 2)
	await sleep(200)
	assert.equal(s.of('meters').length, 2)
	assert.equal(s.of('state').length, 1)
})

test('a change of the TOPPING app and of the connection reaches the screen', async (t) => {
	const { open, guard, conn } = await setup(t)
	const s = await open()
	await until(() => s.of('state').length)
	guard.app = { running: true, block: 'ask' }
	guard.listeners.forEach((cb) => cb())
	await until(() => s.of('state').length === 2)
	assert.equal(s.of('state')[1].data.app.block, 'ask')
	conn.stop()
	await until(() => s.of('state').length === 3)
	assert.equal(s.of('state')[2].data.online, false)
})

test('a screen that stops reading gets no more meters and does not pile up', async (t) => {
	const { open, server, meter, conn } = await setup(t)
	const s = await open()
	await until(() => s.of('state').length)
	s.res.pause()
	let n = 0
	for (let i = 0; i < 4000; i++) conn.update((x) => (x.outputs.out12.volL = ++n * 1000)), server.pushNow(), meter()
	assert.ok(server.waiting() < 2 * 1024 * 1024, String(server.waiting()))
})

test('closing the last screen stops the timers and the app check', async (t) => {
	const { open, guard, server } = await setup(t)
	const [a, b] = [await open(), await open()]
	a.close()
	await sleep(50)
	assert.deepEqual(guard.watched, [true])
	b.close()
	await until(() => guard.watched.length === 2)
	assert.equal(guard.watched[1], false)
	assert.equal(server.waiting(), 0)
})

test('a busy port is reported and tried again', async (t) => {
	const other = createServer()
	await new Promise((r) => other.listen(0, '127.0.0.1', r))
	const port = other.address().port
	const { server } = await setup(t, { port })
	let told = 0
	server.onChange(() => told++)
	await until(() => server.status().state === 'port-busy')
	assert.equal(server.status().port, port) // never another number
	await new Promise((r) => other.close(r))
	await until(() => server.status().state === 'on')
	assert.ok(told >= 2)
})

test('another port closes the old one, with its screens; the same port changes nothing', async (t) => {
	const { server, open } = await setup(t)
	const s = await open()
	const first = server.status().port
	let closed = false
	s.res.on('close', () => (closed = true))
	server.listen(first)
	await sleep(30)
	assert.equal(closed, false)
	const probe = createServer()
	await new Promise((r) => probe.listen(0, '127.0.0.1', r))
	const free = probe.address().port
	await new Promise((r) => probe.close(r))
	server.listen(free)
	await until(() => closed && server.status().state === 'on')
	assert.equal(server.status().port, free)
})

test('portOf: 1024..65535, otherwise 8756', () => {
	for (const [v, port] of [['9000', 9000], [9000, 9000], ['', 8756], [undefined, 8756], ['80', 8756], ['70000', 8756], ['abc', 8756], ['9000.5', 8756]]) assert.equal(portOf(v), port)
})
