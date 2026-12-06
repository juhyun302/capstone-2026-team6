import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowRight, Check, Circle, CircleAlert, ImageUp, Info, LoaderCircle, RotateCcw, Sigma, TriangleAlert, X } from 'lucide-react'
import { MathText } from '../components/Math'
import { api, apiMode } from '../api'
import { rememberDraft, type Draft } from '../api/draft'
import { DEFAULT_MODEL, accessMode, getSettings, setSettings, type AccessSettings } from '../api/settings'
import { SAMPLE_SOURCE } from '../api/fixtures'
import { CANDIDATE_COUNTS, CURRICULUM_OPTIONS, DEFAULT_CANDIDATE_COUNT, DEFAULT_INTENDED_USE, DEFAULT_TARGET_LEVEL } from '../api/config'
import { MAX_SOURCE_PAGES } from '../api/promptText'
import type { GenerationRequest, SourcePartName, SourceReadResult } from '../api/types'

type Mode = 'text' | 'image'
type Figure = SourceReadResult['figures'][number]
/** One uploaded picture of a side. */
interface Page {
  file: File
  preview: string | null
  /** Why the reader left it out (another problem, or nothing to read). */
  skipped?: string
}
interface PartState {
  mode: Mode
  text: string
  /** Pictures of this side, in reading order once they were read. */
  pages: Page[]
  /** Reading the pictures into text: `done` once this side's text came from pictures. */
  reading: 'idle' | 'busy' | 'done' | 'failed'
  /** The pictures changed after the last reading. */
  stale: boolean
  /** Why reading failed, or what reading did to this side. */
  note: string | null
  /** How the reader ordered the pictures, when it changed the upload order. */
  orderNote: string | null
  /** Figures cut out of the pictures this side's text came from. */
  figures: Figure[]
  /** Spots the reader could not read for sure. */
  unreadable: string[]
  /** The text the last reading put in the box; text that differs from it was written by the user. */
  readText: string | null
  /** A reading that differs from what is already in the box, held until the user picks one (AC9). */
  conflict: Conflict | null
}
/** What a reading would have put in a box that already had other text. */
interface Conflict {
  /** The side whose pictures were read. */
  from: SourcePartName
  text: string
  figures: Figure[]
  unreadable: string[]
  orderNote: string | null
}

const MAX_BYTES = 20 * 1024 * 1024
const ACCEPT = ['image/png', 'image/jpeg', 'image/heic', 'image/heif', 'image/webp']
const NAME: Record<SourcePartName, string> = { problem: '문항', explanation: '해설' }
/** What the reader writes where it could not read for sure; the form is not sent while one is left. */
const UNREAD = '[판독 불가]'

const WORDS = accessMode === 'password'
  ? {
      title: '접속 비밀번호',
      placeholder: '팀에서 받은 비밀번호',
      check: '접속 비밀번호가 있습니다',
      remember: '이 브라우저에 비밀번호 기억하기',
      missing: '접속 비밀번호를 넣어 주세요.',
      note: null,
    }
  : {
      title: 'OpenAI API 키',
      placeholder: 'sk-…',
      check: 'OpenAI API 키가 있습니다',
      remember: '이 브라우저에 키 기억하기',
      missing: 'OpenAI API 키를 넣어 주세요.',
      note: '키는 이 브라우저에서 OpenAI로만 보냅니다. 비용은 키 주인 계정에 청구됩니다.',
    }

const filled = (text = ''): PartState => ({ mode: 'text', text, pages: [], reading: 'idle', stale: false, note: null, orderNote: null, figures: [], unreadable: [], readText: null, conflict: null })
const hasContent = (p: PartState) => p.text.trim().length > 0
/** Two texts are the same when they differ only in spaces and line breaks. */
const same = (a: string, b: string) => a.replace(/\s+/g, '') === b.replace(/\s+/g, '')
/** The box has text the user wrote or changed, which a reading must not replace without asking. */
const written = (p: PartState) => hasContent(p) && p.text !== p.readText
const revoke = (pages: Page[]) => pages.forEach((page) => page.preview && URL.revokeObjectURL(page.preview))

