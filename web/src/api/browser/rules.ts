// Browser port of src/aleph/validation.py, generation.py, review.py and pipeline.py checks.
// Prompts and schemas are read from the same files the Python code uses, so the two
// implementations share one contract. Messages and error codes match the Python ones.

import Ajv from 'ajv'
import readSourceMd from '../../../../src/aleph/prompts/read_source.md?raw'
import parseQueryMd from '../../../../src/aleph/prompts/parse_query.md?raw'
import designMd from '../../../../src/aleph/prompts/design_candidates.md?raw'
import generateMd from '../../../../src/aleph/prompts/generate_candidate.md?raw'
import solveMd from '../../../../src/aleph/prompts/solve_candidate.md?raw'
import reviewMd from '../../../../src/aleph/prompts/review_candidate.md?raw'
import ideaSchema from '../../../../src/aleph/schemas/solution_idea.schema.json?raw'
import candidateSchema from '../../../../src/aleph/schemas/candidate_question.schema.json?raw'
import blindSchema from '../../../../src/aleph/schemas/blind_solution.schema.json?raw'
import reviewSchema from '../../../../src/aleph/schemas/review_output.schema.json?raw'
import designSchema from '../../../../src/aleph/schemas/candidate_design.schema.json?raw'
import readingSchema from '../../../../src/aleph/schemas/source_reading.schema.json?raw'

import { candidateFigureProblem } from '../../figure/check'
import type { FigureSpec } from '../../figure/types'
import { promptOf, type PromptName } from '../promptText'

export { promptOf }

export const PROMPTS: Record<PromptName, string> = {
  read_source: promptOf(readSourceMd, 'read_source'),
  parse_query: promptOf(parseQueryMd, 'parse_query'),
  design_candidates: promptOf(designMd, 'design_candidates'),
  generate_candidate: promptOf(generateMd, 'generate_candidate'),
  solve_candidate: promptOf(solveMd, 'solve_candidate'),
  review_candidate: promptOf(reviewMd, 'review_candidate'),
}

const ajv = new Ajv({ strict: false, allErrors: false })
const compile = (raw: string) => ajv.compile(JSON.parse(raw))
const IDEA = compile(ideaSchema)
const CANDIDATE = compile(candidateSchema)
const BLIND = compile(blindSchema)
const REVIEW = compile(reviewSchema)
const DESIGN = compile(designSchema)
const READING = compile(readingSchema)
// every error, so the first one can be picked the same way as src/aleph/pipeline.py
const DESIGN_SCHEMA = JSON.parse(designSchema)
const DESIGN_ALL = new Ajv({ strict: false, allErrors: true }).compile(DESIGN_SCHEMA)
const PLAN_KEYS = Object.keys(DESIGN_SCHEMA.properties.plans.items.properties)
const PLAN_REQUIRED: string[] = DESIGN_SCHEMA.properties.plans.items.required

export type Status = 'OK' | 'QUESTION_ERROR' | 'OUTPUT_ERROR'
export interface Checked<T> {
  status: Status
  error_code: string | null
  reason: string | null
  value: T | null
}

const ok = <T>(value: T): Checked<T> => ({ status: 'OK', error_code: null, reason: null, value })
const fail = <T>(code: string, reason: string, status: Status = 'OUTPUT_ERROR'): Checked<T> => ({ status, error_code: code, reason, value: null })
const JSON_REASON = '중복 키와 비표준 값이 없는 JSON 객체 하나가 필요합니다.'

/** JSON.parse that also rejects a repeated key in any object, like the Python object_pairs_hook. */
export function strictJson(raw: unknown): unknown {
  if (typeof raw !== 'string') throw new TypeError('raw_output must be a string')
  const value = JSON.parse(raw)
  // The text is valid JSON here, so a flat scan with a container stack is enough.
  const stack: { object: boolean; keys: Set<string>; expectKey: boolean }[] = []
  let i = 0
  while (i < raw.length) {
    const c = raw[i]
    const top = stack[stack.length - 1]
    if (c === '"') {
      let j = i + 1
      while (raw[j] !== '"') j += raw[j] === '\\' ? 2 : 1
      if (top?.object && top.expectKey) {
        const key = JSON.parse(raw.slice(i, j + 1)) as string
        if (top.keys.has(key)) throw new SyntaxError('Duplicate JSON key')
        top.keys.add(key)
        top.expectKey = false
      }
      i = j + 1
      continue
    }
    if (c === '{') stack.push({ object: true, keys: new Set(), expectKey: true })
    else if (c === '[') stack.push({ object: false, keys: new Set(), expectKey: false })
    else if (c === '}' || c === ']') stack.pop()
    else if (c === ',' && top?.object) top.expectKey = true
    i += 1
  }
  return value
}

