import path from 'node:path'
import fs from 'node:fs'

const nodeExtensions = new Set(['.cjs', '.mjs', '.js', '.cts', '.mts', '.ts'])
const bunExtensions = new Set(['.cjs', '.mjs', '.js', '.jsx', '.cts', '.mts', '.ts', '.tsx'])

export function isNodeTestFile(filePath, { platform } = {}) {
  const parsed = path.parse(filePath)
  if (platform && !isPlatformFile(filePath, platform)) return false
  if (!nodeExtensions.has(parsed.ext)) return false

  const name = parsed.name
  const segments = filePath.split(path.sep)
  return name === 'test'
    || name.startsWith('test-')
    || name.endsWith('-test')
    || name.endsWith('_test')
    || name.endsWith('.test')
    || segments.slice(0, -1).includes('test')
}

export function isBunTestFile(filePath, { platform } = {}) {
  const parsed = path.parse(filePath)
  if (platform && !isPlatformFile(filePath, platform)) return false
  if (!bunExtensions.has(parsed.ext)) return false

  const name = parsed.name
  return name.endsWith('.test')
    || name.endsWith('_test')
    || name.endsWith('.spec')
    || name.endsWith('_spec')
}

// Reserved suffixes are deliberately checked after the runner recognizes a file.
export function isPlatformFile(filePath, platform = 'posix') {
  if (!['posix', 'win32'].includes(platform)) throw new Error(`Unknown platform: ${platform}`)
  const name = path.parse(filePath).name
  const match = name.match(/\.(win32|posix)\.(test|spec)$/)
  if (!match && /\.(win32|posix)(?:\.|$)/.test(name)) {
    throw new Error(`Unassigned reserved platform filename: ${filePath}`)
  }
  return platform === 'win32' ? match?.[1] === 'win32' : match?.[1] !== 'win32'
}

export function collectTestFiles(root, runner, platform = 'posix') {
  if (!['node', 'bun'].includes(runner)) throw new Error(`Unknown runner: ${runner}`)
  const files = []
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || (runner === 'bun' && entry.name.startsWith('.'))) continue
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(absolute)
      else if (entry.isFile()) {
        const relative = path.relative(root, absolute)
        const recognizes = runner === 'node' ? isNodeTestFile : isBunTestFile
        if (recognizes(relative) && isPlatformFile(relative, platform)) files.push(absolute)
      }
    }
  }
  walk(root)
  return files.sort()
}
