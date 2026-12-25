// The Microsoft Store edits to the AppxManifest.xml electron-builder 24 generates. Its template
// hardcodes version, capabilities and OS range, so they are rewritten after the first pack.
// Every edit must hit exactly the expected number of places: a template change fails the build.

export const MIN_VERSION = '10.0.18362.0' // 1903: first release with desktop6 write virtualization settings
export const MAX_VERSION_TESTED = '10.0.26100.0' // the Windows Sandbox build the package is tested on

export const DESCRIPTION = 'Run the AI coding agents installed on this PC, such as Claude Code and Codex, '
  + 'and coordinate them from the Jerico web app. Needs a Jerico account; agent command line tools are '
  + 'installed separately.'

const DESKTOP6 = 'http://schemas.microsoft.com/appx/manifest/desktop/windows10/6'

/**
 * Store version = (major + 1).minor.patch.0. The first part may not be 0 and the fourth is reserved
 * for the Store; adding 1 always (not only while major is 0) keeps 1.0.0 sorting above 0.x.
 * Only the manifest carries it: app.getVersion() stays equal to the daemon version.
 */
export function storeVersion(appVersion) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(appVersion)
  if (!match) throw new Error(`the Store needs a plain major.minor.patch version, got "${appVersion}"`)
  const parts = [Number(match[1]) + 1, Number(match[2]), Number(match[3])]
  if (parts.some((n) => n > 65535)) throw new Error(`version part above 65535 in "${appVersion}"`)
  return `${parts.join('.')}.0`
}

function replaceExactly(text, pattern, times, replacement) {
  const found = text.match(pattern)?.length ?? 0
  if (found !== times) throw new Error(`manifest edit expected ${times} match(es) of ${pattern}, found ${found}`)
  return text.replace(pattern, replacement)
}

const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function toStoreManifest(xml, appVersion) {
  const version = storeVersion(appVersion)
  const description = xmlEscape(DESCRIPTION)
  const eol = xml.includes('\r\n') ? '\r\n' : '\n'
  let out = xml

  out = replaceExactly(out, new RegExp(`(?<=\\sVersion=")${appVersion.replaceAll('.', '\\.')}\\.0(?=")`, 'g'), 1, () => version)
  out = replaceExactly(out, /xmlns:uap=/g, 1, () => `xmlns:desktop6="${DESKTOP6}"${eol}   xmlns:uap=`)
  out = replaceExactly(out, /<Description>[^<]*<\/Description>/g, 1, () => `<Description>${description}</Description>`)
  out = replaceExactly(out, /(?<=\sDescription=")[^"]*(?=")/g, 1, () => description)
  out = replaceExactly(out, /[ \t]*<\/Properties>/g, 1, () => [
    '    <desktop6:RegistryWriteVirtualization>disabled</desktop6:RegistryWriteVirtualization>',
    '    <desktop6:FileSystemWriteVirtualization>disabled</desktop6:FileSystemWriteVirtualization>',
    '  </Properties>',
  ].join(eol))
  out = replaceExactly(out, /MinVersion="[\d.]+"/g, 1, () => `MinVersion="${MIN_VERSION}"`)
  out = replaceExactly(out, /MaxVersionTested="[\d.]+"/g, 1, () => `MaxVersionTested="${MAX_VERSION_TESTED}"`)
  out = replaceExactly(out, /<rescap:Capability Name="runFullTrust"\s*\/>/g, 1,
    (m) => `${m}${eol}    <rescap:Capability Name="unvirtualizedResources"/>`)
  return out
}
