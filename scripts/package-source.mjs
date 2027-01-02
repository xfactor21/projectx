import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(import.meta.dirname, '..')
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const versionSource = readFileSync(join(root, 'src/version.ts'), 'utf8')
const appVersion = versionSource.match(/export const APP_VERSION = '([^']+)'/)?.[1]
const semanticVersion = versionSource.match(/export const APP_SEMVER = '([^']+)'/)?.[1]
const dateTag = versionSource.match(/export const BUILD_DATE_TAG = '([^']+)'/)?.[1]
const changeKeyword = versionSource.match(/export const BUILD_BASENAME = `ProjectX-\$\{BUILD_DATE_TAG\}-v\$\{APP_VERSION\}-([^'`]+)`/)?.[1]

if (!appVersion || !semanticVersion || !dateTag || !changeKeyword) {
  throw new Error('Unable to read the current project.X version identity from src/version.ts.')
}
if (packageJson.version !== semanticVersion) {
  throw new Error(`Version mismatch: package.json is ${packageJson.version}, but src/version.ts is ${semanticVersion}.`)
}

const basename = `ProjectX-${dateTag}-v${appVersion}-${changeKeyword}`
const artifactsDir = join(root, 'artifacts')
const outputZip = join(artifactsDir, `${basename}-source.zip`)

const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' })
if (status.status !== 0) throw new Error(status.stderr || 'Unable to verify the Git worktree.')
if (status.stdout.trim()) throw new Error('Commit the source changes before creating the source archive.')

mkdirSync(artifactsDir, { recursive: true })
rmSync(outputZip, { force: true })
const archive = spawnSync('git', [
  'archive',
  '--format=zip',
  `--prefix=${basename}/`,
  `--output=${outputZip}`,
  'HEAD',
], { cwd: root, encoding: 'utf8' })
if (archive.status !== 0 || !existsSync(outputZip)) throw new Error(archive.stderr || archive.stdout || 'Unable to create source ZIP.')
console.log(`Source ZIP: ${outputZip}`)
