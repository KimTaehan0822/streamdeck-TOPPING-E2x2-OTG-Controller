import { statSync } from 'node:fs'
import streamDeck, { type SingletonAction } from '@elgato/streamdeck'
import type { JsonObject } from '@elgato/utils'
import { appRestartActions } from './actions/app-restart.js'
import { faderActions } from './actions/faders.js'
import { gainActions } from './actions/gain.js'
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
import { currentWorkspacePath } from './workspace/tpwork.js'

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
	saved: () => saver.load(),
	workspaceSavedAt: () =>
		attempt(() => {
			const path = currentWorkspacePath()
			return path ? statSync(path).mtimeMs : undefined
		}, undefined),
	followApp: () => !guard.blocking(),
})
const saver = autosave(connection, copyFiles(UUID, 'mixer-state.json'))
const guard = new AppGuard({ files: copyFiles(UUID, 'app-block.json'), resend: () => connection.resend(), flush: () => saver.flush(true) })
guard.onChange(() => connection.redraw()) // the restart keys show BLOCKED

// Every action group is listed here (and in the manifest).
export const actions: SingletonAction[] = [...toggleActions(connection), ...faderActions(connection), ...gainActions(connection), ...sourceActions(connection), ...workspaceActions(connection, guard), ...appRestartActions(connection, guard)]

/** Global settings: the meter designs (dials, buttons) and the VU calibration; every key redraws with them. */
function apply(g: { meterStyle?: unknown; meterStyleKey?: unknown; vuReference?: unknown; vuPeakOffset?: unknown }): void {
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
connection.start()
saver.start()
void guard.start().catch((error) => console.error(error instanceof Error ? error.message : String(error)))
process.on('exit', () => {
	guard.stop()
	saver.stop()
	connection.stop()
})
