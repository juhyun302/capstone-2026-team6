// Domain types, named after docs/ontology.yaml and docs/SPEC.md § 5 of the Aleph repository.
// The web client speaks only these shapes; the mock in ./mock.ts and a future
// FastAPI/Next route both implement `generate_linked_question` and `review_candidate`.

import type { FigureSpec } from '../figure/types'

export type Role = '수학 문항 제작자' | '학원 수학 강사'

/** One side of the source: an image, text with formulas, or both. */
export interface SourcePart {
  image?: File | null
  imageName?: string
  text?: string
}

export interface SourceQuestion {
  problem: SourcePart
  explanation: SourcePart
}

export type SourcePartName = keyof SourceQuestion

/**
 * The pictures of one side read into text for the input form (src/aleph/prompts/read_source.md).
 * Formulas are $...$ LaTeX and a figure stays in the text as [그림N: description].
 */
export interface SourceReadResult {
  problem: string | null
  explanation: string | null
  /** The pictures read, as 1-based positions in the list sent, in the reading order the model chose. */
  order: number[]
  /** The pictures left out (not part of this problem or explanation), with why. */
  skipped: { image: number; reason: string }[]
  /** Each figure cut out of the picture, to check its description against; the model never gets it. */
  figures: { part: SourcePartName; number: number; image: string }[]
  /** Spots that could not be read for sure; the text has [판독 불가] there. */
  unreadable: string[]
}

export type IntendedUse = '보충지' | '모의고사 회차' | '수업'
export type TargetLevel = '상위권' | '준킬러' | '킬러'

export interface GenerationRequest {
  source_question: SourceQuestion
  intended_use: IntendedUse
  target_level: TargetLevel
  curriculum_scope: string
  /** How many candidates to make. */
  count: number
}

export interface SolutionIdea {
  concept: string | null
  key_elements: [string, string] | null
  mechanism: string | null
  transferable?: boolean
}

export type Verdict = 'USE' | 'REVISE' | 'HOLD' | 'REJECT'
export type ReviewerType = 'SELF' | 'PEER' | 'AI'
export type ApprovalStatus = 'PROVISIONAL' | 'APPROVED'

export interface ReviewResult {
  validity_issue: boolean
  curriculum_issue: boolean
  verdict: Verdict
  reason: string
  reviewer_type: ReviewerType
  approval_status: ApprovalStatus
}

export interface CandidateQuestion {
  id: string
  statement: string
  solution: string
  /** A figure that is part of the question; the statement points to it. */
  statement_figure?: FigureSpec | null
  /** A figure that goes with the solution. */
  solution_figure?: FigureSpec | null
  /** Where each key element of the source is applied. The server writes this in `reason` (AC3). */
  element_trace?: [string, string]
  /** The two formulas in the statement that carry the key elements, as they appear in `statement` (for the ink marks). */
  element_marks?: [string, string]
  review_result: ReviewResult
  /** The AI's verdict, kept after a human decides. */
  ai_review_result?: ReviewResult
  /** What the design stage changed from the source and the judgment it added. */
  plan?: { changed_axes: string[]; added_judgment: string }
  /** String similarity to the source and to earlier candidates. */
  /** max_reference_similarity is there only when the local server searched reference questions (RAG). */
  surface_check?: { source_similarity: number; max_sibling_similarity: number; max_reference_similarity?: number; copy_suspected: boolean }
}

export interface SourceSummary {
  statement: string
  solution: string
  topic: string
  label: string
}

export interface GenerationResult {
  id: string
  created_at: string
  request: Omit<GenerationRequest, 'source_question' | 'count'> & { source: SourceSummary }
  solution_idea: SolutionIdea
  candidates: CandidateQuestion[]
  /** Local server with RAG on: the reference questions' sources and scores, never the book's id or their text. */
  references?: ReferenceRecord
  reference_copy_notices?: string[]
}

export interface ReferenceRecord {
  index: 'exam_questions' | 'exam_solutions'
  /** Why there are no references (search failed, no exam data for the scope, all below min_score). */
  skipped: string | null
  items: { source: string; score: number }[]
}

export interface QuestionError {
  status: 'QUESTION_ERROR' | 'OUTPUT_ERROR' | 'SERVER_ERROR'
  error_code: string
  reason: string
  /** What the user has to confirm before the parser will continue (AC9). */
  needs_confirmation?: string[]
}

/** Pipeline stages the job streams while it runs. */
export type JobStage = 'read' | 'extract' | 'validate' | 'generate' | 'review' | 'done' | 'error'

/** The five kinds of model call one request makes. */
export type CallKind = 'extract' | 'design' | 'generate' | 'solve' | 'review'

export interface JobEvent {
  stage: JobStage
  /** When the event happened (ms since epoch); the client stamps arrival time when absent. */
  at?: number
  /** The problem text the user sent, shown while the job runs. */
  source_statement?: string
  /** How many candidates this job makes; sent with the first event. */
  candidates?: number
  /** Set on a job that adds candidates to an existing result: that result's id. */
  back_to?: string
  /** Filled once the parser has an idea; partial while it streams. */
  solution_idea?: Partial<SolutionIdea>
  /** One model call starting or ending. Only the browser build sends these; progress falls back to stages without them. */
  call?: { kind: CallKind; phase: 'start' | 'end' }
  result_id?: string
  error?: QuestionError
}
