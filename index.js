/**
 * dsh-workspace-move — host half.
 *
 * A session belongs to a workspace through the immutable `cwd` in its JSONL
 * header. This plugin moves a cold session by writing a new log under the
 * target workspace's project key, moving the old directory to a backup, then
 * moving the workspace account from the old workspace to the target.
 *
 * Routes:
 *   GET  /dsh-workspace-move/api/state?session=<sessionId>
 *   POST /dsh-workspace-move/api/move  { sessionId, targetWorkspaceId | targetPath }
 */
import {
  closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync,
  rmSync, writeSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'

export const name = 'dsh-workspace-move'
export const inject = ['webServer', 'workspaceRegistry', 'sessionPersistence']

const ROUTE = '/dsh-workspace-move/api'
const MAX_BODY = 64 * 1024
const ZSTD_MAGIC = 0xfd2fb528
const CURRENT_FORMAT = 4

const home = () => process.env.DSH_HOME || join(homedir(), '.dsh')
const sessionRoot = () => join(home(), 'sessions')
const projectCache = (id) => join(home(), 'storages', 'session_projcache', 'sessions', `${id}.json`)

/* ── multi-frame zstd JSONL ────────────────────────────────────────── */

function scanFrames(buf) {
  const frames = []
  let o = 0
  while (o < buf.length) {
    const start = o
    if (buf.length - o < 4 || buf.readUInt32LE(o) !== ZSTD_MAGIC) break
    o += 4
    const d = buf.readUInt8(o); o += 1
    const csf = d >>> 6
    const single = (d & 0x20) !== 0
    const checksum = (d & 0x04) !== 0
    const dict = d & 0x03
    o += (single ? 0 : 1) + (dict === 3 ? 4 : dict) + (csf === 0 ? (single ? 1 : 0) : 1 << csf)
    for (;;) {
      if (buf.length - o < 3) return frames
      const bh = buf.readUIntLE(o, 3); o += 3
      const last = (bh & 1) !== 0
      const type = (bh >>> 1) & 3
      const size = bh >>> 3
      o += type === 1 ? 1 : size
      if (last) break
    }
    if (checksum) o += 4
    frames.push({ start, end: o })
  }
  return frames
}

function readLogText(file) {
  const buf = readFileSync(file)
  const frames = scanFrames(buf)
  if (frames.length === 0) throw new Error('会话日志格式无法识别')
  return frames.map((frame) => zstdDecompressSync(buf.subarray(frame.start, frame.end)).toString('utf8')).join('')
}

function parseHeader(text) {
  const line = text.slice(0, Math.max(0, text.indexOf('\n'))).replace(/\r$/u, '')
  if (line === '') throw new Error('会话日志缺少头部')
  const header = JSON.parse(line)
  if (header?.type !== 'session') throw new Error('会话日志第一行不是 session 头')
  return header
}

function rewriteHeader(text, cwd) {
  const newline = text.indexOf('\n')
  if (newline < 0) throw new Error('会话日志缺少头部')
  const header = JSON.parse(text.slice(0, newline).replace(/\r$/u, ''))
  if (header?.type !== 'session') throw new Error('会话日志第一行不是 session 头')
  header.cwd = cwd
  return `${JSON.stringify(header)}${text.slice(newline)}`
}

/** Same directory-key algorithm as dsh-session-persistence-jsonl. */
function projectKey(cwd) {
  if (cwd.length === 0) throw new Error('empty project path')
  let readable = ''
  let separatorRun = false
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-'
      separatorRun = true
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/u.test(ch)) {
      readable += ch
      separatorRun = false
    } else {
      readable += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
      separatorRun = false
    }
  }
  return `--${(readable.replace(/^-+/u, '') || 'root').slice(0, 251)}--`
}