export function NewRequest() {
  const navigate = useNavigate()
  const draft = useLocation().state as Draft | null
  const [problem, setProblem] = useState<PartState>(() => filled(draft?.statement))
  const [explanation, setExplanation] = useState<PartState>(() => filled(draft?.solution))
  const [scope, setScope] = useState(draft?.scope ?? '')
  const [count, setCount] = useState<number>(draft?.count ?? DEFAULT_CANDIDATE_COUNT)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [touched, setTouched] = useState(false)
  const [access, setAccess] = useState<AccessSettings>(getSettings)
  const problemRef = useRef<HTMLDivElement>(null)
  const explanationRef = useRef<HTMLDivElement>(null)
  const keyRef = useRef<HTMLInputElement>(null)
  const scopeRef = useRef<HTMLSelectElement>(null)
  /** The pictures each side is reading now; a reply for an older set is dropped. */
  const pending = useRef<Record<SourcePartName, Page[] | null>>({ problem: null, explanation: null })
  /** Every preview URL made here, freed when the screen goes. */
  const previews = useRef(new Set<string>())
  const setters = { problem: setProblem, explanation: setExplanation }
  const states = { problem, explanation }
  const refs = { problem: problemRef, explanation: explanationRef }

  const needsKey = apiMode === 'browser'
  const problemOk = hasContent(problem)
  const explanationOk = hasContent(explanation)
  const scopeOk = scope !== ''
  const keyOk = !needsKey || access.secret.trim().length > 0
  const ready = problemOk && explanationOk && scopeOk && keyOk
  const busy = problem.reading === 'busy' || explanation.reading === 'busy'
  const unreadLeft: SourcePartName | null = problem.text.includes(UNREAD) ? 'problem' : explanation.text.includes(UNREAD) ? 'explanation' : null
  const conflictLeft: SourcePartName | null = problem.conflict ? 'problem' : explanation.conflict ? 'explanation' : null

  useEffect(() => {
    const dirty = problem.text || explanation.text || problem.pages.length || explanation.pages.length
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [problem, explanation])

  useEffect(() => {
    const made = previews.current
    return () => made.forEach((url) => URL.revokeObjectURL(url))
  }, [])

  const focusText = (part: SourcePartName) => refs[part].current?.querySelector<HTMLElement>('textarea, input')?.focus()
  /** A reading of this side's pictures that is no longer current stops asking on both sides. */
  const dropConflicts = (part: SourcePartName) =>
    (['problem', 'explanation'] as const).forEach((side) =>
      setters[side]((p) => (p.conflict?.from === part ? { ...p, conflict: null } : p)),
    )

  /** Add pictures to one side and read all of its pictures again, in one call. */
  function addPages(part: SourcePartName, files: File[]) {
    const added = files.map((file) => {
      const preview = file.type.startsWith('image/') && !/heic|heif/.test(file.type) ? URL.createObjectURL(file) : null
      if (preview) previews.current.add(preview)
      return { file, preview }
    })
    const pages = [...states[part].pages.map(({ file, preview }) => ({ file, preview })), ...added]
    setters[part]((p) => ({ ...p, pages }))
    void read(part, pages)
  }

  /** Take one picture off; the text stays until the pictures are read again. */
  function removePage(part: SourcePartName, index: number) {
    const removed = states[part].pages[index]
    if (removed?.preview) {
      URL.revokeObjectURL(removed.preview)
      previews.current.delete(removed.preview)
    }
    pending.current[part] = null
    setters[part]((p) => {
      const pages = p.pages.filter((_, i) => i !== index)
      const asked = p.conflict?.from === part
      return { ...p, pages, reading: p.reading === 'busy' ? 'idle' : p.reading, stale: pages.length > 0 && (p.reading !== 'idle' || asked), note: null }
    })
    dropConflicts(part)
  }

  async function read(part: SourcePartName, pages: Page[]) {
    const set = setters[part]
    if (!keyOk) {
      set((p) => ({ ...p, reading: 'failed', stale: false, note: `이미지를 읽으려면 먼저 ${WORDS.title}를 넣고 다시 읽기를 눌러 주세요.` }))
      keyRef.current?.focus()
      return
    }
    pending.current[part] = pages
    dropConflicts(part)
    set((p) => ({ ...p, reading: 'busy', stale: false, note: null }))
    try {
      const result = await api.readImages(pages.map((page) => page.file), part, { ...access, secret: access.secret.trim(), model: access.model.trim() || DEFAULT_MODEL })
      if (pending.current[part] !== pages) return
      pending.current[part] = null
      fill(part, pages, result)
    } catch (err) {
      if (pending.current[part] !== pages) return
      pending.current[part] = null
      set((p) => ({ ...p, reading: 'failed', note: err instanceof Error ? err.message : '이미지를 읽지 못했습니다. 다시 읽어 주세요.' }))
    }
  }

  /**
   * The side the pictures were put on takes what was read, with its pictures in the reading order
   * the reader chose; the other side takes its part only when it is empty. Where a box already has
   * other text the user wrote, the reading does not replace it: the box keeps both and the form is
   * not sent until the user picks one, so neither is guessed to be right (AC9).
   */
  function fill(part: SourcePartName, pages: Page[], result: SourceReadResult) {
    const other: SourcePartName = part === 'problem' ? 'explanation' : 'problem'
    const figuresOf = (name: SourcePartName) => result.figures.filter((figure) => figure.part === name)
    const own = result[part]
    const found = result[other]
    const why = result.unreadable.length ? ` (${result.unreadable.join(' / ')})` : ''
    const reasonOf = (index: number) => result.skipped.find((page) => page.image === index + 1)?.reason ?? '이 칸의 내용으로 보이지 않음'
    const ordered = [
      ...result.order.map((number) => ({ ...pages[number - 1], skipped: undefined })),
      ...pages.flatMap((page, index) => (result.order.includes(index + 1) ? [] : [{ ...page, skipped: reasonOf(index) }])),
    ]
    const moved = result.order.some((number, index) => number !== index + 1)
    const left = ordered.length - result.order.length
    const orderNote = [
      moved ? `읽는 순서: 올린 순서로 ${result.order.join(' → ')}번.` : '',
      left ? `${left}장은 옮기지 않았습니다.` : '',
    ].filter(Boolean).join(' ') || null
    setters[part]((p) => {
      if (own === null) {
        return { ...p, pages: ordered, reading: 'failed', orderNote: null, note: `이 이미지에서 ${NAME[part]}을 찾지 못했습니다.${why}${found !== null ? ` 읽은 ${NAME[other]}은 ${NAME[other]} 칸을 확인해 주세요.` : ''}` }
      }
      const reading = { from: part, text: own, figures: figuresOf(part), unreadable: result.unreadable, orderNote }
      if (written(p) && !same(p.text, own)) {
        return { ...p, pages: ordered, mode: 'text', reading: p.readText === null ? 'idle' : 'done', note: null, conflict: reading }
      }
      return { ...p, pages: ordered, mode: 'text', text: own, readText: own, reading: 'done', note: null, orderNote, figures: reading.figures, unreadable: result.unreadable, conflict: null }
    })
    if (found === null) return
    setters[other]((p) => {
      if (p.reading === 'busy') return p
      if (!hasContent(p)) {
        return { ...p, mode: 'text', text: found, readText: found, reading: 'done', note: `${NAME[part]} 칸에 올린 이미지에서 읽었습니다.`, orderNote: null, figures: figuresOf(other), unreadable: [], conflict: null }
      }
      if (same(p.text, found)) return { ...p, note: `${NAME[part]} 칸 이미지에 있던 ${NAME[other]}은 이미 적힌 ${NAME[other]}과 같습니다.` }
      return { ...p, mode: 'text', conflict: { from: part, text: found, figures: figuresOf(other), unreadable: [], orderNote: null } }
    })
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (busy) {
      setError('이미지를 다 읽은 뒤 보내 주세요.')
      return
    }
    if (!ready) {
      if (!scopeOk && problemOk && explanationOk) {
        setError('교육과정 범위를 골라 주세요.')
        scopeRef.current?.focus()
        return
      }
      if (!keyOk && problemOk && explanationOk) {
        setError(WORDS.missing)
        keyRef.current?.focus()
        return
      }
      setError(!problemOk ? '원문 문항을 넣어 주세요.' : '원문 해설을 넣어 주세요.')
      focusText(problemOk ? 'explanation' : 'problem')
      return
    }
    if (conflictLeft) {
      setError(`원문 ${NAME[conflictLeft]}에 적어 둔 내용과 이미지에서 읽은 내용이 다릅니다. 어느 쪽을 쓸지 골라 주세요.`)
      setters[conflictLeft]((p) => ({ ...p, mode: 'text' }))
      requestAnimationFrame(() => refs[conflictLeft].current?.querySelector<HTMLElement>('[data-conflict] button')?.focus())
      return
    }
    if (unreadLeft) {
      setError(`원문 ${NAME[unreadLeft]}의 ${UNREAD}를 고쳐 주세요.`)
      focusText(unreadLeft)
      return
    }
    setError(null)
    setSubmitting(true)
    rememberDraft({ statement: problem.text, solution: explanation.text, scope, count })
    if (needsKey) setSettings({ ...access, secret: access.secret.trim(), model: access.model.trim() || DEFAULT_MODEL })
    // pictures are already text here: generation reads only what is in the boxes
    const req: GenerationRequest = {
      source_question: {
        problem: { text: problem.text, image: null },
        explanation: { text: explanation.text, image: null },
      },
      intended_use: DEFAULT_INTENDED_USE,
      target_level: DEFAULT_TARGET_LEVEL,
      curriculum_scope: scope,
      count,
    }
    try {
      const { jobId } = await api.createJob(req)
      navigate(`/jobs/${jobId}`)
    } catch (err) {
      setSubmitting(false)
      setError(err instanceof Error ? err.message : '요청을 보내지 못했습니다. 다시 시도해 주세요.')
      if (err instanceof Error && /비밀번호|API 키/.test(err.message)) keyRef.current?.focus()
    }
  }

  function fillSample() {
    pending.current = { problem: null, explanation: null }
    setProblem(filled(SAMPLE_SOURCE.statement))
    setExplanation(filled(SAMPLE_SOURCE.solution))
    setScope('수학Ⅱ')
  }

  return (
    <div className="screen">
      <div className="container section--tight" style={{ paddingBlock: 'var(--space-xl) var(--section-gap)' }}>
        <div className="page-head">
          <div>
            <h1>원문과 해설을 올려 주세요.</h1>
            <p className="lead" style={{ marginTop: 'var(--space-sm)' }}>
              {apiMode === 'server'
                ? '이미지 입력은 웹 빌드에서만 됩니다.'
                : '수식·텍스트로 적거나 이미지를 올려 주세요.'}
            </p>
          </div>
          <div className="page-head__actions">
            <button type="button" className="btn btn--secondary btn--sm" onClick={fillSample}>
              예시 원문 채우기
            </button>
          </div>
        </div>

        <form className="compose" onSubmit={onSubmit} noValidate>
          <div className="compose__main">
            {(['problem', 'explanation'] as const).map((part) => (
              <div key={part} ref={refs[part]}>
                <SourcePartEditor
                  title={part === 'problem' ? '원문 문항' : '원문 해설'}
                  hint="수식은 $ … $ 안에 LaTeX로 적습니다."
                  placeholder={part === 'problem'
                    ? "예) 함수 $f(x)$의 도함수가 $f'(x) = 3 - 3x^2$ 이고 $f(0) = 2$ 일 때, 함수 $f(x)$의 극댓값을 구하시오…"
                    : "예) $f'(x)$의 부호가 $x=1$에서 양에서 음으로 바뀌므로 극대이다. 적분하여 $f(x)$를 구하고…"}
                  value={states[part]}
                  onChange={setters[part]}
                  onAdd={(files) => addPages(part, files)}
                  onRemove={(index) => removePage(part, index)}
                  onRetry={() => states[part].pages.length > 0 && void read(part, states[part].pages)}
                  invalid={touched && !(part === 'problem' ? problemOk : explanationOk)}
                  name={part}
                />
              </div>
            ))}
          </div>

          <aside className="compose__aside">
            <ul className="checklist" aria-label="제출 전 확인">
              <CheckItem ok={problemOk}>원문 문항이 있습니다</CheckItem>
              <CheckItem ok={explanationOk}>원문 해설이 있습니다</CheckItem>
              <CheckItem ok={scopeOk}>교육과정 범위를 골랐습니다</CheckItem>
              {needsKey && <CheckItem ok={keyOk}>{WORDS.check}</CheckItem>}
            </ul>

            {needsKey && (
              <fieldset className="keybox">
                <legend className="field__label">{WORDS.title}</legend>
                <input
                  ref={keyRef}
                  type="password"
                  name={accessMode === 'key' ? 'openai_api_key' : 'access_password'}
                  className="input"
                  placeholder={WORDS.placeholder}
                  autoComplete={accessMode === 'key' ? 'off' : 'current-password'}
                  spellCheck={false}
                  aria-label={WORDS.title}
                  aria-invalid={touched && !keyOk}
                  value={access.secret}
                  onChange={(e) => setAccess({ ...access, secret: e.target.value })}
                />
                {accessMode === 'key' && (
                  <label className="field">
                    <span className="field__hint">모델</span>
                    <input
                      name="openai_model"
                      className="input"
                      spellCheck={false}
                      value={access.model}
                      onChange={(e) => setAccess({ ...access, model: e.target.value })}
                    />
                  </label>
                )}
                <label className="keybox__remember">
                  <input type="checkbox" checked={access.remember} onChange={(e) => setAccess({ ...access, remember: e.target.checked })} />
                  {WORDS.remember}
                </label>
                {WORDS.note && <span className="field__hint">{WORDS.note}</span>}
              </fieldset>
            )}

            <label className="field">
              <span className="field__label">교육과정 범위</span>
              <select ref={scopeRef} name="curriculum_scope" className="select" value={scope} onChange={(e) => setScope(e.target.value)} aria-invalid={touched && !scopeOk}>
                <option value="" disabled>
                  과목을 고르세요
                </option>
                {CURRICULUM_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
                          </label>

            <label className="field">
              <span className="field__label">만들 문항 수</span>
              <select name="candidate_count" className="select" value={count} onChange={(e) => setCount(Number(e.target.value))}>
                {CANDIDATE_COUNTS.map((option) => (
                  <option key={option} value={option}>
                    {option}개
                  </option>
                ))}
              </select>
                          </label>

            <div className="submit-row">
              {error && (
                <div className="form-error" role="alert">
                  <CircleAlert aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}
              <button type="submit" className="btn btn--lg btn--block" disabled={submitting} aria-disabled={submitting}>
                {submitting ? '보내는 중…' : '풀이 요소 추출하고 후보 만들기'}
                {!submitting && <ArrowRight aria-hidden="true" />}
              </button>
              <span className="field__hint">
                몇 분 걸립니다.
                {needsKey && ' 끝날 때까지 이 탭을 닫지 마세요.'}
              </span>
            </div>
          </aside>
        </form>
      </div>
    </div>
  )
}

function CheckItem({ ok, children }: { ok: boolean; children: string }) {
  return (
    <li data-ok={ok}>
      {ok ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}
      <span>{children}</span>
      <span className="visually-hidden">{ok ? ' 완료' : ' 미완료'}</span>
    </li>
  )
}

function SourcePartEditor({
  title,
  hint,
  placeholder,
  value,
  onChange,
  onAdd,
  onRemove,
  onRetry,
  invalid,
  name,
}: {
  title: string
  hint: string
  placeholder: string
  value: PartState
  onChange: (v: PartState) => void
  /** Pictures were added to this side; the parent reads all of them. */
  onAdd: (files: File[]) => void
  onRemove: (index: number) => void
  onRetry: () => void
  invalid: boolean
  name: SourcePartName
}) {
  const id = useId()
  const [over, setOver] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const reduce = useReducedMotion()
  const room = MAX_SOURCE_PAGES - value.pages.length

  function takeFiles(list: FileList | null | undefined) {
    const files = Array.from(list ?? [])
    if (!files.length) return
    const bad = files.find((file) => !ACCEPT.includes(file.type) && !/\.(heic|heif)$/i.test(file.name))
    if (bad) {
      setFileError(`PNG, JPG, HEIC, WebP 이미지만 받습니다(${bad.name}).`)
      return
    }
    if (files.some((file) => file.size > MAX_BYTES)) {
      setFileError('20 MB 이하 이미지만 받습니다.')
      return
    }
    if (files.length > room) {
      setFileError(`한 칸에 이미지는 ${MAX_SOURCE_PAGES}장까지입니다. ${room > 0 ? `${room}장만 더 올릴 수 있습니다.` : '한 장을 지운 뒤 올려 주세요.'}`)
      return
    }
    setFileError(null)
    onAdd(files)
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setOver(false)
    takeFiles(e.dataTransfer.files)
  }
  function onPick(e: ChangeEvent<HTMLInputElement>) {
    takeFiles(e.target.files)
    e.target.value = ''
  }

  const previewText = value.text.trim()
  const tabs: { id: Mode; label: string; icon: typeof Sigma }[] = useMemo(
    () => [
      { id: 'text', label: '수식·텍스트', icon: Sigma },
      { id: 'image', label: '이미지', icon: ImageUp },
    ],
    [],
  )
  const fromPicture = value.reading === 'done'
  const busy = value.reading === 'busy'
  const pageCount = value.pages.length
  const readCount = value.pages.filter((page) => !page.skipped).length

  const conflict = value.conflict
  /** Put the reading in the box, as if the box had been empty. */
  const takeReading = (c: Conflict) =>
    onChange({
      ...value, text: c.text, readText: c.text, figures: c.figures, unreadable: c.unreadable, orderNote: c.orderNote,
      reading: 'done', note: c.from === name ? null : `${NAME[c.from]} 칸에 올린 이미지에서 읽었습니다.`, conflict: null,
    })
  const keepWritten = (c: Conflict) =>
    onChange({ ...value, note: `${c.from === name ? '' : `${NAME[c.from]} 칸 `}이미지에서 읽은 내용은 넣지 않고 적어 둔 내용을 씁니다.`, conflict: null })

  const retry = (label: string) => (
    <div>
      <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}>
        <RotateCcw aria-hidden="true" />
        {label}
      </button>
    </div>
  )

  return (
    <section className="part" aria-labelledby={`${id}-title`}>
      <div className="part__head">
        <h2 id={`${id}-title`}>{title}</h2>
      </div>
      <div className="tabs" role="tablist" aria-label={`${title} 입력 방식`}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${id}-tab-${t.id}`}
            className="tabs__btn"
            aria-selected={value.mode === t.id}
            aria-controls={`${id}-panel`}
            onClick={() => onChange({ ...value, mode: t.id })}
          >
            <t.icon aria-hidden="true" />
            {t.label}
            {t.id === 'image' && pageCount > 0 && ` ${pageCount}`}
            {value.mode === t.id && (
              <motion.span layoutId={`${id}-line`} className="tabs__line" style={{ left: 0, right: 0 }} transition={reduce ? { duration: 0 } : { type: 'spring', duration: 0.3, bounce: 0 }} aria-hidden="true" />
            )}
          </button>
        ))}
      </div>
      <div className="part__body" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${value.mode}`}>
        {value.mode === 'text' ? (
          <div className="field">
            <label className="visually-hidden" htmlFor={`${id}-text`}>
              {title} 텍스트
            </label>
            <textarea
              id={`${id}-text`}
              name={`${name}_text`}
              className="textarea textarea--math"
              value={value.text}
              onChange={(e) => {
                const text = e.target.value
                // the list of spots to check goes once the last [판독 불가] is fixed
                const cleared = value.text.includes(UNREAD) && !text.includes(UNREAD)
                onChange({ ...value, text, unreadable: cleared ? [] : value.unreadable })
              }}
              placeholder={placeholder}
              aria-invalid={invalid}
              aria-describedby={`${id}-hint`}
              spellCheck={false}
              autoComplete="off"
            />
            <span className="field__hint" id={`${id}-hint`}>
              {hint}
            </span>
            <div className="preview" data-empty={!previewText} aria-live="polite" aria-label="수식 미리보기">
              {previewText ? <MathText statement text={previewText} /> : '수식 미리보기'}
            </div>
            {conflict && (
              <div className="readnote" data-tone="warn" data-conflict="" role="alert">
                <TriangleAlert aria-hidden="true" />
                <div className="conflict">
                  {conflict.from === name ? '올린 이미지' : `${NAME[conflict.from]} 칸에 올린 이미지`}에서 읽은 {NAME[name]}이 적어 둔
                  내용과 다릅니다. 어느 쪽이 맞는지 원본을 보고 골라 주세요. 고르기 전에는 보내지 않습니다.
                  <Difference written={value.text} read={conflict.text} />
                  <div className="conflict__actions">
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => takeReading(conflict)}>
                      <ImageUp aria-hidden="true" />
                      이미지에서 읽은 내용 쓰기
                    </button>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => keepWritten(conflict)}>
                      <Sigma aria-hidden="true" />
                      적어 둔 내용 쓰기
                    </button>
                  </div>
                </div>
              </div>
            )}
            {fromPicture ? (
              <div className="readnote" role="status">
                <Info aria-hidden="true" />
                <span>
                  {value.note ?? (readCount > 1 ? `이미지 ${readCount}장에서 읽은 내용입니다.` : '이미지에서 읽은 내용입니다.')}
                  {value.orderNote && ` ${value.orderNote}`} 원본과 다른 곳이 있으면 고쳐 주세요.
                  {value.figures.length > 0 && ' [그림N] 설명이 아래 그림과 맞는지도 봐 주세요.'}
                </span>
              </div>
            ) : value.note && value.reading !== 'failed' ? (
              <div className="readnote" role="status">
                <Info aria-hidden="true" />
                <span>{value.note}</span>
              </div>
            ) : null}
            {value.unreadable.length > 0 && (
              <div className="readnote" data-tone="warn" role="alert">
                <TriangleAlert aria-hidden="true" />
                <div>
                  {UNREAD} 자리를 원본을 보고 고쳐 주세요.
                  <ul>
                    {value.unreadable.map((spot) => (
                      <li key={spot}>{spot}</li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
            {value.figures.length > 0 && (
              <div className="figures">
                {value.figures.map((figure) => (
                  <figure key={figure.number}>
                    <img src={figure.image} alt={`원본에서 잘라 낸 그림${figure.number}`} />
                    <figcaption>그림{figure.number}</figcaption>
                  </figure>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="field">
            {pageCount > 0 && (
              <ol className="pages" aria-label={`${title} 이미지 (읽는 순서)`}>
                {value.pages.map((page, index) => (
                  <li key={`${page.file.name}-${page.file.lastModified}-${index}`} data-skipped={page.skipped ? 'true' : undefined}>
                    <span className="pages__num" aria-hidden="true">{index + 1}</span>
                    {page.preview ? <img className="drop__thumb" src={page.preview} alt="" width={64} height={64} /> : <span className="drop__thumb" aria-hidden="true" />}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="drop__name">{page.file.name}</div>
                      <small>
                        {(page.file.size / 1024 / 1024).toFixed(1)}&nbsp;MB
                        {page.skipped && ` · 옮기지 않음: ${page.skipped}`}
                      </small>
                    </div>
                    <button type="button" className="icon-btn" aria-label={`${index + 1}번 이미지 제거`} onClick={() => onRemove(index)} disabled={busy}>
                      <X aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ol>
            )}
            {room > 0 && !busy && (
              <div
                className={pageCount > 0 ? 'drop drop--small' : 'drop'}
                data-over={over}
                onDragOver={(e) => {
                  e.preventDefault()
                  setOver(true)
                }}
                onDragLeave={() => setOver(false)}
                onDrop={onDrop}
              >
                <span className="drop__icon">
                  <ImageUp aria-hidden="true" />
                </span>
                <strong>{pageCount > 0 ? '이미지 더 올리기' : '이미지를 여기에 놓거나 눌러서 고르세요'}</strong>
                <small>
                  {pageCount > 0
                    ? `${room}장 더 올릴 수 있습니다.`
                    : `PNG, JPG, HEIC, WebP · ${MAX_SOURCE_PAGES}장까지`}
                </small>
                <input type="file" multiple name={`${name}_image`} accept="image/*,.heic,.heif" onChange={onPick} aria-label={`${title} 이미지 선택`} aria-invalid={invalid} />
              </div>
            )}
            {fileError ? (
              <span className="field__error" role="alert">
                {fileError}
              </span>
            ) : busy ? (
              <div className="readnote" role="status">
                <LoaderCircle className="spin" aria-hidden="true" />
                <span>
                  {pageCount > 1 ? `이미지 ${pageCount}장을 읽는 중…` : '이미지를 읽는 중…'}
                </span>
              </div>
            ) : value.reading === 'failed' && value.note ? (
              <div className="readnote" data-tone="warn" role="alert">
                <TriangleAlert aria-hidden="true" />
                <div>
                  {value.note}
                  {pageCount > 0 && retry('다시 읽기')}
                </div>
              </div>
            ) : conflict?.from === name ? (
              <div className="readnote" data-tone="warn" role="status">
                <TriangleAlert aria-hidden="true" />
                <div>
                  읽은 내용이 적어 둔 {NAME[name]}과 달라 넣지 않았습니다. 수식·텍스트 탭에서 어느 쪽을 쓸지 골라 주세요.
                  <div>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => onChange({ ...value, mode: 'text' })}>
                      <Sigma aria-hidden="true" />
                      수식·텍스트 탭으로
                    </button>
                  </div>
                </div>
              </div>
            ) : value.stale ? (
              <div className="readnote" data-tone="warn" role="status">
                <TriangleAlert aria-hidden="true" />
                <div>
                  이미지가 바뀌었습니다.
                  {retry(`이미지 ${pageCount}장 다시 읽기`)}
                </div>
              </div>
            ) : value.reading === 'done' ? (
              <div className="readnote" role="status">
                <Info aria-hidden="true" />
                <div>
                  수식·텍스트 탭에 채웠습니다.{value.orderNote && ` ${value.orderNote}`}
                  <div>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => onChange({ ...value, mode: 'text' })}>
                      <Sigma aria-hidden="true" />
                      수식·텍스트 탭으로
                    </button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </section>
  )
}

/** How far around the first and last differing characters the two texts are shown. */
const AROUND = 24
const LONGEST = 200

/**
 * The written text and the reading side by side, from the first to the last character where they
 * differ, so a single changed number is easy to see.
 */
function Difference({ written, read }: { written: string; read: string }) {
  let start = 0
  while (start < written.length && start < read.length && written[start] === read[start]) start++
  let end = 0
  while (end < written.length - start && end < read.length - start && written[written.length - 1 - end] === read[read.length - 1 - end]) end++
  const show = (text: string) => {
    const changed = text.slice(start, text.length - end)
    return (
      <code className="difference__text">
        {start > AROUND && '…'}
        {text.slice(Math.max(0, start - AROUND), start)}
        <mark data-empty={changed ? undefined : 'true'}>{changed.length > LONGEST ? `${changed.slice(0, LONGEST)}…` : changed || '(없음)'}</mark>
        {text.slice(text.length - end, text.length - end + AROUND)}
        {end > AROUND && '…'}
      </code>
    )
  }
  return (
    <dl className="difference">
      <dt>적어 둔 내용</dt>
      <dd>{show(written)}</dd>
      <dt>이미지에서 읽은 내용</dt>
      <dd>{show(read)}</dd>
    </dl>
  )
}
