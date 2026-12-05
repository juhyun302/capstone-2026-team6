// Cloudflare Worker for the web build (npm run deploy). Static files in dist-web are served
// before this code runs; this code answers only /api/*:
//   POST /api/check   {trace_id} when the X-Aleph-Password header is right and a whole request
//                     still fits in today's limit; 401 for a wrong password, 429 when the day is
//                     used up. The browser calls it once per generation request, so trace_id
//                     (YYMMDD_HH:MM_NN in Korean time) numbers the day's requests from 01.
//   POST /api/openai  {prompt, input, images?}: runs one of Aleph's six prompts on OpenAI with the
//                     server's key and model. images (PNG or JPEG data URLs) are the pages of one
//                     side of the source the reader turns into text on the input screen (read_source,
//                     up to six, outside any generation request, so without a trace id), or the
//                     figure pictures the blind solver and the reviewer look at (up to two); other
//                     prompts take none (IMAGE_LIMITS in src/api/promptText.ts).
//                     The reply is {status, body} from OpenAI, sent after whitespace heartbeats so
//                     a two-minute call is not cut as idle.
// The key never reaches the browser, and the password only unlocks these six prompts.
// DAILY_CALL_LIMIT caps model calls per day (Korean time) for everyone together, counted
// in one Durable Object, so a password made public in the README has a bounded cost.
// Secrets (npx wrangler secret put NAME): OPENAI_API_KEY, ACCESS_PASSWORD, and GITHUB_TOKEN for
// the trace records (optional).
// Each /api/openai request prints one trace line (schema aleph.trace.v1, the same as the local
// server's, with the pasted text and the reply) with console.log, which scripts/tail_trace.py
// copies into the git-ignored logs/calls.jsonl.
// Each model call also hands the TraceOutbox (traceOutbox.ts) a line without those texts (schema
// aleph.call.v1: their sha256 and length, and the reply's codes and flags), which it commits to
// logs/worker/YYYY-MM-DD.jsonl on the public records branch within a few minutes, when the
// GITHUB_TOKEN secret is set. Refused requests are only printed: anyone can send them, so they
// could fill the storage; model calls are bounded by DAILY_CALL_LIMIT.

import { DurableObject } from 'cloudflare:workers'
import { IMAGE_LIMITS, imagesOk, modelInput, outputText, PROMPT_NAMES, promptOf, type PromptName, type ResponseBody } from '../src/api/promptText'
import { outboxOn, type OutboxEnv, type OutboxStub } from './traceOutbox'
export { TraceOutbox } from './traceOutbox'
import readSourceMd from '../../src/aleph/prompts/read_source.md'
import parseQueryMd from '../../src/aleph/prompts/parse_query.md'
import designMd from '../../src/aleph/prompts/design_candidates.md'
import generateMd from '../../src/aleph/prompts/generate_candidate.md'
import solveMd from '../../src/aleph/prompts/solve_candidate.md'
import reviewMd from '../../src/aleph/prompts/review_candidate.md'

interface UsageStub {
  take(day: string, limit: number): Promise<boolean>
  used(day: string): Promise<number>
  nextRequest(day: string): Promise<number>
}
interface Env extends OutboxEnv {
  USAGE: { idFromName(name: string): unknown; get(id: unknown): UsageStub }
  TRACE: { idFromName(name: string): unknown; get(id: unknown): OutboxStub }
  DAILY_CALL_LIMIT?: string
  OPENAI_API_KEY?: string
  ACCESS_PASSWORD?: string
  OPENAI_MODEL?: string
  OPENAI_REASONING_EFFORT?: string
  /** Local tests only: a fake OpenAI. */
  OPENAI_BASE_URL?: string
}
interface Context {
  waitUntil(promise: Promise<unknown>): void
}

