import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { decodeBundle, encodeBundle, packSession, pickArchive, projectSlug, rewriteCwd, unpackSession } from './session-move.mjs'

const ID = '9df31679-7b9c-4655-9726-ddd6998f5e16'
const FROM = 'E:\\Works\\Repo\\Arge\\Rany'
const TO = '/root/rany'

function oldMachine() {
  const projects = mkdtempSync(join(tmpdir(), 'rany-move-a-'))
  const folder = join(projects, projectSlug(FROM))
  mkdirSync(join(folder, ID, 'subagents'), { recursive: true })
  mkdirSync(join(folder, 'memory'), { recursive: true })
  const lines = [
    { type: 'user', cwd: FROM, message: { content: 'read E:\\Works\\Repo\\Arge\\Rany\\CLAUDE.md' } },
    { type: 'assistant', cwd: 'E:/Works/Repo/Arge/Rany/web', message: { content: 'ok' } },
    { type: 'user', cwd: 'C:\\elsewhere', message: { content: 'x' } },
  ]
  writeFileSync(join(folder, `${ID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  writeFileSync(join(folder, ID, 'subagents', 'agent-1.jsonl'), JSON.stringify({ cwd: FROM }) + '\n')
  writeFileSync(join(folder, 'memory', 'MEMORY.md'), '- note\n')
  return { projects, folder }
}

test('the project folder is the path with every non-alphanumeric character turned into a dash', () => {
  assert.equal(projectSlug('E:\\Works\\Repo\\Arge\\Rany'), 'E--Works-Repo-Arge-Rany')
  assert.equal(projectSlug('/root/rany'), '-root-rany')
})

test('a conversation packed on one machine resumes from the right folder on another, pointed at the new checkout', () => {
  const a = oldMachine()
  const seats = [{ agentId: '94778582018031616', channelId: '94778527731154944', name: 'Damien', roomName: 'dev' }]
  const bundle = decodeBundle(encodeBundle(packSession({ projectsDir: a.projects, fromDir: FROM, sessionId: ID, seats })))
  assert.deepEqual(bundle.files.map((f) => f.path).sort(), [`${ID}.jsonl`, `${ID}/subagents/agent-1.jsonl`])
  assert.equal(bundle.seats[0].agentId, '94778582018031616')

  const b = mkdtempSync(join(tmpdir(), 'rany-move-b-'))
  const r = unpackSession(bundle, { projectsDir: b, toDir: TO })
  assert.equal(r.folder, join(b, '-root-rany'))
  const recs = readFileSync(r.transcript, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(recs[0].cwd, '/root/rany')
  assert.equal(recs[1].cwd, '/root/rany/web', 'a folder inside the repo keeps its place under the new checkout')
  assert.equal(recs[2].cwd, 'C:\\elsewhere', 'a directory outside the repo is left alone')
  assert.match(recs[0].message.content, /E:\\Works/, 'what the conversation said stays as written')
  assert.equal(r.changed, 3) // two in the transcript, one in the subagent's
  assert.ok(existsSync(join(r.folder, ID, 'subagents', 'agent-1.jsonl')))
  assert.ok(!existsSync(join(r.folder, 'memory')), 'memory travels only when asked')
})

test('memory travels with --memory, and never overwrites the new machine\'s own notes', () => {
  const a = oldMachine()
  const bundle = packSession({ projectsDir: a.projects, fromDir: FROM, sessionId: ID, memory: true })
  const b = mkdtempSync(join(tmpdir(), 'rany-move-c-'))
  mkdirSync(join(b, '-root-rany', 'memory'), { recursive: true })
  writeFileSync(join(b, '-root-rany', 'memory', 'MEMORY.md'), '- mine\n')
  unpackSession(bundle, { projectsDir: b, toDir: TO })
  assert.equal(readFileSync(join(b, '-root-rany', 'memory', 'MEMORY.md'), 'utf8'), '- mine\n')
})

test('an existing conversation with the same id is not overwritten without --overwrite', () => {
  const a = oldMachine()
  const bundle = packSession({ projectsDir: a.projects, fromDir: FROM, sessionId: ID })
  const b = mkdtempSync(join(tmpdir(), 'rany-move-d-'))
  unpackSession(bundle, { projectsDir: b, toDir: TO })
  assert.throws(() => unpackSession(bundle, { projectsDir: b, toDir: TO }), /already exists/)
  assert.doesNotThrow(() => unpackSession(bundle, { projectsDir: b, toDir: TO, overwrite: true }))
})

test('a crafted bundle cannot write outside the project folder', () => {
  const b = mkdtempSync(join(tmpdir(), 'rany-move-e-'))
  for (const path of ['../evil.jsonl', '/etc/passwd', 'C:/x', 'a//b']) {
    const bundle = { kind: 'rany-move', v: 1, sessionId: ID, fromDir: FROM, seats: [], files: [{ path, data: '' }] }
    assert.throws(() => unpackSession(bundle, { projectsDir: b, toDir: TO }), /unsafe path/, path)
  }
})

test('anything that is not a bundle, or a missing conversation, says so', () => {
  assert.throws(() => decodeBundle(Buffer.from('hello')), /not a \/rany-move bundle/)
  const a = oldMachine()
  assert.throws(() => packSession({ projectsDir: a.projects, fromDir: FROM, sessionId: '00000000-0000-0000-0000-000000000000' }), /no conversation/)
  assert.throws(() => packSession({ projectsDir: a.projects, fromDir: FROM, sessionId: '../x' }), /not a session id/)
})

test('a non-JSON line survives byte for byte', () => {
  const { text, changed } = rewriteCwd(`not json\n${JSON.stringify({ cwd: FROM })}\n`, FROM, TO)
  assert.equal(text.split('\n')[0], 'not json')
  assert.equal(changed, 1)
})

test('pull picks the named session, else the newest of a same-named repo, else the newest Claude one', () => {
  const list = [
    { id: '1', runtime: 'claude', sessionId: 'a', repo: 'E:\\Works\\Other', updatedAt: '2026-12-26T12:00:00Z' },
    { id: '2', runtime: 'claude', sessionId: 'b', repo: 'E:\\Works\\Repo\\Arge\\Rany', updatedAt: '2026-12-26T10:00:00Z' },
    { id: '3', runtime: 'codex', sessionId: 'c', repo: '/x/rany', updatedAt: '2026-12-26T13:00:00Z' },
    { id: '4', runtime: 'claude', sessionId: 'd', repo: 'E:\\Works\\Repo\\Arge\\Rany', updatedAt: '2026-12-26T11:00:00Z' },
  ]
  assert.equal(pickArchive(list, { dir: '/root/rany' }).sessionId, 'd', 'the newest of the same repo, never a Codex thread')
  assert.equal(pickArchive(list, { dir: '/root/elsewhere' }).sessionId, 'a', 'no same-named repo: the newest Claude one')
  assert.equal(pickArchive(list, { sessionId: 'b', dir: '/root/rany' }).sessionId, 'b')
  assert.equal(pickArchive(list, { sessionId: 'zz', dir: '/root/rany' }), null)
  assert.equal(pickArchive([], { dir: '/root/rany' }), null)
})
