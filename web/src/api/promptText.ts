// The part of a prompt file that is sent to the model; same rule as load_prompt in
// src/aleph/generation.py. Shared by the browser pipeline and the web worker.

const START = '<!-- prompt:start -->'
const END = '<!-- prompt:end -->'

export const PROMPT_NAMES = ['read_source', 'parse_query', 'design_candidates', 'generate_candidate', 'solve_candidate', 'review_candidate'] as const
export type PromptName = (typeof PROMPT_NAMES)[number]

/**
 * Prompts that may be sent pictures, and how many: the source reader takes the pages of one side
 * (problem or explanation) in one call, so it can put them in order; the blind solver and the
 * reviewer take a candidate's figures.
 */
export const IMAGE_LIMITS: Readonly<Partial<Record<PromptName, number>>> = { read_source: 6, solve_candidate: 2, review_candidate: 2 }
export const IMAGE_PROMPTS = Object.keys(IMAGE_LIMITS) as readonly PromptName[]
/** Pages one side of the source may be uploaded as. */
export const MAX_SOURCE_PAGES = IMAGE_LIMITS.read_source!
const IMAGE_DATA_URL = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/
/** About 1.5 MB of image; a 200dpi figure is far smaller, and an upload is cut to fit (browser/sourceImage.ts). */
export const MAX_IMAGE_CHARS = 2_000_000

/** At least one picture, at most what `prompt` takes, each a PNG or JPEG data URL of bounded size. */
export function imagesOk(prompt: PromptName, images: unknown): images is string[] {
  return Array.isArray(images) && images.length > 0 && images.length <= (IMAGE_LIMITS[prompt] ?? 0)
    && images.every((image) => typeof image === 'string' && image.length <= MAX_IMAGE_CHARS && IMAGE_DATA_URL.test(image))
}

/** The parts of a Responses API reply that Aleph reads. */
export interface ResponseBody {
  status?: string
  model?: string
  output?: { type?: string; content?: { type?: string; text?: string }[] }[]
  error?: { code?: string; message?: string }
  incomplete_details?: { reason?: string }
  usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number }
}

/** The reply's text: every output_text part of its message items, joined. */
export const outputText = (body: ResponseBody) =>
  (body.output ?? [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content ?? [])
    .filter((part) => part.type === 'output_text')
    .map((part) => part.text ?? '')
    .join('')

/** The Responses API `input`: the JSON text alone, or the text followed by the pictures. */
export function modelInput(user: string, images?: string[]) {
  if (!images?.length) return user
  return [{ role: 'user', content: [{ type: 'input_text', text: user }, ...images.map((image) => ({ type: 'input_image', image_url: image, detail: 'high' }))] }]
}

export function promptOf(markdown: string, name: string): string {
  const text = markdown.replace(/\r\n/g, '\n')
  if (text.split(START).length !== 2 || text.split(END).length !== 2) throw new Error(`${name}: prompt markers must appear exactly once`)
  return text.split(START)[1].split(END)[0].trim()
}
