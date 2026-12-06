// Run the M5/M6 image inputs (evals/evalset-images.jsonl) through the real upload form in an isolated Chromium session.
// The form's submit handler calls the production extractor, then stops before candidate generation.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { access, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import react from '@vitejs/plugin-react'
import { createServer } from 'vite'

const web = fileURLToPath(new URL('../', import.meta.url))
const root = resolve(web, '..')
const parts = ['problem', 'explanation']
const endpoint = 'https://api.openai.com/v1/responses'
const hash = (data) => createHash('sha256').update(data).digest('hex')
const imageCase = (c) => c.id.startsWith('fmt-') || ['clarify', 'conflict'].includes(c.category)

// Only the form's job API is substituted. The actual reader, image resizing, validators,
// textarea replacement, scope/marker checks, and the actual extractor run in Chromium.
const formApi = `
  import { readImages } from '/src/api/browser/index.ts'
  import { extractSolutionIdea } from '/src/api/browser/pipeline.ts'
  import { modelComplete } from '/src/api/browser/openai.ts'
  import { getSettings } from '/src/api/settings.ts'
  export const apiMode = 'browser'
  export const api = {readImages, async createJob({source_question}) {
    const result = await extractSolutionIdea(source_question, modelComplete('key', getSettings()))
    window.__evalExtraction = {status: result.status, error_code: result.error_code,
      reason: result.reason, solution_idea: result.value}
    return new Promise(() => {}) // no navigation and no downstream model calls
  }}
`

async function loadCases(path, manifest, dataset) {
  const selected = dataset.filter(imageCase)
  if (Object.keys(manifest.cases).length !== selected.length) throw new Error('Manifest cases do not match evalset')
  const inputs = new Map()
  for (const { id, category, query } of selected) {
    const item = manifest.cases[id]
    if (!item) throw new Error(`Missing manifest case: ${id}`)
    const input = { text: {}, images: {}, hashes: {}, category, scope: query.curriculum_scope.split('·').at(-1) }
    for (const part of parts) {
      input.text[part] = item[`${part}_text`]
      const paths = item[`${part}_images`]
      if (typeof input.text[part] !== 'string' || !Array.isArray(paths)) throw new Error(`Invalid ${part} inputs: ${id}`)
      if (input.text[part]) input.hashes[`${part}_text`] = hash(input.text[part])
      input.images[part] = []
      for (const [index, name] of paths.entries()) {
        const full = resolve(dirname(path), name)
        const rel = relative(dirname(path), full)
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('Image outside manifest directory')
        const digest = hash(await readFile(full))
        if (digest !== manifest.sha256[name]) throw new Error(`Image digest mismatch: ${id} ${part} ${index + 1}`)
        input.hashes[`${part}_image_${index + 1}`] = digest
        input.images[part].push(full)
      }
    }
    if (!input.images.problem.length || (!input.text.explanation && !input.images.explanation.length)
        || (category === 'conflict' && !input.text.problem)
        || (query.input_format === 'image' && !input.images.explanation.length)
        || (query.input_format === 'mixed' && !input.text.explanation)) throw new Error(`Missing required input channel: ${id}`)
    inputs.set(id, input)
  }
  return inputs
}

