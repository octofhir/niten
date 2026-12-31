// Test the exact stdin/stdout interface shipped to MCP hosts and shell users.
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const cli =
  process.env.NITEN_BINARY ||
  fileURLToPath(
    new URL('../engine/target/debug/niten' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url)
  )
export function run(command: string, args: object) {
  const proc = spawnSync(cli, [command], {
    input: JSON.stringify(args),
    encoding: 'utf8',
    timeout: 45000,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (proc.error) throw proc.error
  if (!proc.stdout) throw Error(proc.stderr || 'Niten returned no output.')
  const data = JSON.parse(proc.stdout)
  if (data.error) throw Object.assign(Error(data.error.message), { code: data.error.code })
  if (proc.status !== 0 && !(command === 'check-project' && proc.status === 2 && !data.ok))
    throw Error(proc.stderr || 'Unexpected Niten exit code ' + proc.status)
  return data
}
