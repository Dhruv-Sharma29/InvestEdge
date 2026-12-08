// The API refuses an engine that speaks a different contract major, instead of misreading its output.
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const dir = mkdtempSync(path.join(tmpdir(), 'ie-engine-'))
process.env.ENGINE_PATH = path.join(dir, 'engine')
writeFileSync(process.env.ENGINE_PATH, '#!/bin/sh\ncat > /dev/null\necho \'{"contract":"2.0","engineVersion":"9.0.0"}\'\n')
chmodSync(process.env.ENGINE_PATH, 0o755)
const { runChecked } = await import('../src/analytics.ts')

test('an engine on another contract major is a 502, not a silent misread', async () => {
  await assert.rejects(runChecked('#contract\nversion\n1.0\n'), (e: Error & { status: number }) =>
    e.status === 502 && /speaks contract 2.0; this API needs 1\.\d/.test(e.message))
})
