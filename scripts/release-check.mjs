// Checks before publishing: the git tag (the first argument, or
// GITHUB_REF_NAME) is `v` + package.json's version, and CHANGELOG.md has a
// `## <version>` section. Prints the npm dist-tag to publish under: `next`
// for a prerelease (1.2.0-beta.1), `latest` otherwise. Exits non-zero with a
// reason when a check fails.
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const tag = process.argv[2] ?? process.env.GITHUB_REF_NAME ?? ''
const fail = (message) => {
  console.error(`release check: ${message}`)
  process.exit(1)
}

if (pkg.version === '0.0.0') fail('set a real version first (npm version <x.y.z>)')
if (tag !== `v${pkg.version}`) fail(`tag ${tag || '(none)'} does not match version ${pkg.version}`)
const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8')
const escaped = pkg.version.replace(/[.+]/g, '\\$&')
// The whole version, so 0.1.1 does not match 0.1.10 or 0.1.1-beta.1.
const heading = new RegExp(`^## ${escaped}(\\s|$)`, 'm')
if (!heading.test(changelog)) fail(`CHANGELOG.md has no "## ${pkg.version}" section`)
console.error(`release check: ${tag} ok`)
console.log(pkg.version.includes('-') ? 'next' : 'latest')
