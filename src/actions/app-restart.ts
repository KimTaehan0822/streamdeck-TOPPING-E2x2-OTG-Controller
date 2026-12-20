import { action, type KeyDownEvent } from '@elgato/streamdeck'
import type { JsonObject } from '@elgato/utils'
import type { E2x2Connection } from '../connection.js'
import { renderRestartKey } from '../render/keys.js'
import { E2x2Action, type RenderContext } from '../runtime/base-action.js'
import { restartApp } from '../workspace/app.js'
import type { AppGuard } from '../workspace/app-block.js'
import { WORKSPACE_DIR } from '../workspace/tpwork.js'
import { openWorkspaceName, syncOpenWorkspace, undoOpenWorkspace } from './workspace-spec.js'

const mode = (s: JsonObject): 'sync' | 'undo' | 'plain' => (s.mode === 'plain' || s.mode === 'undo' ? s.mode : 'sync')

/** Restarts the TOPPING app: "sync" saves the Stream Deck values into its open workspace first, "undo" puts back the version before that, "plain" just restarts it. */
@action({ UUID: 'com.haeunga0822.topping-e2x2.app-restart' })
class AppRestartAction extends E2x2Action<JsonObject> {
	constructor(connection: E2x2Connection, private readonly dir: string, private readonly guard?: Pick<AppGuard, 'blocking'>, private readonly restart = restartApp) {
		super(connection)
	}

	protected render(settings: JsonObject, ctx: RenderContext): string {
		if (this.guard?.blocking()) return renderRestartKey({ mode: 'blocked', overlay: 'none' })
		// only sync needs a loaded workspace, so the others never show that overlay
		return renderRestartKey({ mode: mode(settings), overlay: mode(settings) !== 'sync' && ctx.overlay === 'config' ? 'none' : ctx.overlay })
	}

	override async onKeyDown(ev: KeyDownEvent<JsonObject>): Promise<void> {
		if (this.guard?.blocking()) return void ev.action.showAlert() // the option to keep the app closed is on
		try {
			const m = mode(ev.payload.settings)
			const name = m === 'sync' ? syncOpenWorkspace(this.connection, this.dir) : m === 'undo' ? undoOpenWorkspace(this.dir) : openWorkspaceName(this.dir)
			if (!name) throw new Error('No workspace is open in the TOPPING app to restart with.')
			await this.restart(this.dir, name)
			void ev.action.showOk()
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error))
			void ev.action.showAlert()
		}
	}
}

export const appRestartActions = (connection: E2x2Connection, guard?: Pick<AppGuard, 'blocking'>, dir = WORKSPACE_DIR, restart = restartApp) => [new AppRestartAction(connection, dir, guard, restart)]
