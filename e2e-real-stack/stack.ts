import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

/**
 * The real stack for browser tests (FIT-45): the production frontend build served by `wrangler dev`
 * (the real Worker: static assets plus the /api proxy with its shared secret), the compiled API
 * (`node backend/dist/server.js`) and a throwaway single-node MongoDB replica set.
 *
 * Isolation: the database is created for this run in a temporary directory and deleted afterwards;
 * every value is local (random proxy secret, localhost origins). The API gets an explicit environment
 * (no `.env`), the build has no wake URL, and the tests refuse any request to a host other than localhost.
 */

export const API_PORT = 3101
export const APP_PORT = 8788
export const APP_URL = `http://localhost:${APP_PORT}`
export const API_URL = `http://localhost:${API_PORT}`

const ROOT = path.resolve(import.meta.dirname, '..')
const WORK = path.join(ROOT, 'node_modules', '.tmp', 'real-stack')
const DIST = path.join(WORK, 'dist')

function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const result = spawnSync(command, args, { cwd: options.cwd ?? ROOT, env: options.env ?? process.env, stdio: 'inherit', shell: process.platform === 'win32' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (exit ${result.status})`)
}

function start(name: string, command: string, args: string[], env: NodeJS.ProcessEnv, cwd = ROOT): ChildProcess {
  // Own process group (POSIX), so the teardown also stops grandchildren (npx → wrangler → workerd).
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32', detached: process.platform !== 'win32' })
  const log = (chunk: Buffer) => {
    if (process.env.REAL_STACK_VERBOSE) process.stdout.write(`[${name}] ${chunk.toString()}`)
  }
  child.stdout?.on('data', log)
  child.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`[${name}] ${chunk.toString()}`))
  return child
}

async function waitFor(url: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs
  let last = ''
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url)
      if (response.ok) return
      last = `HTTP ${response.status}`
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`${url} did not answer within ${timeoutMs} ms (${last})`)
}

interface ReplSet {
  getUri(database: string): string
  stop(options: { doCleanup: boolean; force: boolean }): Promise<unknown>
}

/** Builds both sides, starts the database, the API and the Worker; returns the teardown. */
export async function startRealStack(): Promise<() => Promise<void>> {
  mkdirSync(WORK, { recursive: true })
  const children: ChildProcess[] = []
  const backendRequire = createRequire(path.join(ROOT, 'backend', 'package.json'))
  // A backend dependency (loaded from backend/node_modules), typed minimally.
  const { MongoMemoryReplSet } = backendRequire('mongodb-memory-server-core') as {
    MongoMemoryReplSet: { create(options: object): Promise<ReplSet> }
  }
  let replSet: ReplSet | undefined

  const stop = async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.pid === undefined) continue
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'])
      else process.kill(-child.pid, 'SIGTERM')
    }
    await Promise.all(children.map((child) => (child.exitCode === null ? new Promise((resolve) => child.once('exit', resolve)) : null)))
    await replSet?.stop({ doCleanup: true, force: true })
  }

  try {
    // A server left over from another run would answer for this one (with other secrets and data).
    for (const url of [`${API_URL}/api/health`, APP_URL]) {
      const busy = await fetch(url).then(
        () => true,
        () => false,
      )
      if (busy) throw new Error(`${url} is already in use: stop the other server first.`)
    }
    if (!process.env.REAL_STACK_SKIP_BUILD) {
      run('npm', ['run', 'build'], { cwd: path.join(ROOT, 'backend') })
      // The production build without the API wake URL (production's, from .env.production, names the
      // Render host; empty disables waking, which the local API never needs).
      run('npx', ['vite', 'build', '--outDir', DIST, '--emptyOutDir', '--logLevel', 'warn'], {
        env: { ...process.env, VITE_API_BASE_URL: '/api', VITE_API_WAKE_URL: '' },
      })
    }

    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
    const secret = randomBytes(36).toString('base64url')
    const apiEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      NODE_ENV: 'development',
      PORT: String(API_PORT),
      MONGODB_URI: replSet.getUri('fitness_ai_real_stack'),
      CORS_ORIGIN: APP_URL,
      PROXY_SECRET: secret,
      TRUST_PROXY_HOPS: '0',
    }
    children.push(start('api', process.execPath, ['dist/server.js'], apiEnv, path.join(ROOT, 'backend')))
    await waitFor(`${API_URL}/api/health`, 30_000)

    // A copy of wrangler.jsonc pointed at the test build and the local API (production values untouched).
    const compatibility = /"compatibility_date":\s*"([^"]+)"/.exec(readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8'))?.[1]
    const config = path.join(WORK, 'wrangler.json')
    writeFileSync(
      config,
      JSON.stringify({
        name: 'fitness-ai-real-stack',
        main: path.join(ROOT, 'worker', 'index.ts'),
        compatibility_date: compatibility,
        assets: { directory: DIST, html_handling: 'none', not_found_handling: 'single-page-application', run_worker_first: ['/api/*'] },
        vars: { API_ORIGIN: API_URL, PROXY_SECRET: secret },
      }),
    )
    children.push(
      start('worker', 'npx', ['wrangler', 'dev', '--config', config, '--port', String(APP_PORT), '--ip', '127.0.0.1', '--local', '--show-interactive-dev-session=false'], {
        ...process.env,
        WRANGLER_SEND_METRICS: 'false',
        NO_PROXY: ['localhost', '127.0.0.1', process.env.NO_PROXY].filter(Boolean).join(','),
        CLOUDFLARE_API_TOKEN: '',
      }),
    )
    await waitFor(`${APP_URL}/api/health`, 60_000)
    // For the tests' read-only database checks (workers inherit the environment set here).
    process.env.REAL_STACK_MONGODB_URI = apiEnv.MONGODB_URI
    return stop
  } catch (error) {
    await stop()
    throw error
  }
}
