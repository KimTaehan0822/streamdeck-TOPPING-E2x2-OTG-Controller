import { readFileSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { isItem, type ItemId, type ItemNames } from '../state/labels.js'

// The names the TOPPING app keeps in a workspace file. Mix names have no place there (see names.ts).

type Place = { sections: string[]; field: string; standard: string }
const MIXES = ['MixSaveA', 'MixSaveB', 'MixSaveC', 'MixSaveD', 'Mixer'] // "Mixer" is the app's copy of the selected Mix
const sound = (strip: number, standard: string): Place => ({ sections: MIXES, field: `MixParmeter_${strip}.MIXParmeter_text`, standard })
const input = (section: string, standard: string): Place => ({ sections: [section], field: 'INParmeter_text', standard })
const route = (section: string, standard: string): Place => ({ sections: [section], field: 'OUTParmeter_text', standard })
/** Where each name is, with the name the app gives it at first. */
const PLACES: Partial<Record<ItemId, Place>> = {
	'sound.in12': sound(1, 'IN1+2'),
	'sound.otg': sound(2, 'Mobile IN'),
	'sound.pb12': sound(3, 'Playback 1/2'),
	'sound.pb34': sound(4, 'Playback 3/4'),
	'sound.pb56': sound(5, 'Playback 5/6'),
	'sound.pb78': sound(6, 'Playback 7/8'),
	'input.in1': input('IN1', 'IN 1'),
	'input.mobile': input('IN2', 'Mobile IN'),
	'input.in2': input('IN3', 'IN 2'),
	'route.out12': route('OUT12', 'Output 1+2'),
	'route.mobile': route('OUT34', 'Mobile OUT'),
	'route.spdif': route('OUT56', 'S/PDIF OUT'),
	'route.lp12': route('Loopback12', 'Loopback 1+2'),
	'route.lp34': route('Loopback34', 'Loopback 3+4'),
	'route.lp56': route('Loopback56', 'Loopback 5+6'),
}
const entries = Object.entries(PLACES) as [ItemId, Place][]
export const inFile = (id: ItemId): boolean => id in PLACES

const MAX = 40
/** The name as it is kept; '' = no name (nothing typed, "-" or the app's own first name). */
export function cleanName(id: ItemId, text: unknown): string {
	if (typeof text !== 'string') return ''
	const name = Array.from(text.replace(/[\u0000-\u001f\u007f]/g, '').trim()).slice(0, MAX).join('').trim()
	return name === '-' || name.toLowerCase() === PLACES[id]?.standard.toLowerCase() ? '' : name
}

type Sections = Record<string, Record<string, unknown> | undefined>
const read = (w: Sections, id: ItemId, p: Place) => cleanName(id, w[p.sections[0]]?.[p.field])

export function parseNames(json: string): ItemNames {
	const w = JSON.parse(json) as Sections
	return Object.fromEntries(entries.map(([id, p]) => [id, read(w, id, p)]).filter(([, name]) => name))
}

/** Puts names into a workspace ('' = the app's first name back); everything else stays as it is. */
export function writeNames(json: string, names: ItemNames): string {
	const w = JSON.parse(json) as Sections
	let changed = false
	for (const [id, name] of Object.entries(names)) {
		const p = isItem(id) ? PLACES[id] : undefined
		if (!p || read(w, id as ItemId, p) === name) continue
		for (const key of p.sections) {
			const section = w[key]
			if (!section) continue
			section[p.field] = name || p.standard
			changed = true
		}
	}
	return changed ? JSON.stringify(w, null, 4) + (json.endsWith('\n') ? '\n' : '') : json
}

const OWN_MS = 2000
let own: { text: string; until: number } | undefined
/** True once for the text writeNamesFile just wrote: it holds no new values, and reading them would undo unsaved changes. */
export function ownWrite(text: string): boolean {
	const ours = own !== undefined && own.text === text && Date.now() < own.until
	own = undefined
	return ours
}

/** Writes names into the file in one step and keeps its time: a newer file would win over the autosave at the next start. */
export function writeNamesFile(path: string, names: ItemNames): void {
	const text = readFileSync(path, 'utf8')
	const next = writeNames(text, names)
	if (next === text) return
	const { atime, mtime } = statSync(path)
	const tmp = join(dirname(path), `.${basename(path, '.TPwork')}.tmp`)
	try {
		writeFileSync(tmp, next)
		utimesSync(tmp, atime, mtime)
		own = { text: next, until: Date.now() + OWN_MS }
		renameSync(tmp, path)
	} catch (e) {
		own = undefined
		try {
			unlinkSync(tmp)
		} catch {
			// there is none
		}
		throw e
	}
}
