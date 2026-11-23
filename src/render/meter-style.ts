import { SHARED_DESIGNS, isSharedDesign, type MeterDesign } from './meters/index.js'

// The meter design picked in the settings (global): 'plugin' (or anything unknown) keeps this plugin's own drawing.
// Dials and buttons keep their own choice; buttons set to 'same' (or nothing) follow the dials.
let dial: MeterDesign | undefined
let key: MeterDesign | undefined

const design = (v: unknown): MeterDesign | undefined => (isSharedDesign(v) ? SHARED_DESIGNS[v] : undefined)

export function setMeterStyles(dialValue: unknown, keyValue: unknown): void {
	dial = design(dialValue)
	key = keyValue === undefined || keyValue === null || keyValue === '' || keyValue === 'same' ? dial : design(keyValue)
}

/** The shared design for dial strips, or undefined for the plugin's own. */
export const dialDesign = (): MeterDesign | undefined => dial
/** The shared design for buttons (two-key fader, Fader key with a meter), or undefined for the plugin's own. */
export const keyDesign = (): MeterDesign | undefined => key
