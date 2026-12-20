import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { AppGuard } from '../dist/workspace/app-block.js'

const ENTRY = { kind: 'String', value: '"C:\\프로그램\\ToppingPro.lnk" --autostart' }

/** Fake process, registry and clock: nothing here touches the real app. */
function setup(t, opts = {}) {
	const { running, entry, dir } = { running: false, entry: ENTRY, dir: mkdtempSync(join(tmpdir(), 'e2x2-block-')), ...opts }
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	const files = [join(dir, 'a', 'app-block.json'), join(dir, 'b', 'app-block.json')]
	const w = { running, entry, calls: [], errors: [], timer: undefined, killWorks: true, failRemove: false, failWrite: false, checks: 0, gate: undefined }
	const stored = () => (existsSync(files[0]) ? JSON.parse(readFileSync(files[0], 'utf8')) : undefined)
	const guard = new AppGuard({
		files,
		running: async () => {
			w.checks++
			await w.gate
			return w.running
		},
		kill: async () => {
			w.calls.push('kill')
			if (w.killWorks) w.running = false
		},
		run: {
			read: async () => w.entry,
			write: async (e) => {
				if (w.failWrite) throw new Error('denied')
				w.calls.push('restore')
				w.entry = e
			},
			remove: async () => {
				if (w.failRemove) throw new Error('denied')
				w.calls.push(stored()?.entry ? 'remove after store' : 'remove before store')
				w.entry = undefined
			},
		},
		resend: () => w.calls.push('resend'),
		flush: () => w.calls.push('flush'),
		sleep: async () => {},
		setInterval: (fn) => (w.timer = fn),
		clearInterval: () => (w.timer = undefined),
		now: () => 1234,
		error: (m) => w.errors.push(m),
	})
	const settle = () => new Promise((r) => setTimeout(r, 5))
	const tick = async (n = 1) => {
		for (let i = 0; i < n; i++) w.timer?.(), await guard.idle()
	}
	return { guard, w, files, dir, stored, tick, settle }
}
const kills = (w) => w.calls.filter((c) => c === 'kill').length

test('off by default: nothing is checked, killed or changed', async (t) => {
	const { guard, w } = setup(t, { running: true })
	await guard.start()
	assert.equal(guard.status().block, 'off')
	assert.equal(guard.blocking(), false)
	assert.equal(w.timer, undefined)
	assert.deepEqual(w.calls, [])
})

test('blocking: the app is killed, then the state is resent and saved', async (t) => {
	const { guard, w, tick } = setup(t, { entry: undefined })
	await guard.enable()
	assert.equal(guard.blocking(), true)
	w.running = true
	await tick()
	assert.deepEqual(w.calls, ['kill', 'resend', 'flush'])
	assert.deepEqual(guard.status(), { running: false, block: 'blocking', closedAt: 1234, error: undefined })
})

test('turning it on while the app runs asks first', async (t) => {
	const { guard, w, tick } = setup(t, { running: true })
	await guard.enable()
	await tick(3)
	assert.equal(guard.status().block, 'ask')
	assert.equal(guard.blocking(), false) // the app still owns the values
	assert.equal(kills(w), 0)
	await guard.closeApp()
	assert.equal(guard.status().block, 'blocking')
	assert.equal(kills(w), 1)
})

test('the plugin starting while the app runs asks first; a closed app blocks', async (t) => {
	const a = setup(t)
	await a.guard.enable()
	a.guard.stop()
	const b = setup(t, { dir: a.dir, running: true, entry: undefined })
	await b.guard.start()
	await b.tick(3)
	assert.equal(b.guard.status().block, 'ask')
	assert.equal(kills(b.w), 0)
	b.w.running = false // the app closed by itself
	await b.tick(5)
	assert.equal(b.guard.status().block, 'blocking')
	const c = setup(t, { dir: a.dir, entry: undefined })
	await c.guard.start()
	assert.equal(c.guard.status().block, 'blocking')
})

test('an app closed by the user while the question waits: blocking begins only after 5 checks, so its last save is still followed', async (t) => {
	const { guard, w, tick } = setup(t, { running: true })
	await guard.enable()
	w.running = false
	await tick(4)
	assert.equal(guard.blocking(), false)
	w.running = true // a restart key closes and opens it
	await tick()
	w.running = false
	await tick(4)
	assert.equal(guard.status().block, 'ask')
	await tick()
	assert.equal(guard.blocking(), true)
	assert.equal(kills(w), 0)
})

