import { DIAL_ONLY, SHARED_DESIGNS, isDialOnly, isSharedDesign, type MeterDesign } from './meters/index.js'

// The meter design picked in the settings (global): 'plugin' (or anything unknown) keeps this plugin's own drawing.
// Dials and buttons keep their own choice; buttons set to 'same' (or nothing) follow the dials, but a dial-only design
// (Level Arc) leaves them on the plugin's own drawing.
let dial: Pick<MeterDesign, 'strip'> | undefined
let key: MeterDesign | undefined

const design = (v: unknown): MeterDesign | undefined => (isSharedDesign(v) ? SHARED_DESIGNS[v] : undefined)

export function setMeterStyles(dialValue: unknown, keyValue: unknown): void {
	dial = isDialOnly(dialValue) ? DIAL_ONLY[dialValue] : design(dialValue)
	key = design(keyValue === undefined || keyValue === null || keyValue === '' || keyValue === 'same' ? dialValue : keyValue)
}

/** The shared design for dial strips, or undefined for the plugin's own. */
export const dialDesign = (): Pick<MeterDesign, 'strip'> | undefined => dial
/** The shared design for buttons (two-key fader, Fader key with a meter), or undefined for the plugin's own. */
export const keyDesign = (): MeterDesign | undefined => key
