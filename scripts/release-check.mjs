// Checks before publishing: the git tag (GITHUB_REF_NAME or the first
// argument) is `v` + package.json's version, and CHANGELOG.md has a section
// for that version. Exits non-zero with a reason otherwise.
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? ''
const fail = (message) => {
  console.error(`release check: ${message}`)
  process.exit(1)
}

if (tag !== `v${pkg.version}`) fail(`tag ${tag || '(none)'} does not match version ${pkg.version}`)
if (pkg.version === '0.0.0') fail('set a real version first (npm version <x.y.z>)')
const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8')
const heading = new RegExp(`^## \\[?${pkg.version.replaceAll('.', '\\.')}\\]?`, 'm')
if (!heading.test(changelog)) fail(`CHANGELOG.md has no "## ${pkg.version}" section`)
console.log(`release check: ${tag} ok`)