test('an allowed app is never killed, however long it runs', async (t) => {
	const { guard, w, tick } = setup(t, { running: true })
	await guard.enable()
	guard.allow()
	await tick(3600)
	assert.equal(guard.status().block, 'allowed')
	assert.equal(kills(w), 0)
})

test('allowing while a check is under way stops its kill', async (t) => {
	const { guard, w, settle } = setup(t)
	await guard.enable()
	w.running = true
	let open
	w.gate = new Promise((r) => (open = r))
	w.timer()
	await settle()
	guard.allow()
	open()
	await guard.idle()
	assert.equal(kills(w), 0)
})

test('allowed before the app starts waits for it; a short restart stays allowed', async (t) => {
	const { guard, w, tick } = setup(t)
	await guard.enable()
	guard.allow()
	await tick(60)
	assert.equal(guard.status().block, 'allowed')
	w.running = true
	await tick()
	w.running = false
	await tick(4)
	w.running = true
	await tick()
	assert.equal(guard.status().block, 'allowed')
	assert.equal(kills(w), 0)
})

test('blocking returns after the allowed app is gone for 5 checks, or on request', async (t) => {
	const { guard, w, tick } = setup(t, { running: true })
	await guard.enable()
	guard.allow()
	await tick()
	w.running = false
	await tick(4)
	assert.equal(guard.status().block, 'allowed')
	await tick()
	assert.equal(guard.status().block, 'blocking')
	guard.allow()
	w.running = true
	await tick()
	guard.resume()
	await tick()
	assert.equal(kills(w), 1)
})

test('the autostart value is stored before it is removed, and put back unchanged', async (t) => {
	const { guard, w, stored } = setup(t)
	await guard.enable()
	assert.deepEqual(w.calls, ['remove after store'])
	assert.deepEqual(stored(), { enabled: true, entry: ENTRY })
	await guard.disable()
	assert.deepEqual(w.entry, ENTRY)
	assert.equal(guard.status().block, 'off')
	assert.deepEqual(stored(), { enabled: false })
	assert.equal(w.timer, undefined)
})

test('when the value cannot be stored it is not removed and blocking stays off', async (t) => {
	const { guard, w, dir } = setup(t)
	writeFileSync(join(dir, 'a'), '') // files where the folders should be
	writeFileSync(join(dir, 'b'), '')
	await assert.rejects(guard.enable())
	assert.deepEqual(w.calls, [])
	assert.deepEqual(w.entry, ENTRY)
	assert.equal(guard.status().block, 'off')
	assert.equal(guard.status().error, 'run-entry')
})

test('when the value cannot be removed blocking stays off', async (t) => {
	const { guard, w, stored } = setup(t)
	w.failRemove = true
	await assert.rejects(guard.enable())
	assert.equal(guard.status().block, 'off')
	assert.equal(stored().enabled, false)
	assert.deepEqual(w.entry, ENTRY)
})

test('turning it off keeps a value the app made again', async (t) => {
	const { guard, w } = setup(t)
	await guard.enable()
	const newer = { kind: 'String', value: 'newer' }
	w.entry = newer
	await guard.disable()
	assert.equal(w.entry, newer)
	assert.ok(!w.calls.includes('restore'))
})

test('a value the app made again while blocking is stored and removed again', async (t) => {
	const { guard, w, stored, tick } = setup(t)
	await guard.enable()
	w.running = true
	w.entry = { kind: 'ExpandString', value: '%X%' }
	await tick()
	assert.equal(w.entry, undefined)
	assert.deepEqual(stored().entry, { kind: 'ExpandString', value: '%X%' })
})

test('no autostart value: turning it off creates none', async (t) => {
	const { guard, w } = setup(t, { entry: undefined })
	await guard.enable()
	await guard.disable()
	assert.equal(w.entry, undefined)
	assert.deepEqual(w.calls, [])
})

test('a value that could not be put back is tried again at the next start', async (t) => {
	const a = setup(t)
	await a.guard.enable()
	a.w.failWrite = true
	await a.guard.disable()
	assert.equal(a.guard.status().block, 'off')
	assert.equal(a.guard.status().error, 'run-entry')
	const b = setup(t, { dir: a.dir, entry: undefined })
	await b.guard.start()
	assert.deepEqual(b.w.entry, ENTRY)
	assert.deepEqual(b.stored(), { enabled: false })
})

