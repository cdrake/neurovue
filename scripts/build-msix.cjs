// Microsoft Store package (.msix), which Tauri can't make: the release build
// without the terminal and Pipelines, laid out with a manifest and packed by the
// Windows SDK's makeappx. It stays unsigned: the Store signs it.
//
// Usage: node scripts/build-msix.cjs [--no-build]
//   --no-build packs the last build again, such as after changing these:
//   MSIX_IDENTITY_NAME   Partner Center's Package/Identity/Name
//   MSIX_PUBLISHER       Partner Center's Package/Identity/Publisher (CN=...)
//   MSIX_PUBLISHER_NAME  the account's publisher display name
// Without them the package only suits a test. Windows 11 installs it unsigned
// from PowerShell run as administrator:
//   Add-AppxPackage -AllowUnsigned <the .msix>
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const tauri = path.join(root, 'src-tauri')
const release = path.join(tauri, 'target', 'release')
const layout = path.join(release, 'msix')
const triple = 'x86_64-pc-windows-msvc'
const { version } = JSON.parse(
  fs.readFileSync(path.join(tauri, 'tauri.conf.json'), 'utf8'),
)

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`${command} failed`, result.error ?? '')
    process.exit(result.status || 1)
  }
}

// The Store refuses a version starting with 0 and keeps the fourth part for
// itself, so 0.2.21 is packaged as 1.2.21.0. A later 1.0.0 becomes 2.0.0.0,
// which still sorts after it.
function packageVersion(appVersion) {
  const [major, minor, patch] = appVersion.split('.').map(Number)
  if (![major, minor, patch].every(Number.isInteger)) {
    throw new Error(`can't make a package version from ${appVersion}`)
  }
  return `${major + 1}.${minor}.${patch}.0`
}

const xmlEscapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }
const values = {
  IDENTITY_NAME: process.env.MSIX_IDENTITY_NAME || 'NeuroVue.LocalTest',
  // The OID is Windows's marker for a package that may install unsigned.
  PUBLISHER:
    process.env.MSIX_PUBLISHER ||
    'CN=NeuroVue Local Test, OID.2.25.311729368913984317654407730594956997722=1',
  PUBLISHER_NAME: process.env.MSIX_PUBLISHER_NAME || 'NeuroVue Local Test',
  VERSION: packageVersion(version),
}

function makeappx() {
  if (process.env.MAKEAPPX_PATH) return process.env.MAKEAPPX_PATH
  const kits = path.join(
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'Windows Kits/10/bin',
  )
  const newest = (fs.existsSync(kits) ? fs.readdirSync(kits) : [])
    .filter((name) => fs.existsSync(path.join(kits, name, 'x64/makeappx.exe')))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .pop()
  if (!newest) throw new Error('makeappx not found: install the Windows 11 SDK')
  return path.join(kits, newest, 'x64/makeappx.exe')
}

const packer = makeappx() // before the build, which is long

if (!process.argv.includes('--no-build')) {
  // The features scripts/build-mas.sh leaves out, except agents: only Apple
  // rejects that sidecar.
  run('bun', [
    'x',
    'tauri',
    'build',
    '--no-bundle',
    '--',
    '--no-default-features',
    '--features',
    'agents',
  ])
}

fs.rmSync(layout, { recursive: true, force: true })
const files = {
  'neurovue.exe': path.join(release, 'neurovue.exe'),
  'niimath.exe': path.join(tauri, 'binaries', `niimath-${triple}.exe`),
  'neurovue-mcp.exe': path.join(
    tauri,
    'binaries',
    `neurovue-mcp-${triple}.exe`,
  ),
  'resources/mni152.nii.gz': path.join(tauri, 'resources/mni152.nii.gz'),
}
for (const name of ['StoreLogo', 'Square44x44Logo', 'Square150x150Logo']) {
  files[`Assets/${name}.png`] = path.join(tauri, 'icons', `${name}.png`)
}
for (const [name, source] of Object.entries(files)) {
  const target = path.join(layout, name)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.copyFileSync(source, target)
}
const manifest = fs
  .readFileSync(path.join(tauri, 'msix/AppxManifest.xml'), 'utf8')
  .replace(/\{\{([A-Z_]+)\}\}/g, (_, name) =>
    values[name].replace(/[&<>"]/g, (char) => xmlEscapes[char]),
  )
fs.writeFileSync(path.join(layout, 'AppxManifest.xml'), manifest)

const out = path.join(release, 'bundle', 'msix', `NeuroVue_${version}_x64.msix`)
fs.mkdirSync(path.dirname(out), { recursive: true })
run(packer, ['pack', '/o', '/d', layout, '/p', out])
console.log(out)