const PROMPTS: Record<PromptName, string> = {
  read_source: promptOf(readSourceMd, 'read_source'),
  parse_query: promptOf(parseQueryMd, 'parse_query'),
  design_candidates: promptOf(designMd, 'design_candidates'),
  generate_candidate: promptOf(generateMd, 'generate_candidate'),
  solve_candidate: promptOf(solveMd, 'solve_candidate'),
  review_candidate: promptOf(reviewMd, 'review_candidate'),
}
const MAX_INPUT = 200_000
const HEARTBEAT_MS = 10_000
const WRONG_PASSWORD_DELAY_MS = 1_000
/** Model calls in the largest request: extract, design, and generate, solve, review for five candidates. */
const CALLS_PER_REQUEST = 17

/** One counter for the whole site; calls are counted per day in Korean time. */
export class Usage extends DurableObject {
  async take(day: string, limit: number): Promise<boolean> {
    const used = (await this.ctx.storage.get<number>(day)) ?? 0
    if (used >= limit) return false
    if (used === 0) await this.forgetBefore(day)
    await this.ctx.storage.put(day, used + 1)
    return true
  }

  async used(day: string): Promise<number> {
    return (await this.ctx.storage.get<number>(day)) ?? 0
  }

  /** The day's generation requests, numbered from 1. */
  async nextRequest(day: string): Promise<number> {
    const key = `${day}/requests`
    const number = ((await this.ctx.storage.get<number>(key)) ?? 0) + 1
    if (number === 1) await this.forgetBefore(day)
    await this.ctx.storage.put(key, number)
    return number
  }

  /** Only today's counters are kept; their keys start with the day. */
  private async forgetBefore(day: string) {
    for (const key of (await this.ctx.storage.list()).keys()) if (!key.startsWith(day)) await this.ctx.storage.delete(key)
  }
}

const koreanTime = (at = Date.now()) => new Date(at + 9 * 3_600_000).toISOString()
const today = () => koreanTime().slice(0, 10)
/** YYMMDD_HH:MM_NN in Korean time: the day, the minute the request started and its number that day. */
const newTraceId = (number: number) => {
  const at = koreanTime()
  return `${at.slice(2, 4)}${at.slice(5, 7)}${at.slice(8, 10)}_${at.slice(11, 16)}_${String(number).padStart(2, '0')}`
}
const usage = (env: Env) => env.USAGE.get(env.USAGE.idFromName('site'))
const dailyLimit = (env: Env) => Number(env.DAILY_CALL_LIMIT) || 450
const LIMIT_REACHED = { error: 'daily_limit' }

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function sha256(text: string) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
}

/** Compare digests in constant time, so the answer time says nothing about the password. */
async function passwordOk(request: Request, env: Env) {
  const given = request.headers.get('x-aleph-password') ?? ''
  if (!env.ACCESS_PASSWORD || !given) return false
  const [a, b] = await Promise.all([sha256(given), sha256(env.ACCESS_PASSWORD)])
  return (crypto.subtle as unknown as { timingSafeEqual(a: ArrayBufferView, b: ArrayBufferView): boolean }).timingSafeEqual(a, b)
}

const TRACE_SCHEMA = 'aleph.trace.v1'
/** The trace id /api/check gave the browser (X-Aleph-Trace); anything else is dropped rather than logged. */
const TRACE_ID = /^\d{6}_\d{2}:\d{2}_\d{2,4}$/

interface Traced {
  prompt?: PromptName | null
  model?: string | null
  status: string
  error?: string | null
  input?: string | null
  images?: number
  output?: string | null
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number } | null
}

/** The line the records branch gets: the repository is public, so it has no pasted or model text. */
const CALL_SCHEMA = 'aleph.call.v1'
const PROMPT_VERSION = /\|\s*`prompt_version`\s*\|\s*(\d+)\s*\|/
/** 'name vN' from each prompt file's prompt_version row, as in the local server's request lines. */
const PROMPT_VERSIONS = Object.fromEntries(
  Object.entries({ read_source: readSourceMd, parse_query: parseQueryMd, design_candidates: designMd, generate_candidate: generateMd, solve_candidate: solveMd, review_candidate: reviewMd })
    .map(([name, md]) => { const found = PROMPT_VERSION.exec(md); return [name, found ? `${name} v${found[1]}` : name] }),
) as Record<PromptName, string>
/**
 * The reply fields a public line keeps: codes and flags only. The local server's request lines
 * also keep concept, key_elements and answer, but those are sentences the model wrote from the
 * pasted solution, so they stay out of here.
 */
