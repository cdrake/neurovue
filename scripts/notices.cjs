// Third-party notices for what NeuroVue ships: the bundled sample and
// programs, production npm packages, and the Rust crates it links. Writes
// public/notices.txt, which the app shows under Acknowledgements.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const root = path.join(__dirname, '..')
const LICENSE_FILE = /^(licen[cs]e|copying|notice)/i

const BUNDLED = `\
MNI152 sample (resources/mni152.nii.gz): ICBM 2009 nonlinear template,
McConnell Brain Imaging Centre. Fonov et al., NeuroImage 54(1), 2011,
doi:10.1016/j.neuroimage.2010.07.033; Fonov et al., NeuroImage 47(S1), 2009,
doi:10.1016/S1053-8119(09)70884-5.

Copyright (C) 1993-2004 Louis Collins, McConnell Brain Imaging Centre,
Montreal Neurological Institute, McGill University. Permission to use, copy,
modify, and distribute this software and its documentation for any purpose
and without fee is hereby granted, provided that the above copyright notice
appear in all copies. The authors and McGill University make no
representations about the suitability of this software for any purpose. It is
provided "as is" without express or implied warranty. The authors are not
responsible for any data loss, equipment damage, property loss, or injury to
subjects or patients resulting from the use or misuse of this software
package.

niimath (desktop): BSD 2-Clause, Copyright (c) 2020, Chris Rorden's Lab.
https://github.com/rordenlab/niimath

QuickJS-ng (desktop agent server), built into rquickjs-sys:
The MIT License (MIT)

Copyright (c) 2017-2026 Fabrice Bellard
Copyright (c) 2017-2024 Charlie Gordon
Copyright (c) 2023-2026 Ben Noordhuis
Copyright (c) 2023-2026 Saúl Ibarra Corretgé

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.`

function licenseTexts(dir) {
  return fs
    .readdirSync(dir)
    .filter(
      (file) =>
        LICENSE_FILE.test(file) && fs.statSync(path.join(dir, file)).isFile(),
    )
    .sort()
    .map((file) => fs.readFileSync(path.join(dir, file), 'utf8').trim())
}

function npmPackages() {
  const seen = new Map()
  const resolve = (from, name) => {
    for (let dir = from; ; dir = path.dirname(dir)) {
      const candidate = path.join(dir, 'node_modules', name)
      if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
      if (dir === root) return null
    }
  }
  const visit = (dir) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json')))
    const names = Object.keys({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
    })
    for (const name of names) {
      const found = resolve(dir, name)
      if (!found) continue // an optional dependency for another platform
      const real = fs.realpathSync(found)
      if (seen.has(real)) continue
      const dep = JSON.parse(fs.readFileSync(path.join(real, 'package.json')))
      seen.set(real, {
        name: `${dep.name} ${dep.version}`,
        license: dep.license ?? 'see license text',
        texts: licenseTexts(real),
      })
      visit(real)
    }
  }
  visit(root)
  return [...seen.values()]
}

/** Crates reached through normal (not build or dev) dependencies, any target. */
function crates() {
  const meta = JSON.parse(
    execFileSync(
      'cargo',
      [
        'metadata',
        '--format-version=1',
        '--locked',
        `--manifest-path=${path.join(root, 'src-tauri', 'Cargo.toml')}`,
      ],
      { maxBuffer: 1 << 28 },
    ),
  )
  const packages = new Map(meta.packages.map((pkg) => [pkg.id, pkg]))
  const nodes = new Map(meta.resolve.nodes.map((node) => [node.id, node]))
  const reached = new Set()
  const walk = (id) => {
    if (reached.has(id)) return
    reached.add(id)
    for (const dep of nodes.get(id).deps)
      if (dep.dep_kinds.some((kind) => kind.kind === null)) walk(dep.pkg)
  }
  walk(meta.resolve.root)
  return [...reached]
    .map((id) => packages.get(id))
    .filter((pkg) => pkg.source !== null) // the workspace's own crates
    .map((pkg) => ({
      name: `${pkg.name} ${pkg.version}`,
      license: pkg.license ?? 'see license text',
      texts: licenseTexts(path.dirname(pkg.manifest_path)),
    }))
}

// One copy of each distinct license text, listing the packages it covers.
const byText = new Map()
const bare = []
for (const pkg of [...npmPackages(), ...crates()]) {
  if (!pkg.texts.length) bare.push(`${pkg.name} (${pkg.license})`)
  for (const text of pkg.texts) {
    if (!byText.has(text)) byText.set(text, [])
    byText.get(text).push(`${pkg.name} (${pkg.license})`)
  }
}
const rule = '-'.repeat(72)
const sections = [...byText].map(
  ([text, names]) => `${rule}\n${names.sort().join('\n')}\n\n${text}`,
)
const out = [
  'NeuroVue third-party notices',
  '',
  BUNDLED,
  '',
  rule,
  'Packages whose license file is not included (license as declared):',
  ...bare.sort(),
  ...sections,
  '',
].join('\n')
fs.mkdirSync(path.join(root, 'public'), { recursive: true })
fs.writeFileSync(path.join(root, 'public', 'notices.txt'), out)
console.log(
  `notices.txt: ${byText.size} license texts, ${bare.length} without a file`,
)
