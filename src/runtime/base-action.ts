import {
	SingletonAction,
	type DidReceiveSettingsEvent,
	type KeyDownEvent,
	type KeyUpEvent,
	type TitleParametersDidChangeEvent,
	type WillAppearEvent,
	type WillDisappearEvent,
} from '@elgato/streamdeck'
import type { JsonObject } from '@elgato/utils'
import { followMix } from '../actions/target.js'
import type { E2x2Connection } from '../connection.js'
import { forgetNeedle, needleMoving, smoothNeedle } from '../render/meters/vu.js'
import { svgDataUrl, type Overlay } from '../render/svg.js'
import { HoldRepeater } from './hold.js'
import { REDRAW_MS, Redrawer } from './redraw.js'

export interface RenderContext {
	dial: boolean
	/** 'offline' while the E2x2 is unreachable, 'config' while no workspace is loaded, otherwise 'none'; a render may still pick 'setup'/'unsupported'/'config' itself. */
	overlay: Overlay
	/** The user set a title for this key's current state in the Stream Deck app, so the drawn text would collide with it. */
	userTitle: boolean
	/** Where that title sits on the key; set only when there is one. */
	titleAlign?: 'top' | 'middle' | 'bottom'
}

interface Instance<S extends JsonObject> {
	action: WillAppearEvent<S>['action']
	settings: S
	redrawer: Redrawer
	/** Current native state; stays unset on single-state actions. */
	state?: 0 | 1
	/** Title the user set in the Stream Deck app, by native state. */
	titles: string[]
	/** Where the Stream Deck app draws that title, by native state. */
	aligns: ('top' | 'middle' | 'bottom')[]
}

/** Lifecycle shared by every action: one connection, subscribed while any instance is visible, redraws throttled by Redrawer (meters call onChange per report). */
export abstract class E2x2Action<S extends JsonObject> extends SingletonAction<S> {
	/** Key-hold repeaters by action id; stopped when the action disappears. */
	protected readonly holds = new Map<string, HoldRepeater>()
	private readonly instances = new Map<string, Instance<S>>()
	private unsubscribe?: () => void

	constructor(protected readonly connection: E2x2Connection) {
		super()
	}

	protected abstract render(settings: S, ctx: RenderContext): string

	/** Settings with a followed output's current Mix filled in (see followMix); undefined when that output plays something other than a Mix. */
	protected follow(settings: JsonObject): JsonObject | undefined {
		return followMix(settings, this.connection.state)
	}
	/** A key that follows an output which plays something other than a Mix (shown as NOT A MIX). */
	protected noMix(settings: JsonObject): boolean {
		return settings.mix === 'follow' && !this.follow(settings)
	}

	/** Native state for a two-state action, so the user's per-state icon and title follow the mixer. */
	protected keyState(_settings: S): 0 | 1 | undefined {
		return undefined
	}

	override async onWillAppear(ev: WillAppearEvent<S>): Promise<void> {
		const action = ev.action
		const redrawer = new Redrawer(async (image) => {
			try {
				if (action.isDial()) await action.setFeedback({ canvas: image })
				else if (action.isKey()) await action.setImage(image)
			} catch (error) {
				console.error(error instanceof Error ? error.message : String(error))
				throw error // Redrawer forgets the image and retries
			}
		})
		this.instances.set(action.id, { action, settings: ev.payload.settings, redrawer, titles: [], aligns: [] })
		if (action.isDial()) {
			await action.setFeedbackLayout('layouts/strip.json').catch((error) => {
				console.error(error instanceof Error ? error.message : String(error))
			})
		}
		if (this.instances.get(action.id)?.action !== action) return // disappeared while awaiting
		this.unsubscribe ??= this.connection.onChange(() => this.refresh())
		this.refresh(action.id)
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<S>): void {
		const instance = this.instances.get(ev.action.id)
		if (!instance) return
		instance.settings = ev.payload.settings
		this.refresh(ev.action.id)
	}

	override onTitleParametersDidChange(ev: TitleParametersDidChangeEvent<S>): void {
		const instance = this.instances.get(ev.action.id)
		if (!instance) return
		instance.titles[ev.payload.state ?? 0] = ev.payload.titleParameters.showTitle ? ev.payload.title : ''
		instance.aligns[ev.payload.state ?? 0] = ev.payload.titleParameters.titleAlignment
		this.refresh(ev.action.id)
	}

	override onWillDisappear(ev: WillDisappearEvent<S>): void {
		this.instances.get(ev.action.id)?.redrawer.dispose()
		forgetNeedle(ev.action.id)
		this.instances.delete(ev.action.id)
		this.holds.get(ev.action.id)?.stop()
		this.holds.delete(ev.action.id)
		if (this.instances.size === 0) {
			this.unsubscribe?.()
			this.unsubscribe = undefined
		}
	}

	/** Steps once now and keeps repeating until key-up or the action disappears. A multi-action never gets willDisappear or a reliable key-up, so it steps once. */
	protected hold(action: KeyDownEvent<S>['action'], step: () => void): void {
		if (action.isInMultiAction()) return step()
		const id = action.id
		this.holds.get(id)?.stop()
		const repeater = new HoldRepeater(step)
		this.holds.set(id, repeater)
		repeater.start()
	}

	override onKeyUp(ev: KeyUpEvent<S>): void {
		this.holds.get(ev.action.id)?.stop()
	}

	protected refresh(id?: string): void {
		for (const [key, instance] of this.instances) {
			if (id !== undefined && key !== id) continue
			const state = this.keyState(instance.settings)
			if (state !== undefined && state !== instance.state && instance.action.isKey()) {
				instance.state = state
				instance.action.setState(state).catch((error) => console.error(error instanceof Error ? error.message : String(error)))
			}
			const ctx: RenderContext = {
				dial: instance.action.isDial(),
				overlay: !this.connection.online ? 'offline' : this.connection.loaded ? 'none' : 'config',
				userTitle: !!instance.titles[instance.state ?? 0],
				titleAlign: instance.titles[instance.state ?? 0] ? (instance.aligns[instance.state ?? 0] ?? 'bottom') : undefined,
			}
			// A VU needle still easing toward its level asks for another frame, even when no new level arrives.
			const draw = (): string => {
				smoothNeedle(key)
				needleMoving()
				try {
					const image = svgDataUrl(this.render(instance.settings, ctx))
					if (needleMoving()) setTimeout(() => instance.redrawer.request(draw), REDRAW_MS)
					return image
				} finally {
					smoothNeedle(undefined)
				}
			}
			instance.redrawer.request(draw)
		}
	}
}