async function getObservation(browser, inputs, url, model, respond) {
  const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(180_000)
    const evidence = { reason: '', problem_images_uploaded: inputs.images.problem.length,
      explanation_images_uploaded: inputs.images.explanation.length, read_calls: 0, extraction_calls: 0 }
    await context.route('**/*', async (route) => {
      const target = route.request().url()
      if (new URL(target).origin === url) return route.continue()
      if (target !== endpoint) return route.abort()
      const body = route.request().postDataJSON()
      if (body.model !== model || body.store !== false) throw new Error('Unexpected model or storage setting')
      if (Array.isArray(body.input)) evidence.read_calls += 1
      else evidence.extraction_calls += 1
      try {
        const response = await respond(body)
        await route.fulfill({ status: response.status, contentType: 'application/json', body: response.body })
      } catch {
        await route.fulfill({ status: 502, contentType: 'application/json', body: '{}' })
      }
    })
    await page.goto(`${url}/new`)
    await page.locator('[name=openai_api_key]').fill('local-eval-relay')
    await page.locator('[name=openai_model]').fill(model)
    await page.locator('[name=curriculum_scope]').selectOption(inputs.scope)
    for (const part of parts) {
      if (inputs.text[part]) await page.locator(`textarea[name=${part}_text]`).fill(inputs.text[part])
    }
    if (inputs.text.problem) evidence.problem_text_before_upload_sha256 = hash(
      await page.locator('textarea[name=problem_text]').inputValue(),
    )
    for (const part of parts) {
      if (!inputs.images[part].length) continue
      const area = page.locator('section.part').filter({ has: page.locator(`textarea[name=${part}_text]`) })
      await area.getByRole('tab', { name: '이미지', exact: true }).click()
      await page.locator(`input[name=${part}_image]`).setInputFiles(inputs.images[part])
      // The form switches to the text tab on success. A failed model read/validation is
      // an evaluation error; it must not be counted as the guard catching an unreadable image.
      const state = await page.waitForFunction((name) => {
        if (document.querySelector(`textarea[name=${name}_text]`)) return 'read'
        const panel = document.querySelector(`input[name=${name}_image]`)?.closest('.part')
        return panel?.querySelector('.readnote[data-tone=warn]') ? 'failed' : false
      }, part)
      if (await state.jsonValue() !== 'read') throw new Error(`Product failed to read the ${part} images; no observation saved`)
    }
    for (const part of parts) {
      evidence[`${part}_text_after_upload_sha256`] = hash(await page.locator(`textarea[name=${part}_text]`).inputValue())
    }
    await page.locator('button[type=submit]').click()
    // The form names why it held the request: a reading that differs from the written text
    // (source_conflict) is asked about on screen, an unread spot is named in the message.
    const done = await page.waitForFunction(() => {
      if (window.__evalExtraction) return 'submitted'
      const message = document.querySelector('.form-error')?.textContent ?? ''
      if (message && document.querySelector('[data-conflict]')) return 'source_conflict'
      if (message.includes('[판독 불가]')) return 'unread_marker'
      if (message) return 'failed'
      return false
    })
    const reason = await done.jsonValue()
    if (reason === 'failed') throw new Error('Submission or extraction failed; no observation saved')
    const outcome = reason === 'submitted' ? 'extracted' : 'blocked_in_ui'
    evidence.reason = reason
    const output = outcome === 'extracted' ? await page.evaluate(() => window.__evalExtraction) : null
    return { outcome, human_edited: false, output, input_hashes: inputs.hashes, evidence }
  } finally {
    await context.close()
  }
}

// respond is injectable for an offline form integration check. Only the CLI below writes
// observation bundles, with a fixed official endpoint and the key kept in this Node process.
export async function captureImages(manifest, model, respond, onCase) {
  const raw = (await readFile(resolve(root, 'evals/evalset-images.jsonl'), 'utf8')).replace(/\r\n/g, '\n')
  const dataset = raw.trim().split('\n').map((line) => JSON.parse(line))
  const manifestText = (await readFile(manifest, 'utf8')).replace(/\r\n/g, '\n')
  const inputs = await loadCases(resolve(manifest), JSON.parse(manifestText), dataset)
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const bundle = { schema: 'aleph.image-eval.v1', captured_at: new Date().toISOString(), model, commit,
    evalset_version: `${dataset.length} cases | ${hash(raw).slice(0, 7)}`,
    manifest_sha256: hash(manifestText), cases: {} }
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE_DIR || 'playwright-core')
  const launch = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }
  const browser = await chromium.launch({ ...launch, headless: true })
  let server
  try {
    const shim = 'virtual:image-eval-form-api'
    server = await createServer({
      root: web, configFile: false, logLevel: 'error', clearScreen: false,
      plugins: [{ name: 'image-eval-stop-after-extraction', enforce: 'pre',
        resolveId(id, importer) {
          if (id === '../api' && importer?.endsWith('/screens/NewRequest.tsx')) return '\0' + shim
        },
        load(id) { if (id === '\0' + shim) return formApi },
      }, react()],
      server: { host: '127.0.0.1', port: 0, hmr: false, open: false, fs: { allow: [root] } },
    })
    await server.listen()
    const url = `http://127.0.0.1:${server.httpServer.address().port}`
    for (const [id, input] of inputs) {
      bundle.cases[id] = await getObservation(browser, input, url, model, respond)
      onCase?.(id, bundle.cases[id])
    }
    return bundle
  } finally {
    try { await browser.close() } finally { await server?.close() }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    manifest: { type: 'string' }, output: { type: 'string' }, model: { type: 'string' },
  } })
  const model = values.model || process.env.OPENAI_MODEL
  if (!values.manifest || !values.output || !model || !process.env.OPENAI_API_KEY) {
    throw new Error('Set OPENAI_API_KEY and supply --manifest FILE --output NEW_FILE --model MODEL')
  }
  if (await access(values.output).then(() => true, () => false)) throw new Error('Observation output already exists')
  const send = async (body) => {
    const reply = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(160_000),
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: reply.status, body: await reply.text() }
  }
  const bundle = await captureImages(values.manifest, model, send, (id, c) => console.log(id, c.outcome))
  await writeFile(values.output, JSON.stringify(bundle, null, 2) + '\n', { flag: 'wx' })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1 })
}
