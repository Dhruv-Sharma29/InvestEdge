// Runs the C++ analytics engine. It is a fixed binary: nothing from a request reaches its path or arguments.
import { spawn } from 'node:child_process'
import path from 'node:path'

export const ENGINE = process.env.ENGINE_PATH || path.join(import.meta.dirname, '../../engine/build/investedge-engine')

export function runEngine(input: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const child = spawn(ENGINE, [], { timeout: 10_000 })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (err += d))
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(err.trim() || `engine exited with ${code}`))
      try { resolve(JSON.parse(out)) } catch (e) { reject(e) }
    })
    child.stdin.end(input)
  })
}
