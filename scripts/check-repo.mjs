#!/usr/bin/env node
/**
 * Repo hygiene checks that do not need extra dependencies.
 *
 * Runs without installing anything, so it works offline and in CI alike:
 *   node scripts/check-repo.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.vite',
  'artifacts',
  'test-results',
  'playwright-report',
  // `vite build --outDir dist-phone` leaves generated, minified bundles here.
  'dist-phone',
])
const CHECK_EXTENSIONS = ['.ts', '.tsx', '.mjs', '.css', '.md', '.html']
// Third-party model assets and the original requirement notes are shipped
// verbatim and must not be reformatted.
const SKIP_PATHS = [
  'apps/web/public/live2d/',
  '开发者给的文件/',
  'apps/web/android/app/src/main/assets/',
  // Session handoff notes for the next Claude session: local state, git-ignored.
  '.claude/handoff/',
]
const MAX_LINE_LENGTH = 160

/** @type {string[]} */
const problems = []
let checked = 0

function walk(directory) {
  for (const entry of readdirSync(directory)) {
    const full = join(directory, entry)
    const stats = statSync(full)
    if (stats.isDirectory()) {
      if (!SKIP_DIRS.has(entry))
        walk(full)
      continue
    }
    if (!CHECK_EXTENSIONS.some(extension => entry.endsWith(extension)))
      continue
    // Charts and lockfiles are generated; do not police them.
    if (entry === 'package-lock.json' || entry.endsWith('.min.js'))
      continue
    if (SKIP_PATHS.some(skip => `/${relative(root, full)}`.includes(skip)))
      continue
    checkFile(full)
  }
}

function checkFile(file) {
  const text = readFileSync(file, 'utf8')
  const relativePath = relative(root, file)
  checked += 1

  if (text.includes('\r\n'))
    problems.push(`${relativePath}: CRLF line endings`)
  if (!text.endsWith('\n'))
    problems.push(`${relativePath}: missing trailing newline`)
  if (/[ \t]+$/m.test(text))
    problems.push(`${relativePath}: trailing whitespace`)

  const lines = text.split('\n')
  lines.forEach((line, index) => {
    if (line.length > MAX_LINE_LENGTH)
      problems.push(`${relativePath}:${index + 1}: line longer than ${MAX_LINE_LENGTH} chars`)
    if (line.includes('\t'))
      problems.push(`${relativePath}:${index + 1}: tab indentation (use spaces)`)
  })
}

walk(root)

if (problems.length > 0) {
  console.error(`Repo check failed (${problems.length} problem(s)):\n`)
  for (const problem of problems)
    console.error(`  ${problem}`)
  process.exit(1)
}

console.log(`Repo check passed (${checked} file(s)).`)