const RESULT_KEYS = ['status', 'error_code', 'verdict', 'approval_status', 'validity_issue', 'curriculum_issue', 'transferable']
const CODE = /^[A-Za-z0-9_.-]{1,40}$/

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** Length in characters (code points), as Python's len counts it. */
const chars = (text: string) => Array.from(text).length

/** The result fields of a model reply, found up to three levels down; the first one found wins. */
function picked(value: unknown, depth = 0, found: Record<string, unknown> = {}) {
  if (!isRecord(value) || depth >= 3) return found
  for (const [key, item] of Object.entries(value)) {
    if (RESULT_KEYS.includes(key) && !isRecord(item)) {
      const code = item === null || typeof item === 'boolean' || (typeof item === 'string' && CODE.test(item))
      if (code && !(key in found)) found[key] = item
    } else if (isRecord(item)) {
      picked(item, depth + 1, found)
    }
  }
  return found
}

function stepResult(output: string | null | undefined) {
  if (!output) return { chars: 0 }
  try {
    return { chars: chars(output), ...picked(JSON.parse(output)) }
  } catch {
    return { chars: chars(output), json: false }
  }
}

async function textSummary(text: string | null | undefined) {
  if (!text) return { sha256: null, chars: 0 }
  const hex = Array.from(await sha256(text), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return { sha256: hex, chars: chars(text) }
}

/**
 * Print one trace line (with the texts, for `wrangler tail`) and, for a model call, hand the
 * outbox a line without them for GitHub. Neither holds the key or the password. The promise ends
 * when the outbox has the line.
 */
async function trace(request: Request, env: Env, started: number, fields: Traced): Promise<void> {
  const id = request.headers.get('x-aleph-trace') ?? ''
  const traceId = TRACE_ID.test(id) ? id : null
  const ts = new Date(started).toISOString()
  const ms = Date.now() - started
  console.log(JSON.stringify({
    schema: TRACE_SCHEMA, ts, source: 'worker', trace_id: traceId,
    prompt: fields.prompt ?? null, model: fields.model ?? null, status: fields.status, error: fields.error ?? null,
    ms, input: fields.input ?? null, images: fields.images ?? 0, output: fields.output ?? null, usage: fields.usage ?? null,
  }))
  if (fields.status === 'rejected' || !outboxOn(env)) return
  try {
    const text = JSON.stringify({
      schema: CALL_SCHEMA, ts, source: 'worker', trace_id: traceId,
      prompt: fields.prompt ? PROMPT_VERSIONS[fields.prompt] : null, model: fields.model ?? null,
      status: fields.status, error: fields.error ?? null, latency_ms: ms,
      input: await textSummary(fields.input), images: fields.images ?? 0,
      result: fields.status === 'error' ? null : stepResult(fields.output), usage: fields.usage ?? null,
    })
    await env.TRACE.get(env.TRACE.idFromName('site')).add(koreanTime(started).slice(0, 10), text)
  } catch {
    console.log(JSON.stringify({ schema: 'aleph.trace.outbox', status: 'lost', error: 'outbox_unreachable', trace_id: traceId }))
  }
}

/** What the trace keeps of OpenAI's reply. Only the error code: OpenAI's error message can quote part of the key. */
function replyFields(reply: { status: number; body: unknown }): Traced {
  const body = (reply.body ?? {}) as ResponseBody
  if (reply.status < 200 || reply.status >= 300) return { status: 'error', error: body.error?.code || `http_${reply.status}` }
  const counts = body.usage
  return {
    model: body.model ?? null, status: body.status ?? 'unknown', error: body.error?.code ?? body.incomplete_details?.reason ?? null,
    output: outputText(body),
    usage: counts ? { input_tokens: counts.input_tokens, output_tokens: counts.output_tokens, total_tokens: counts.total_tokens } : null,
  }
}

/** Send heartbeats until OpenAI answers, then OpenAI's status and body; `done` sees the same reply. */
function relay(upstream: Promise<Response>, ctx: Context, done: (reply: { status: number; body: unknown }) => Promise<void>) {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  const encoder = new TextEncoder()
  const work = (async () => {
    const beat = setInterval(() => void writer.write(encoder.encode(' ')).catch(() => {}), HEARTBEAT_MS)
    let reply: { status: number; body: unknown }
    try {
      const response = await upstream
      const text = await response.text()
      let body: unknown = null
      try {
        body = JSON.parse(text)
      } catch {
        /* a non-JSON error page; the status still tells the client what happened */
      }
      reply = { status: response.status, body }
    } catch {
      reply = { status: 502, body: { error: { code: 'upstream_unreachable', message: 'OpenAI did not answer' } } }
    } finally {
      clearInterval(beat)
    }
    await writer.write(encoder.encode(JSON.stringify(reply))).catch(() => {})
    await writer.close().catch(() => {})
    await done(reply)
  })()
  ctx.waitUntil(work)
  // Compression buffers small writes, which would hold the heartbeats back until the end.
  return new Response(readable, {
    headers: { 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'identity', 'cache-control': 'no-store, no-transform' },
  })
}

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const started = Date.now()
    const { pathname } = new URL(request.url)
    if (pathname !== '/api/check' && pathname !== '/api/openai') return json(404, { error: 'not found' })
    if (request.method !== 'POST') return json(405, { error: 'POST only' })
    if (!env.OPENAI_API_KEY || !env.ACCESS_PASSWORD) return json(503, { error: 'server secrets are not set' })
    // a refused model call is traced too, without its input: a run of them is what an attack looks like
    const refuse = (status: number, body: unknown, error: string, prompt: PromptName | null = null) => {
      if (pathname === '/api/openai') void trace(request, env, started, { prompt, status: 'rejected', error })
      return json(status, body)
    }
    if (!(await passwordOk(request, env))) {
      await sleep(WRONG_PASSWORD_DELAY_MS)
      return refuse(401, { error: 'wrong password' }, 'wrong_password')
    }
    if (pathname === '/api/check') {
      const left = dailyLimit(env) - (await usage(env).used(today()))
      if (left < CALLS_PER_REQUEST) return json(429, LIMIT_REACHED)
      return json(200, { trace_id: newTraceId(await usage(env).nextRequest(today())) })
    }

    let payload: { prompt?: unknown; input?: unknown; images?: unknown }
    try {
      payload = await request.json()
    } catch {
      return refuse(400, { error: 'body must be JSON' }, 'bad_json')
    }
    const prompt = payload.prompt as PromptName
    if (!PROMPT_NAMES.includes(prompt)) return refuse(400, { error: 'unknown prompt' }, 'unknown_prompt')
    if (typeof payload.input !== 'string' || !payload.input || payload.input.length > MAX_INPUT) return refuse(400, { error: 'input must be a non-empty string' }, 'bad_input', prompt)
    const input = payload.input
    const images = payload.images
    if (images !== undefined && !imagesOk(prompt, images)) {
      const limits = Object.entries(IMAGE_LIMITS).map(([name, max]) => `${name} ${max}`).join(', ')
      return refuse(400, { error: `images must be PNG or JPEG data URLs, at most: ${limits}; other prompts take none` }, 'bad_images', prompt)
    }
    const pictures = images as string[] | undefined

    if (!(await usage(env).take(today(), dailyLimit(env)))) return refuse(429, LIMIT_REACHED, 'daily_limit', prompt)

    const effort = env.OPENAI_REASONING_EFFORT
    const model = env.OPENAI_MODEL || 'gpt-6.1-sol'
    const upstream = fetch(`${env.OPENAI_BASE_URL ?? 'https://api.openai.com'}/v1/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, instructions: PROMPTS[prompt], input: modelInput(input, pictures),
        max_output_tokens: 24000, store: false, ...(effort ? { reasoning: { effort } } : {}),
      }),
    })
    return relay(upstream, ctx, (reply) => {
      const fields = replyFields(reply)
      return trace(request, env, started, { prompt, input, images: pictures?.length ?? 0, ...fields, model: fields.model ?? model })
    })
  },
}
