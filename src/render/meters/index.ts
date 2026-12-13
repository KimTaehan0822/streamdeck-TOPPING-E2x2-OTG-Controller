// The designs drawn from the shared input; the plugin's own drawing stays in ../meter.ts.
import { big } from './big.js'
import { obs, obsWide } from './obs.js'
import { ring, ringClean } from './ring.js'
import { topping } from './topping.js'
import type { MeterDesign } from './types.js'
import { peakVu, vu } from './vu.js'

export type SharedDesign = 'topping' | 'obs' | 'obs-wide' | 'big' | 'vu' | 'peak-vu'
export const SHARED_DESIGNS: Record<SharedDesign, MeterDesign> = { topping, obs, 'obs-wide': obsWide, big, vu, 'peak-vu': peakVu }
export const isSharedDesign = (v: unknown): v is SharedDesign => typeof v === 'string' && Object.hasOwn(SHARED_DESIGNS, v)
/** Designs drawn on dials only; buttons that would use one keep the plugin's own look. */
export const DIAL_ONLY = { ring, 'ring-clean': ringClean }
export type DialOnlyDesign = keyof typeof DIAL_ONLY
export const isDialOnly = (v: unknown): v is DialOnlyDesign => typeof v === 'string' && Object.hasOwn(DIAL_ONLY, v)
export type { FaderRole, MeterDesign, MeterInput, MeterKeyInput } from './types.js'
