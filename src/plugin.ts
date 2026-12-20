import { statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import streamDeck, { type SingletonAction } from '@elgato/streamdeck'
import type { JsonObject } from '@elgato/utils'
import { appRestartActions } from './actions/app-restart.js'
import { faderActions } from './actions/faders.js'
import { gainActions } from './actions/gain.js'
import { mixerScreenActions } from './actions/mixer-screen.js'
import { sourceActions } from './actions/source.js'
import { toggleActions } from './actions/toggles.js'
import { workspaceActions } from './actions/workspace.js'
import { E2x2Connection } from './connection.js'
import { setMeterStyles } from './render/meter-style.js'
import { setVuCalibration } from './render/meters/vu.js'
import { backupFiles, settingsKeeper } from './runtime/settings-backup.js'
import { autosave } from './state/autosave.js'
import { copyFiles } from './state/copies.js'
import { appRunning } from './workspace/app.js'
import { AppGuard } from './workspace/app-block.js'
import { Names } from './workspace/names.js'
import { currentWorkspacePath, WORKSPACE_DIR } from './workspace/tpwork.js'
import { MixerServer, portOf } from './web/server.js'
import type { Language } from './web/view.js'

// The Stream Deck app keeps no console output; send errors to the plugin's logs folder instead.
console.error = (...args: unknown[]) => streamDeck.logger.error(args.map(String).join(' '))
console.info = (...args: unknown[]) => streamDeck.logger.info(args.map(String).join(' '))

const UUID = 'com.haeunga0822.topping-e2x2'

/** `fn()`, or `fallback` (logged) when it throws. */
function attempt<T>(fn: () => T, fallback: T): T {
	try {
		return fn()
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error))
		return fallback
	}
}

export const connection: E2x2Connection = new E2x2Connection({
	appRunning: () => attempt(appRunning, true),
	saved: () => {
		const saved = saver.load()
		return saved && { ...saved, space: names.current() }
	},
	workspaceSavedAt: () =>
		attempt(() => {
			const path = currentWorkspacePath()
			return path ? statSync(path).mtimeMs : undefined
		}, undefined),
	followApp: () => !guard.blocking(),
})
const saver = autosave(connection, copyFiles(UUID, 'mixer-state.json'))
const names = new Names({ conn: connection, dir: WORKSPACE_DIR, files: copyFiles(UUID, 'names.json') })
names.onChange(() => (connection.redraw(), mixer.refresh()))
const guard = new AppGuard({ files: copyFiles(UUID, 'app-block.json'), resend: () => connection.resend(), flush: () => saver.flush(true) })
guard.onChange(() => connection.redraw()) // the restart keys show BLOCKED, the mixer key CHECK APP

/** The language picked on the settings screens; "auto" and anything unknown follow the Stream Deck app. */
let language: unknown
const LANGUAGES: readonly unknown[] = ['ko', 'en', 'ja'] satisfies Language[]
const mixer = new MixerServer({
	conn: connection,
	guard,
	names,
	dir: WORKSPACE_DIR,
	pageDir: fileURLToPath(new URL('../mixer/', import.meta.url)),
	language: () => [language, streamDeck.info.application.language].find((l): l is Language => LANGUAGES.includes(l)) ?? 'en',
})
mixer.onChange(() => connection.redraw()) // the mixer key shows PORT IN USE

// Every action group is listed here (and in the manifest).
export const actions: SingletonAction[] = [...toggleActions(connection), ...faderActions(connection), ...gainActions(connection), ...sourceActions(connection), ...workspaceActions(connection, guard), ...appRestartActions(connection, guard), ...mixerScreenActions(connection, mixer, guard)]

/** Global settings: the meter designs (dials, buttons), the VU calibration, the language and the port of the mixer screen; every key redraws with them. */
function apply(g: { meterStyle?: unknown; meterStyleKey?: unknown; vuReference?: unknown; vuPeakOffset?: unknown; language?: unknown; mixerPort?: unknown }): void {
	language = g.language
	mixer.listen(portOf(g.mixerPort))
	mixer.refresh()
	setMeterStyles(g.meterStyle, g.meterStyleKey)
	setVuCalibration(g.vuReference, g.vuPeakOffset)
	connection.redraw()
}

/** The plugin's own copy of these settings, for when the app loses them (see ./runtime/settings-backup.ts). */
const keeper = settingsKeeper({
	files: backupFiles(UUID),
	get: () => streamDeck.settings.getGlobalSettings(),
	set: (s) => streamDeck.settings.setGlobalSettings(s as JsonObject),
	apply: apply,
})
streamDeck.settings.onDidReceiveGlobalSettings((ev) => apply(keeper.fromScreen(ev.settings)))

for (const action of actions) streamDeck.actions.registerAction(action)
await streamDeck.connect()
streamDeck.ui.onDidAppear(() => void keeper.refresh())
void keeper.start()
names.start()
connection.start()
names.sync()
saver.start()
void guard.start().catch((error) => console.error(error instanceof Error ? error.message : String(error)))
process.on('exit', () => {
	mixer.close()
	guard.stop()
	saver.stop()
	names.flush()
	connection.stop()
})
