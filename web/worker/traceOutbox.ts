// The deployed worker's call lines, kept until they are committed to GitHub.
// trace() in index.ts hands each model call's line to the one TraceOutbox. A minute after the
// first waiting line, its alarm commits every waiting line to logs/worker/YYYY-MM-DD.jsonl (the
// Korean day of the call) on the records branch with the GitHub REST API, then forgets them.
// A failed commit keeps the lines and tries again five minutes later.
// The repository is public, so trace() leaves the pasted exam text and the model's reply out of
// these lines (only their sha256 and length); this file commits whatever text it is given.
// Needs the GITHUB_TOKEN secret and the TRACE_REPO var; without them the worker only prints.

import { DurableObject } from 'cloudflare:workers'

export interface OutboxEnv {
  /** Secret: a token that may write this repository's contents. */
  GITHUB_TOKEN?: string
  /** owner/name of the repository that holds the records branch. */
  TRACE_REPO?: string
  TRACE_BRANCH?: string
  /** Local tests only: a shorter wait before a commit, and a fake GitHub. */
  TRACE_FLUSH_SECONDS?: string
  GITHUB_API_URL?: string
}

export interface OutboxStub {
  add(day: string, text: string): Promise<void>
}

const DEFAULT_BRANCH = 'chore/w09-trace-records'
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const FLUSH_SECONDS = 60
/** A failed commit is tried again after this many waits. */
const RETRY_WAITS = 5
/** Lines read per alarm; a longer queue goes on in the next alarm, a second later. */
const READ_LINES = 200
/** New text in one commit, so the request to GitHub stays small. */
const BATCH_CHARS = 500_000
/** A day file grows to about this size, then the day goes on in a new part (YYYY-MM-DD_2.jsonl). */
const PART_CHARS = 900_000

interface Waiting {
  day: string
  text: string
}
/** The part each recent day is writing to. */
type Parts = Record<string, number>

export const outboxOn = (env: OutboxEnv) => Boolean(env.GITHUB_TOKEN) && REPO.test(env.TRACE_REPO ?? '')

const lineKey = (seq: number) => `line/${String(seq).padStart(12, '0')}`
const after = (seconds: number) => Date.now() + seconds * 1000
const flushSeconds = (env: OutboxEnv) => Number(env.TRACE_FLUSH_SECONDS) || FLUSH_SECONDS

export class TraceOutbox extends DurableObject<OutboxEnv> {
  private flushing = false

  async add(day: string, text: string): Promise<void> {
    if (!DAY.test(day) || typeof text !== 'string' || text.includes('\n')) return
    const seq = ((await this.ctx.storage.get<number>('seq')) ?? 0) + 1
    await this.ctx.storage.put({ seq, [lineKey(seq)]: { day, text } satisfies Waiting })
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(after(flushSeconds(this.env)))
  }

  async alarm(): Promise<void> {
    if (this.flushing) {
      await this.ctx.storage.setAlarm(after(flushSeconds(this.env)))
      return
    }
    this.flushing = true
    try {
      await this.flush()
    } finally {
      this.flushing = false
    }
  }

  private async flush() {
    if (!outboxOn(this.env)) return
    const waiting = await this.ctx.storage.list<Waiting>({ prefix: 'line/', limit: READ_LINES })
    const batch: [string, Waiting][] = []
    let chars = 0
    for (const entry of waiting) {
      if (batch.length && chars + entry[1].text.length > BATCH_CHARS) break
      batch.push(entry)
      chars += entry[1].text.length
    }
    if (!batch.length) return
    try {
      const parts = await commitLines(this.env, batch.map(([, line]) => line), (await this.ctx.storage.get<Parts>('parts')) ?? {})
      await this.ctx.storage.put('parts', parts)
    } catch (error) {
      console.log(JSON.stringify({ schema: 'aleph.trace.outbox', status: 'failed', error: errorCode(error), lines: batch.length }))
      await this.ctx.storage.setAlarm(after(RETRY_WAITS * flushSeconds(this.env)))
      return
    }
    await this.ctx.storage.delete(batch.map(([key]) => key))
    if (batch.length < waiting.size || waiting.size === READ_LINES) await this.ctx.storage.setAlarm(after(1))
  }
}

class GitHubError extends Error {
  constructor(readonly status: number) {
    super(`github_${status}`)
  }
}

/** Only a status code: an error is printed to the worker's log. */
function errorCode(error: unknown) {
  return error instanceof GitHubError ? error.message : 'github_unreachable'
}

function github(env: OutboxEnv) {
  const base = `${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${env.TRACE_REPO}/`
  const send = (method: string, path: string, body?: unknown, accept = 'application/vnd.github+json') =>
    fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'aleph-worker',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  /** The JSON reply; null for 404 when `missingOk`. */
  const call = async <T>(method: string, path: string, body?: unknown, missingOk = false): Promise<T | null> => {
    const response = await send(method, path, body)
    if (missingOk && response.status === 404) return null
    if (!response.ok) throw new GitHubError(response.status)
    return (await response.json()) as T
  }
  /** A file's text at a commit; '' when it is not there. */
  const read = async (path: string, commit: string) => {
    const response = await send('GET', `contents/${path}?ref=${commit}`, undefined, 'application/vnd.github.raw+json')
    if (response.status === 404) return ''
    if (!response.ok) throw new GitHubError(response.status)
    return response.text()
  }
  return { call, read }
}

export const dayPath = (day: string, part: number) => `logs/worker/${day}${part > 1 ? `_${part}` : ''}.jsonl`

/**
 * Append the lines to their day files in one commit on the records branch; returns the parts in use.
 * The branch only moves forward (force: false), so a commit made elsewhere meanwhile makes this one
 * fail and the lines wait for the next try.
 */
export async function commitLines(env: OutboxEnv, lines: Waiting[], parts: Parts): Promise<Parts> {
  const { call, read } = github(env)
  const branch = env.TRACE_BRANCH || DEFAULT_BRANCH
  const head = await call<{ object: { sha: string } }>('GET', `git/ref/heads/${branch}`, undefined, true)
  const parent = head?.object.sha ?? null
  const baseTree = parent ? (await call<{ tree: { sha: string } }>('GET', `git/commits/${parent}`))!.tree.sha : null

  const byDay = new Map<string, string[]>()
  for (const { day, text } of lines) byDay.set(day, [...(byDay.get(day) ?? []), text])
  const next: Parts = {}
  const files: { path: string; mode: '100644'; type: 'blob'; content: string }[] = []
  for (const [day, texts] of byDay) {
    const added = texts.map((text) => `${text}\n`).join('')
    let part = parts[day] ?? 1
    let existing = parent ? await read(dayPath(day, part), parent) : ''
    while (existing.length > 0 && existing.length + added.length > PART_CHARS) {
      part += 1
      existing = parent ? await read(dayPath(day, part), parent) : ''
    }
    next[day] = part
    files.push({ path: dayPath(day, part), mode: '100644', type: 'blob', content: existing + added })
  }

  const tree = (await call<{ sha: string }>('POST', 'git/trees', { ...(baseTree ? { base_tree: baseTree } : {}), tree: files }))!
  const message = `chore: 배포본 운영 기록 ${lines.length}줄 추가 (${files.map((file) => file.path).join(', ')})`
  const commit = (await call<{ sha: string }>('POST', 'git/commits', { message, tree: tree.sha, parents: parent ? [parent] : [] }))!
  if (parent) await call('PATCH', `git/refs/heads/${branch}`, { sha: commit.sha, force: false })
  else await call('POST', 'git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha })
  return next
}
