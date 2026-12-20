// The user's names of Mixes, sounds, inputs and outputs, and the items hidden on the mixer screen. Set by workspace/names.ts,
// read wherever a name is drawn.

const ids = <G extends string, K extends string>(group: G, keys: readonly K[]) => keys.map((k) => `${group}.${k}` as const)
export const ITEMS = [
	...ids('mix', ['0', '1', '2', '3']),
	...ids('sound', ['in12', 'otg', 'pb12', 'pb34', 'pb56', 'pb78']),
	...ids('input', ['in1', 'in2', 'mobile']),
	...ids('route', ['out12', 'mobile', 'spdif', 'lp12', 'lp34', 'lp56']),
] as const
export type ItemId = (typeof ITEMS)[number]
export const isItem = (v: unknown): v is ItemId => (ITEMS as readonly unknown[]).includes(v)

export type ItemNames = Partial<Record<ItemId, string>>
export type Labels = { names: ItemNames; hidden: ItemId[] }

let current: Labels = { names: {}, hidden: [] }
export const labels = (): Labels => current
export const setLabels = (l: Labels = { names: {}, hidden: [] }): void => void (current = l)
export const named = (id: ItemId, fallback: string): string => current.names[id] ?? fallback

/** A source is the same thing as these items: the first one's name counts, else the next one's. */
const SOURCE_ITEMS = {
	mixA: ['mix.0'],
	mixB: ['mix.1'],
	mixC: ['mix.2'],
	mixD: ['mix.3'],
	in1: ['input.in1'],
	in2: ['input.in2'],
	in12: ['sound.in12'],
	mobile: ['input.mobile', 'sound.otg'],
	pb12: ['sound.pb12'],
	pb34: ['sound.pb34'],
	pb56: ['sound.pb56'],
	pb78: ['sound.pb78'],
} as const satisfies Record<string, readonly ItemId[]>
export type SourceItem = keyof typeof SOURCE_ITEMS
const itemsOf = (id: SourceItem): readonly ItemId[] => SOURCE_ITEMS[id]
export const sourceLabel = (id: SourceItem): string | undefined => itemsOf(id).map((i) => current.names[i]).find(Boolean)
/** Sources whose every item is hidden. */
export const hiddenSources = (): SourceItem[] => (Object.keys(SOURCE_ITEMS) as SourceItem[]).filter((id) => itemsOf(id).every((i) => current.hidden.includes(i)))