test('checks never overlap, and run only while blocking or while a screen is open', async (t) => {
	const { guard, w, settle, tick } = setup(t, { running: true })
	await guard.start()
	guard.watch(true)
	await guard.idle()
	assert.equal(guard.status().running, true)
	assert.equal(guard.status().block, 'off')
	const before = w.checks
	let open
	w.gate = new Promise((r) => (open = r))
	w.timer()
	w.timer()
	w.timer()
	await settle()
	assert.equal(w.checks, before + 1)
	open()
	await tick()
	assert.equal(kills(w), 0)
	guard.watch(false)
	assert.equal(w.timer, undefined)
})

test('closing the app without the option kills it once and stays off', async (t) => {
	const { guard, w } = setup(t, { running: true })
	await guard.closeApp()
	assert.deepEqual(w.calls, ['kill', 'resend', 'flush'])
	assert.equal(guard.status().block, 'off')
})

test('a failed kill is reported, logged once and not followed by a resend', async (t) => {
	const { guard, w, tick } = setup(t, { entry: undefined })
	await guard.enable()
	w.killWorks = false
	w.running = true
	await tick(3)
	assert.equal(guard.status().error, 'kill-failed')
	assert.equal(w.errors.length, 1)
	assert.ok(!w.calls.includes('resend'))
	w.killWorks = true
	await tick()
	assert.equal(guard.status().error, undefined)
})

test('listeners hear only real changes', async (t) => {
	const { guard, w, tick } = setup(t, { entry: undefined })
	let n = 0
	guard.onChange(() => n++)
	await guard.enable()
	assert.equal(n, 1)
	await tick(5)
	assert.equal(n, 1)
})

// --- keys while blocking (the restart is always a fake: the real one kills and starts the app) ---
const { appRestartActions } = await import('../dist/actions/app-restart.js')
const { workspaceActions } = await import('../dist/actions/workspace.js')
const { E2x2Connection } = await import('../dist/connection.js')
const { emptyState } = await import('../dist/state/mixer-state.js')

function keySetup(t, blocking) {
	const dir = mkdtempSync(join(tmpdir(), 'e2x2-keys-'))
	t.after(() => rmSync(dir, { recursive: true, force: true }))
	mkdirSync(join(dir, 'E2X2_OTG'))
	writeFileSync(join(dir, 'sound_card_workspace_file.TPconfig'), JSON.stringify({ LastWorkspaceOpened_E2x2_OTG: 'App' }))
	const app = join(dir, 'E2X2_OTG', 'E2X2_OTG_App.TPwork')
	writeFileSync(app, readFileSync(new URL('./fixtures/workspace.TPwork', import.meta.url), 'utf8'))
	const port = { write() {}, onData() {}, onError() {}, close() {} }
	const conn = new E2x2Connection({ open: () => port, read: () => emptyState(), watch: () => () => {}, setInterval: () => 0, setTimeout: (fn) => fn() })
	conn.start()
	const calls = []
	const args = [conn, { blocking: () => blocking }, dir, async (d, name) => void calls.push('restart ' + name)]
	const press = (action, settings) => action.onKeyDown({ payload: { settings }, action: { showOk: async () => calls.push('ok'), showAlert: async () => calls.push('alert') } })
	return { dir, app, conn, calls, press, restartKey: appRestartActions(...args)[0], workspaceKey: workspaceActions(...args)[0] }
}

test('restart key while blocking: no restart, no file written, alert', async (t) => {
	const k = keySetup(t, true)
	const before = readFileSync(k.app, 'utf8')
	for (const mode of ['sync', 'undo', 'plain']) await k.press(k.restartKey, { mode })
	assert.deepEqual(k.calls, ['alert', 'alert', 'alert'])
	assert.equal(readFileSync(k.app, 'utf8'), before)
	const free = keySetup(t, false)
	await free.press(free.restartKey, { mode: 'sync' })
	assert.deepEqual(free.calls, ['restart App', 'ok'])
})

test('save and load keys while blocking do their work without starting the app', async (t) => {
	const k = keySetup(t, true)
	await k.press(k.workspaceKey, { mode: 'save', name: 'New one' })
	assert.ok(existsSync(join(k.dir, 'E2X2_OTG', 'E2X2_OTG_New one.TPwork')))
	await k.press(k.workspaceKey, { mode: 'load', name: 'App' })
	assert.equal(k.conn.workspaceName, 'App')
	assert.deepEqual(k.calls, ['ok'])
	const free = keySetup(t, false)
	await free.press(free.workspaceKey, { mode: 'load', name: 'App' })
	assert.deepEqual(free.calls, ['restart App'])
})
