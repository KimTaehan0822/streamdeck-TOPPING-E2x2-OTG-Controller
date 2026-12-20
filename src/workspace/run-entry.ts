import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'

// The TOPPING app's Windows autostart value. PowerShell, not reg.exe: it keeps the value's kind and any Hangul in the path.

export type RunEntry = { kind: 'String' | 'ExpandString'; value: string }
export type RunStore = { read(): Promise<RunEntry | undefined>; write(e: RunEntry): Promise<void>; remove(): Promise<void> }

const POWERSHELL = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'

const READ = `$k = Get-Item -LiteralPath $env:E2X2_KEY
if ($k.GetValueNames() -contains $env:E2X2_NAME) {
	@{ kind = $k.GetValueKind($env:E2X2_NAME).ToString(); value = $k.GetValue($env:E2X2_NAME, $null, 'DoNotExpandEnvironmentNames') } | ConvertTo-Json -Compress
}`
const WRITE = `New-ItemProperty -LiteralPath $env:E2X2_KEY -Name $env:E2X2_NAME -PropertyType $env:E2X2_KIND -Value $env:E2X2_VALUE | Out-Null`
const REMOVE = `Remove-ItemProperty -LiteralPath $env:E2X2_KEY -Name $env:E2X2_NAME`

/** Values travel as environment variables, never inside the command text. */
async function powershell(script: string, env: Record<string, string>): Promise<string> {
	const command = `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`
	const { stdout } = await promisify(execFile)(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', command], { env: { ...process.env, ...env }, windowsHide: true, encoding: 'utf8', timeout: 20_000 })
	return stdout.replace(/^\ufeff/, '').trim()
}

export function runStore(key = KEY, name = 'ToppingPro'): RunStore {
	const at = { E2X2_KEY: key, E2X2_NAME: name }
	return {
		async read() {
			const out = await powershell(READ, at)
			if (!out) return undefined
			const { kind, value } = JSON.parse(out)
			if ((kind !== 'String' && kind !== 'ExpandString') || typeof value !== 'string') throw new Error(`The TOPPING app's autostart value has an unknown kind: ${kind}`)
			return { kind, value }
		},
		write: async (e) => void (await powershell(WRITE, { ...at, E2X2_KIND: e.kind, E2X2_VALUE: e.value })),
		remove: async () => void (await powershell(REMOVE, at)),
	}
}