function parsed(raw: unknown): { value?: unknown; error?: true } {
  try {
    return { value: strictJson(raw) }
  } catch (error) {
    if (error instanceof TypeError) throw error
    return { error: true }
  }
}

const blank = (value: unknown) => typeof value === 'string' && !value.trim()

export interface SolutionIdea {
  concept: string | null
  key_elements: [string, string] | null
  mechanism: string | null
  transferable?: boolean
}

export function validateSolutionIdea(raw: unknown, comparisonAvailable = false): Checked<SolutionIdea> {
  if (typeof raw !== 'string') throw new TypeError('raw_output must be a string')
  if (typeof comparisonAvailable !== 'boolean') throw new TypeError('comparison_available must be a boolean')
  const { value, error } = parsed(raw)
  if (error) return fail('JSON_INVALID', JSON_REASON)
  if (!IDEA(value)) return fail('SCHEMA_INVALID', '출력이 SolutionIdea 스키마의 키, 타입 또는 값 제약을 위반했습니다.')
  const idea = value as SolutionIdea
  if ([idea.concept, idea.mechanism, ...(idea.key_elements ?? [])].some(blank)) return fail('EMPTY_TEXT', '공백만 있는 문자열을 풀이 정보로 사용할 수 없습니다.')
  if ('transferable' in idea && !comparisonAvailable) return fail('COMPARISON_REQUIRED', '전이 여부를 판단하려면 원문과 후보의 풀이 비교 근거가 필요합니다.')
  if (idea.key_elements === null) return fail('MISSING_ELEMENTS', '근거 있는 핵심 풀이 요소 두 개가 필요합니다.', 'QUESTION_ERROR')
  if (idea.mechanism === null) return fail('MISSING_MECHANISM', '두 핵심 풀이 요소의 연결 메커니즘이 필요합니다.', 'QUESTION_ERROR')
  return ok(idea)
}

export type SourcePartName = 'problem' | 'explanation'
export const SOURCE_PARTS: readonly SourcePartName[] = ['problem', 'explanation']
/** [x0, y0, x1, y1] with the picture's top left at (0, 0) and its bottom right at (1000, 1000). */
export type FigureBox = [number, number, number, number]
export interface SourceReading {
  problem: string | null
  explanation: string | null
  /** The pictures read, numbered from 1 in upload order, in reading order. */
  order: number[]
  /** The pictures not read, with why; every picture is in order or here, once. */
  skipped: { image: number; reason: string }[]
  figures: { part: SourcePartName; image: number; box: FigureBox }[]
  /** Where the text has [판독 불가], or why nothing was read. */
  unreadable: string[]
}

