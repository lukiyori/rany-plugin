// json-store.mjs: the shared state files must never be lost to a torn read or a concurrent writer.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, mkdirSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readJson, writeJsonAtomic, updateJson } from './json-store.mjs'

const STORE = fileURLToPath(new URL('./json-store.mjs', import.meta.url))
const tmp = () => mkdtempSync(join(tmpdir(), 'rany-store-'))

describe('readJson', () => {
  it('a missing file is the fallback, and says so', () => {
    const d = tmp()
    try { assert.deepEqual(readJson(join(d, 'x.json'), { a: 1 }), { ok: true, value: { a: 1 }, missing: true }) } finally { rmSync(d, { recursive: true }) }
  })
  it('a good file is its value', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try { writeFileSync(f, '{"boards":{"1":"x"}}'); assert.deepEqual(readJson(f), { ok: true, value: { boards: { 1: 'x' } } }) } finally { rmSync(d, { recursive: true }) }
  })
  for (const [name, raw] of [['half a file', '{"boards":{"1":'], ['empty (truncated mid-write)', ''], ['garbage', '\u0000\u0000'], ['a BOM-less partial', '{"repos":{"e:/a":{']]) {
    it(`${name} is NOT ok (a caller about to write must refuse)`, () => {
      const d = tmp(); const f = join(d, 'x.json')
      try { writeFileSync(f, raw); const r = readJson(f, {}, { tries: 2, waitMs: 1 }); assert.equal(r.ok, false); assert.deepEqual(r.value, {}) } finally { rmSync(d, { recursive: true }) }
    })
  }
  it('JSON null reads as the fallback', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try { writeFileSync(f, 'null'); assert.deepEqual(readJson(f, { z: 1 }).value, { z: 1 }) } finally { rmSync(d, { recursive: true }) }
  })
  it('a directory where the file should be is not ok', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try { mkdirSync(f); assert.equal(readJson(f, {}, { tries: 1 }).ok, false) } finally { rmSync(d, { recursive: true }) }
  })
})

describe('writeJsonAtomic', () => {
  it('creates missing folders and leaves no temp file behind', () => {
    const d = tmp(); const f = join(d, 'a', 'b', 'x.json')
    try {
      writeJsonAtomic(f, { boards: { 1: 'x' } })
      assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { boards: { 1: 'x' } })
      assert.deepEqual(readdirSync(join(d, 'a', 'b')), ['x.json'])
    } finally { rmSync(d, { recursive: true }) }
  })
  it('replaces an existing file whole', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try { writeFileSync(f, '{"old":true,"padding":"' + 'x'.repeat(5000) + '"}'); writeJsonAtomic(f, { n: 1 }); assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { n: 1 }) } finally { rmSync(d, { recursive: true }) }
  })
})

describe('updateJson', () => {
  it('a stale lock (a writer that died holding it) is broken', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try {
      writeFileSync(f + '.lock', '999999')
      const old = new Date(Date.now() - 60_000); utimesSync(f + '.lock', old, old)
      const t0 = Date.now()
      assert.equal(updateJson(f, {}, (doc) => { doc.a = 1 }), true)
      assert.ok(Date.now() - t0 < 1000, 'did not wait out the full timeout')
      assert.deepEqual(readdirSync(d), ['x.json'])
    } finally { rmSync(d, { recursive: true }) }
  })
  it('a lock held past LOCK_STALE_MS is broken after waiting for it (a hook never hangs on a stuck writer)', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try {
      writeFileSync(f + '.lock', String(process.pid))
      const t0 = Date.now()
      assert.equal(updateJson(f, {}, (doc) => { doc.a = 1 }), true)
      const took = Date.now() - t0
      assert.ok(took >= 2500 && took < 5000, `waited ${took} ms`)
      assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { a: 1 })
    } finally { rmSync(d, { recursive: true }) }
  })
  it('reads, changes, writes', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try {
      writeFileSync(f, '{"boards":{"1":"a"}}')
      assert.equal(updateJson(f, { boards: {} }, (doc) => { doc.boards['2'] = 'b' }), true)
      assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { boards: { 1: 'a', 2: 'b' } })
    } finally { rmSync(d, { recursive: true }) }
  })
  it('a missing file starts from the fallback', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try { updateJson(f, { boards: {} }, (doc) => { doc.boards['1'] = 'a' }); assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { boards: { 1: 'a' } }) } finally { rmSync(d, { recursive: true }) }
  })
  it('a torn file is left exactly as it is (the write that wiped every seat)', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try {
      writeFileSync(f, '{"boards":{"1":"a","2":')
      assert.equal(updateJson(f, { boards: {} }, (doc) => { doc.boards['3'] = 'c' }), false)
      assert.equal(readFileSync(f, 'utf8'), '{"boards":{"1":"a","2":')
    } finally { rmSync(d, { recursive: true }) }
  })
  it('a returned value replaces the document', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try { updateJson(f, {}, () => ({ fresh: 1 })); assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')), { fresh: 1 }) } finally { rmSync(d, { recursive: true }) }
  })
  it('a throwing change writes nothing', () => {
    const d = tmp(); const f = join(d, 'x.json')
    try {
      writeFileSync(f, '{"a":1}')
      assert.throws(() => updateJson(f, {}, () => { throw new Error('no') }))
      assert.equal(readFileSync(f, 'utf8'), '{"a":1}')
    } finally { rmSync(d, { recursive: true }) }
  })

  it('many processes adding their own key at once: no key is lost, the file always parses', async () => {
    const d = tmp(); const f = join(d, 'bindings.json')
    try {
      writeFileSync(f, JSON.stringify({ boards: {} }))
      const N = 8
      const child = (i) => new Promise((resolve) => {
        const code = `import { updateJson } from ${JSON.stringify('file:///' + STORE.replace(/\\/g, '/'))}
          for (let k = 0; k < 15; k++) updateJson(${JSON.stringify(f)}, { boards: {} }, (doc) => { doc.boards['p${i}-' + k] = 'x' })`
        const p = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' })
        p.on('exit', resolve)
      })
      let torn = 0
      const reader = setInterval(() => { try { JSON.parse(readFileSync(f, 'utf8')) } catch { torn++ } }, 1)
      await Promise.all(Array.from({ length: N }, (_, i) => child(i)))
      clearInterval(reader)
      assert.equal(torn, 0, 'a reader never sees half a file')
      const keys = Object.keys(JSON.parse(readFileSync(f, 'utf8')).boards)
      assert.equal(keys.length, N * 15, 'every writer\'s every key is kept (the lock serialises read-modify-write)')
      assert.deepEqual(readdirSync(d).sort(), ['bindings.json'], 'no lock or temp file left behind')
    } finally { rmSync(d, { recursive: true, force: true }) }
  })
})
