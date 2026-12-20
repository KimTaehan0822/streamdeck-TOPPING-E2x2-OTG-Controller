import streamDeck, { action, type KeyDownEvent } from '@elgato/streamdeck'
import type { JsonObject } from '@elgato/utils'
import type { E2x2Connection } from '../connection.js'
import { renderMixerKey } from '../render/keys.js'
import { E2x2Action } from '../runtime/base-action.js'
import type { MixerServer } from '../web/server.js'
import type { AppGuard } from '../workspace/app-block.js'

/** Opens the mixer screen in the browser. The screen also works while the device is away, so this key never shows OFFLINE. */
@action({ UUID: 'com.haeunga0822.topping-e2x2.mixer-screen' })
class MixerScreenAction extends E2x2Action<JsonObject> {
	constructor(
		connection: E2x2Connection,
		private readonly mixer: Pick<MixerServer, 'status'>,
		private readonly guard: Pick<AppGuard, 'status'>,
		private readonly open: (url: string) => Promise<void>,
	) {
		super(connection)
	}

	protected render(): string {
		return renderMixerKey(this.mixer.status().state === 'port-busy' ? 'busy' : this.guard.status().block === 'ask' ? 'ask' : 'open')
	}

	override async onKeyDown(ev: KeyDownEvent<JsonObject>): Promise<void> {
		const { port, state } = this.mixer.status()
		if (state !== 'on') return void ev.action.showAlert()
		try {
			await this.open(`http://127.0.0.1:${port}/`)
		} catch (error) {
			console.error(error instanceof Error ? error.message : String(error))
			void ev.action.showAlert()
		}
	}
}

export const mixerScreenActions = (connection: E2x2Connection, mixer: Pick<MixerServer, 'status'>, guard: Pick<AppGuard, 'status'>, open: (url: string) => Promise<void> = (url) => streamDeck.system.openUrl(url)) => [
	new MixerScreenAction(connection, mixer, guard, open),
]
