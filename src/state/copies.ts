// Small JSON files of the plugin's own, kept twice (two folders) like the settings backup, so one broken or unreadable file loses nothing.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The two places of `name`, outside the plugin folder (an update replaces that). */
export const copyFiles = (uuid: string, name: string): string[] =>
	[process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')].map((dir) => join(dir, uuid, name))

const code = (e: unknown) => (e as NodeJS.ErrnoException).code ?? String(e)

/** The readable copies, newest first. */
export function readCopies(files: string[], error: (message: string) => void = console.error): { text: string; savedAt: number }[] {
	return files
		.flatMap((file) => {
			try {
				return [{ text: readFileSync(file, 'utf8'), savedAt: statSync(file).mtimeMs }]
			} catch (e) {
				if (code(e) !== 'ENOENT') error(`not read (${code(e)}): ${file}`)
				return []
			}
		})
		.sort((a, b) => b.savedAt - a.savedAt)
}

/** Writes every copy through a temp file; an unchanged one is left alone unless `force`. True when at least one copy holds the text. */
export function writeCopies(files: string[], text: string, force = false, error: (message: string) => void = console.error): boolean {
	let kept = false
	for (const file of files)
		try {
			let old: string | undefined
			try {
				old = readFileSync(file, 'utf8')
			} catch {}
			if (force || old !== text) {
				mkdirSync(dirname(file), { recursive: true })
				writeFileSync(`${file}.tmp`, text)
				renameSync(`${file}.tmp`, file)
			}
			kept = true
		} catch (e) {
			error(`not written (${code(e)}): ${file}`)
		}
	return kept
}
