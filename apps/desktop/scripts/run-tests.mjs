import { spawnSync } from 'node:child_process'
import { collectTestFiles, isPlatformFile } from '../../../scripts/test-discovery.mjs'

const platform = process.platform === 'win32' ? 'win32' : 'posix'
const requested = process.argv.slice(2)
// Windows runs portable files as well as its platform-specific files.
const portable = (file) => isPlatformFile(file, 'posix') && !/\.posix\.test\./.test(file)
const files = requested.length
  ? requested.filter((file) => isPlatformFile(file, platform) || (platform === 'win32' && portable(file)))
  : platform === 'win32'
    ? [...collectTestFiles('scripts', 'node', 'posix').filter(portable), ...collectTestFiles('scripts', 'node', 'win32')]
    : collectTestFiles('scripts', 'node', 'posix')
if (!files.length) throw new Error('No desktop test files selected')
const result = spawnSync(process.execPath, ['--experimental-strip-types', '--test', ...files], { stdio: 'inherit' })
if (result.error) throw result.error
process.exit(result.status ?? 1)