/** The number of every [그림N] mark in a text, in order; the description after it is not needed. */
export const figureMarks = (text: string) => Array.from(text.matchAll(/\[그림\s*(\d+)/g), (match) => Number(match[1]))
/** A box narrower or shorter than this (in thousandths of the picture) cannot be a figure. */
const MIN_FIGURE_SIDE = 10

/**
 * The reading of the `images` pictures of one side (read_source). Malformed output is an
 * OUTPUT_ERROR and is retried; pictures with neither a problem nor an explanation in them, said
 * so with the reason, are a QUESTION_ERROR. An unreadable spot is not an error here: it reaches
 * the input form, where a person fixes it before sending.
 */
export function validateSourceReading(raw: unknown, images: number): Checked<SourceReading> {
  if (typeof raw !== 'string') throw new TypeError('raw_output must be a string')
  const { value, error } = parsed(raw)
  if (error) return fail('JSON_INVALID', JSON_REASON)
  if (!READING(value)) return fail('SCHEMA_INVALID', '출력이 SourceReading 스키마의 키, 타입 또는 값 제약을 위반했습니다.')
  const reading = value as SourceReading
  if ([...reading.unreadable, ...reading.skipped.map((page) => page.reason)].some(blank) || SOURCE_PARTS.some((name) => blank(reading[name]))) {
    return fail('EMPTY_TEXT', '공백만 있는 문자열을 원문이나 확인 항목으로 사용할 수 없습니다.')
  }
  if (reading.problem === null && reading.explanation === null) {
    const why = [...(images > 1 ? reading.skipped.map(({ image, reason }) => `이미지 ${image}: ${reason}`) : reading.skipped.map(({ reason }) => reason)), ...reading.unreadable]
    return why.length
      ? fail('NOTHING_READ', `이미지에서 문항이나 해설을 읽지 못했습니다: ${why.join(' / ')}`, 'QUESTION_ERROR')
      : fail('READING_MISSING', '문항과 해설이 모두 null인데 읽지 못한 이유가 없습니다.')
  }
  // every picture once: read (in order) or left out with its reason (in skipped)
  const placed = [...reading.order, ...reading.skipped.map((page) => page.image)]
  const once = placed.length === images && new Set(placed).size === images && placed.every((number) => number <= images)
  if (!reading.order.length || !once) {
    return fail('ORDER_INVALID', `이미지 1~${images}번은 각각 order(읽는 순서)나 skipped(옮기지 않은 이유) 중 한 곳에만 있어야 하고, 옮긴 내용이 있으면 order가 비어 있으면 안 됩니다.`)
  }
  for (const { image, box } of reading.figures) {
    if (!reading.order.includes(image)) return fail('FIGURE_IMAGE_INVALID', '그림의 image는 order에 있는 이미지 번호여야 합니다.')
    const [x0, y0, x1, y1] = box
    if (x1 - x0 < MIN_FIGURE_SIDE || y1 - y0 < MIN_FIGURE_SIDE) return fail('FIGURE_BOX_INVALID', '그림 box는 x0 < x1, y0 < y1이고 넓이가 있어야 합니다.')
  }
  // [그림N] marks: each of 1..k exactly once, on the side its figure is on
  const marked = new Map<number, SourcePartName[]>()
  for (const name of SOURCE_PARTS) for (const number of figureMarks(reading[name] ?? '')) marked.set(number, [...(marked.get(number) ?? []), name])
  const matches = marked.size === reading.figures.length
    && reading.figures.every((figure, index) => {
      const sides = marked.get(index + 1)
      return sides?.length === 1 && sides[0] === figure.part
    })
  if (!matches) return fail('FIGURE_MARK_MISMATCH', '본문의 [그림N] 표시는 figures의 순서·개수·쪽과 하나씩 맞아야 합니다.')
  return ok(reading)
}

export interface CandidateQuestion {
  statement: string
  solution: string
  statement_figure?: FigureSpec | null
  solution_figure?: FigureSpec | null
}

/** A figure must be drawable and match the statement and, when given, the plan's figure decision. */
export function validateCandidateQuestion(raw: unknown, plan?: Plan | null): Checked<CandidateQuestion> {
  const { value, error } = parsed(raw)
  if (error) return fail('JSON_INVALID', JSON_REASON)
  if (!CANDIDATE(value)) return fail('SCHEMA_INVALID', '출력이 후보 문항 스키마의 키, 타입 또는 값 제약을 위반했습니다.')
  const candidate = value as CandidateQuestion
  if (blank(candidate.statement) || blank(candidate.solution)) return fail('EMPTY_TEXT', '공백만 있는 문자열을 문항이나 풀이로 사용할 수 없습니다.')
  const figure = candidateFigureProblem(candidate as CandidateQuestion & Record<string, unknown>, plan)
  if (figure) return fail(figure.code, figure.reason)
  return ok(candidate)
}

export interface BlindSolution {
  status: 'solved' | 'ambiguous' | 'inconsistent' | 'unsolved'
  answer: string
  solution: string
  issues: string[]
}

export function validateBlindSolution(raw: unknown): Checked<BlindSolution> {
  const { value, error } = parsed(raw)
  if (error) return fail('JSON_INVALID', JSON_REASON)
  if (!BLIND(value)) return fail('SCHEMA_INVALID', '출력이 독립 풀이 스키마의 키, 타입 또는 값 제약을 위반했습니다.')
  const blind = value as BlindSolution
  if (!blind.solution.trim()) return fail('EMPTY_TEXT', '공백만 있는 문자열을 풀이로 사용할 수 없습니다.')
  return ok(blind)
}

export interface ReviewOutput {
  validity_issue: boolean
  curriculum_issue: boolean
  transferable: boolean
  verdict: 'USE' | 'REVISE' | 'HOLD' | 'REJECT'
  reason: string
}

export function validateReviewOutput(raw: unknown, blindClean: boolean, copySuspected = false): Checked<ReviewOutput> {
  if (typeof blindClean !== 'boolean' || typeof copySuspected !== 'boolean') throw new TypeError('blind_clean and copy_suspected must be booleans')
  const { value, error } = parsed(raw)
  if (error) return fail('JSON_INVALID', JSON_REASON)
  if (!REVIEW(value)) return fail('SCHEMA_INVALID', '출력이 검토 스키마의 키, 타입 또는 값 제약을 위반했습니다.')
  const review = value as ReviewOutput
  if (!review.reason.trim()) return fail('EMPTY_TEXT', '공백만 있는 문자열을 검토 이유로 사용할 수 없습니다.')
  const blocked = review.validity_issue || review.curriculum_issue || !review.transferable || !blindClean || copySuspected
  if (review.verdict === 'USE' && blocked) return fail('VERDICT_CONFLICT', '확인된 문제가 있는 후보를 USE로 판정할 수 없습니다.')
  return ok(review)
}

export interface Plan {
  id: string
  object: string
  condition_form: string
  target: string
  representation: string
  solution_route: string | string[]
  changed_axes: string[]
  added_judgment: string
  /** Where the candidate has a figure; absent means none. */
  figure?: 'none' | 'statement' | 'solution' | 'both'
}

type DesignError = { path: string[]; keyword: string }

const comparePaths = (a: string[], b: string[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  return a.length - b.length
}

/** Name the first rule a design broke; same order and words as _schema_problem in src/aleph/pipeline.py. */
function schemaProblem(design: unknown): string {
  DESIGN_ALL(design)
  const errors: DesignError[] = (DESIGN_ALL.errors ?? []).map((e) => ({ path: e.instancePath.split('/').slice(1), keyword: e.keyword }))
  errors.sort((a, b) => comparePaths(a.path, b.path) || (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0))
  const { path, keyword } = errors[0]
  if (path.length === 1 && path[0] === 'plans' && (keyword === 'minItems' || keyword === 'maxItems')) return '설계안 수가 1개에서 5개 사이가 아닙니다'
  if (path.length < 2) return '최상위는 plans 하나만 가진 객체여야 합니다'
  const index = Number(path[1])
  const plan = (design as { plans: unknown[] }).plans[index]
  const record = plan && typeof plan === 'object' && !Array.isArray(plan) ? (plan as Record<string, unknown>) : null
  const id = record?.id
  const name = typeof id === 'string' && id.trim() ? id : `${index + 1}번째 설계안`
  if (path.length === 2) {
    if (keyword === 'required' && record) return `${name}에 ${PLAN_REQUIRED.find((key) => !(key in record))} 항목이 없습니다`
    if (keyword === 'additionalProperties' && record) return `${name}에 정해지지 않은 항목이 있습니다: ${Object.keys(record).filter((key) => !PLAN_KEYS.includes(key)).sort()[0]}`
    return `${name}이 객체가 아닙니다`
  }
  const key = path[2]
  if (key === 'changed_axes') return keyword === 'minItems' ? `${name}의 changed_axes가 3개보다 적습니다` : `${name}의 changed_axes에 허용되지 않거나 겹치는 값이 있습니다`
  if (key === 'id') return `${name}의 id가 p1~p9 형식이 아닙니다`
  if (keyword === 'pattern') return `${name}의 ${key}에 한자가 들어 있습니다`
  if (keyword === 'anyOf') return `${name}의 ${key}가 문장 또는 문장 배열이 아니거나 한자가 들어 있습니다`
  if (keyword === 'minLength') return `${name}의 ${key}가 비어 있습니다`
  return `${name}의 ${key} 형식이 맞지 않습니다`
}

const SCOPE_REASON = '선택한 교육과정 범위 안에서는 이 문항의 연계문항을 설계할 수 없다는 답이 왔습니다. 문항의 과목에 맞는 범위를 골라 다시 시도해 주세요.'

/** A designer that cannot stay inside the scope answers with no plans or no changed axes. */
function declined(design: unknown) {
  const plans = design && typeof design === 'object' && !Array.isArray(design) ? (design as { plans?: unknown }).plans : null
  return Array.isArray(plans) && plans.every((plan) => {
    const axes = plan && typeof plan === 'object' && !Array.isArray(plan) ? (plan as { changed_axes?: unknown }).changed_axes : null
    return Array.isArray(axes) && axes.length === 0
  })
}

export function validateCandidateDesign(raw: unknown, count: number): Checked<{ plans: Plan[] }> {
  if (!Number.isInteger(count)) throw new TypeError('count must be an integer')
  const { value, error } = parsed(raw)
  if (error) return fail('JSON_INVALID', JSON_REASON)
  if (declined(value)) return fail('SCOPE_CONFLICT', SCOPE_REASON, 'QUESTION_ERROR')
  if (!DESIGN(value)) return fail('SCHEMA_INVALID', `설계안이 규칙을 어겼습니다: ${schemaProblem(value)}.`)
  const design = value as { plans: Plan[] }
  const texts = design.plans.flatMap((plan) => Object.values(plan).flatMap((v) => (Array.isArray(v) ? v : [v])))
  if (texts.some(blank)) return fail('EMPTY_TEXT', '공백만 있는 문자열을 설계로 사용할 수 없습니다.')
  if (design.plans.length !== count || new Set(design.plans.map((p) => p.id)).size !== design.plans.length) return fail('DESIGN_INVALID', '설계안의 수나 ID가 요청과 다릅니다.')
  return ok(design)
}