function writeCompressed(file, text) {
  const newline = text.indexOf('\n')
  if (newline < 0) throw new Error('会话日志缺少头部')
  const headerFrame = zstdCompressSync(Buffer.from(text.slice(0, newline + 1), 'utf8'))
  const body = text.slice(newline + 1)
  const bodyFrame = body === '' ? Buffer.alloc(0) : zstdCompressSync(Buffer.from(body, 'utf8'))
  const fd = openSync(file, 'wx')
  try {
    writeSync(fd, headerFrame)
    if (bodyFrame.length > 0) writeSync(fd, bodyFrame)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function removeDirQuietly(path) {
  try { rmSync(path, { recursive: true, force: true }) } catch { /* best effort */ }
}

/* ── HTTP helpers ─────────────────────────────────────────────────── */

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  return await new Promise((resolveBody, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) { reject(new Error('body-too-large')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** Reject cross-site browser requests; non-browser local clients have no fetch metadata. */
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site']
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  try { return new URL(origin).host === req.headers.host } catch { return false }
}

function workspaceOf(ctx, sessionId) {
  return ctx.workspaceRegistry.list().find((workspace) => workspace.sessionIds.includes(sessionId))
}

async function sessionSnapshot(ctx, sessionId) {
  const snapshot = await ctx.sessionPersistence.stat(sessionId)
  if (snapshot === undefined) throw new Error('找不到这个会话的持久化日志')
  if (snapshot.location?.kind !== 'jsonl') throw new Error('这个会话不是 JSONL 持久化格式')
  if (snapshot.header.version !== CURRENT_FORMAT) throw new Error(`需要先升级会话格式（当前 v${snapshot.header.version}，插件支持 v${CURRENT_FORMAT}）`)
  return snapshot
}

async function ensureCold(ctx, sessionId) {
  let sessions
  try { sessions = ctx.get('sessions') } catch { sessions = undefined }

  let agents
  let agent
  try {
    agents = ctx.get('agents')
    agent = agents?.get(sessionId)
  } catch { agents = undefined; agent = undefined }

  if (sessions?.get(sessionId) === undefined && agent === undefined) return
  if (agent?.status === 'running') throw new Error('这个会话正在运行，等它空闲后再迁移')
  if (agent !== undefined) {
    await agent.whenIdle()
    await agent.scope.dispose()
    const entry = agents?.store?.get(sessionId)
    if (entry !== undefined && typeof agents?.detachEntered === 'function') agents.detachEntered(entry)
  }
  if (sessions?.get(sessionId) !== undefined) {
    const entry = sessions.store?.get(sessionId)
    if (typeof entry?.detach === 'function') entry.detach()
  }
  await new Promise((resolveWait) => setTimeout(resolveWait, 300))
  if (sessions?.get(sessionId) !== undefined) throw new Error('会话仍处于加载状态，先重启 DSH 再迁移')
}

function setRegistryPath(ctx, sessionId, header, path) {
  const registry = ctx.workspaceRegistry
  registry.headers?.set(sessionId, header)
  registry.sessionPaths?.set(sessionId, path)
  registry.missingSessionPaths?.delete(sessionId)
  registry.invalidSessionPaths?.delete(sessionId)
}

function workspaceForHeader(ctx, header) {
  const cwd = String(header.cwd ?? '').toLowerCase()
  return ctx.workspaceRegistry.list().find((workspace) => workspace.path.toLowerCase() === cwd)
}

async function resolveTarget(ctx, request) {
  if (typeof request.targetWorkspaceId === 'string' && request.targetWorkspaceId !== '') {
    const target = ctx.workspaceRegistry.get(request.targetWorkspaceId)
    if (target === undefined) throw new Error('目标工作区不存在')
    return target
  }
  if (typeof request.targetPath !== 'string' || request.targetPath.trim() === '') throw new Error('请选择目标工作区或填写文件夹路径')
  const path = request.targetPath.trim()
  if (!isAbsolute(path)) throw new Error('目标文件夹必须是绝对路径')
  mkdirSync(path, { recursive: true })
  return await ctx.workspaceRegistry.create(resolve(path))
}

function refreshWorkspaceHeaders(ctx) {
  const registry = ctx.workspaceRegistry
  if (typeof registry.replaceHeaderIndex === 'function' && typeof registry.listStoredHeaders === 'function') {
    return registry.listStoredHeaders().then((headers) => registry.replaceHeaderIndex(headers))
  }
  return Promise.resolve()
}

async function emitMoved(ctx, sessionId) {
  try { ctx.emit('api-session/removed', sessionId) } catch { /* older host */ }
  try {
    const controller = ctx.get('sessionController')
    const list = await controller?.listState?.list?.()
    const summary = list?.find((item) => item.sessionId === sessionId)
    if (summary !== undefined) ctx.emit('api-session/added', summary)
  } catch { /* the sidebar refresh after reload is authoritative */ }
}

async function moveSession(ctx, request) {
  const sessionId = typeof request.sessionId === 'string' ? request.sessionId.trim() : ''
  if (sessionId === '') throw new Error('缺少 sessionId')
  await ensureCold(ctx, sessionId)

  const snapshot = await sessionSnapshot(ctx, sessionId)
  const header = snapshot.header
  const source = workspaceOf(ctx, sessionId) ?? workspaceForHeader(ctx, header)
  if (source === undefined) throw new Error('这个会话不属于任何工作区')
  const target = await resolveTarget(ctx, request)
  if (target.id === source.id) throw new Error('源工作区和目标工作区相同')

  const oldPath = snapshot.location.path
  const oldDir = dirname(oldPath)
  const oldProjectDir = dirname(oldDir)
  const root = dirname(oldProjectDir)
  const newDir = join(root, projectKey(target.path), basename(oldDir))
  const newPath = join(newDir, basename(oldPath))
  if (existsSync(newDir)) throw new Error('目标会话目录已存在，请检查是否已经迁移过')

  const text = readLogText(oldPath)
  const actualHeader = parseHeader(text)
  if (actualHeader.id !== sessionId) throw new Error('会话日志头与 sessionId 不一致')
  const nextHeader = { ...actualHeader, cwd: target.path }
  const rewritten = rewriteHeader(text, target.path)

  mkdirSync(newDir, { recursive: true })
  const temp = join(newDir, `.${basename(oldPath)}.${process.pid}.tmp`)
  writeCompressed(temp, rewritten)

  // Verify the new artifact before touching the original.
  const check = parseHeader(readLogText(temp))
  if (check.cwd !== target.path || check.id !== sessionId) {
    removeDirQuietly(newDir)
    throw new Error('迁移副本校验失败')
  }

  const backup = join(home(), 'backups', 'workspace-move', `${sessionId}-${Date.now()}`)
  mkdirSync(dirname(backup), { recursive: true })
  let moved = false
  const sourceWasAttached = source.sessionIds.includes(sessionId)
  let sourceDetached = false
  let targetAttached = false
  try {
    renameSync(oldDir, backup)
    moved = true
    renameSync(temp, newPath)
    setRegistryPath(ctx, sessionId, nextHeader, target.path)
    if (sourceWasAttached) {
      await source.detachSession(sessionId)
      sourceDetached = true
    }
    await target.attachSession(sessionId)
    targetAttached = true
    try { rmSync(projectCache(sessionId), { force: true }) } catch { /* rebuildable */ }
    await emitMoved(ctx, sessionId)
    return {
      ok: true,
      sessionId,
      from: { workspaceId: source.id, title: source.title, path: source.path },
      to: { workspaceId: target.id, title: target.title, path: target.path },
      backup,
    }
  } catch (error) {
    if (targetAttached) {
      try { await target.detachSession(sessionId) } catch { /* registry reload will filter it */ }
    }
    if (existsSync(newDir)) removeDirQuietly(newDir)
    if (moved && existsSync(backup)) {
      try { renameSync(backup, oldDir) } catch { /* leave backup for manual recovery */ }
    }
    setRegistryPath(ctx, sessionId, actualHeader, source.path)
    if (sourceDetached) {
      try { await source.attachSession(sessionId) } catch { /* startup will rebuild */ }
    }
    try { await refreshWorkspaceHeaders(ctx) } catch { /* startup will rebuild */ }
    throw error
  }
}

/* ── plugin ───────────────────────────────────────────────────────── */

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler: async (req, res) => {
      try {
        if (!sameOrigin(req)) { send(res, 403, { ok: false, error: 'cross-site-request-blocked' }); return }
        const url = new URL(req.url ?? '/', 'http://dsh.internal')
        const method = (req.method ?? 'GET').toUpperCase()

        if (url.pathname === `${ROUTE}/state` && method === 'GET') {
          const sessionId = url.searchParams.get('session') ?? ''
          if (sessionId === '') { send(res, 400, { ok: false, error: 'session-required' }); return }
          const snapshot = await sessionSnapshot(ctx, sessionId)
          const source = workspaceOf(ctx, sessionId)
          const items = ctx.workspaceRegistry.list().map((workspace) => ({
            workspaceId: workspace.id,
            title: workspace.title,
            path: workspace.path,
            sessionCount: workspace.sessionIds.length,
          }))
          let live = false
          let agentStatus = 'none'
          try {
            live = ctx.get('sessions')?.get(sessionId) !== undefined
            agentStatus = ctx.get('agents')?.get(sessionId)?.status ?? 'none'
          } catch { /* diagnostics only */ }
          send(res, 200, {
            ok: true,
            sessionId,
            cwd: snapshot.header.cwd ?? '',
            currentWorkspaceId: source?.id,
            live,
            agentStatus,
            workspaces: items,
          })
          return
        }

        if (url.pathname === `${ROUTE}/move` && method === 'POST') {
          if (!/^application\/json\b/u.test(req.headers['content-type'] ?? '')) {
            send(res, 415, { ok: false, error: 'json-required' }); return
          }
          let payload
          try { payload = JSON.parse((await readBody(req)) || '{}') } catch { send(res, 400, { ok: false, error: 'bad-json' }); return }
          try {
            send(res, 200, await moveSession(ctx, payload))
          } catch (error) {
            send(res, 409, { ok: false, error: String(error?.message ?? error) })
          }
          return
        }

        send(res, 404, { ok: false, error: 'not-found' })
      } catch (error) {
        send(res, 500, { ok: false, error: String(error?.message ?? error) })
      }
    },
  }), 'dsh-workspace-move: /dsh-workspace-move/api/{state,move}')
}
