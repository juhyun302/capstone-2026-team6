// Reading uploaded pictures into the input form (AC8·AC9). This runs when pictures are attached,
// before any generation request: read_source turns the pages of one side into text with $...$
// formulas, in the reading order it works out from their content, the text fills the problem and
// explanation boxes, and a person fixes it before sending. Generation takes text only. A figure
// stays in the text as [그림N: description]; the piece cut out of its picture is shown next to the
// box so the description can be checked against it.

import type { SourcePartName, SourceReadResult } from '../types'
import type { Complete } from './pipeline'
import { PROMPTS, validateSourceReading, type FigureBox, type SourceReading } from './rules'
import { sourceImage } from './sourceImage'

export class SourceReadError extends Error {}

const MALFORMED = '이미지를 읽은 결과가 형식에 맞지 않았습니다. 다시 읽거나 텍스트로 넣어 주세요.'

/** One read_source call on the pictures of one side (data URLs, in upload order), retried once when its output is malformed. */
export async function readPictures(pictures: string[], attachedTo: SourcePartName, complete: Complete): Promise<SourceReading> {
  const user = JSON.stringify({ attached_to: attachedTo, images: pictures.length })
  const validate = (raw: string) => validateSourceReading(raw, pictures.length)
  let result = validate(await complete(PROMPTS.read_source, user, pictures))
  for (let attempt = 0; result.status === 'OUTPUT_ERROR'; attempt += 1) {
    if (typeof console !== 'undefined') console.warn('[Aleph] 모델 출력 거부:', result.error_code, result.reason)
    if (attempt === 1) throw new SourceReadError(MALFORMED)
    result = validate(await complete(PROMPTS.read_source, user, pictures))
  }
  if (result.status !== 'OK' || !result.value) throw new SourceReadError(result.reason ?? MALFORMED)
  return result.value
}

/** Brightness (0 dark to 255 white) of each pixel of a picture. */
export interface Gray {
  width: number
  height: number
  at(x: number, y: number): number
}
/** [x0, y0, x1, y1) in pixels. */
export type PixelRect = [number, number, number, number]

/** Ink is darker than this share of the paper's brightness, so a grey photo of paper still works. */
const INK_SHARE = 0.7
const PAPER_PERCENTILE = 0.9
/** A line holds ink when this many of its pixels are ink; one stray dark pixel is noise. */
const INK_PIXELS = 2
/** Room added around the model's box, and how much farther a cut label may pull an edge, as shares of the long side. */
const PAD = 0.012
const GROW = 0.03
/** Paper kept around the ink, in pixels. */
const MARGIN = 6

/**
 * Where to cut a figure: the model's box with a little room, pushed out while an edge still
 * cuts through ink (a label like `y=f(x)` the box clipped), within a bound so it cannot swallow
 * the text around it, then trimmed to the ink. The same idea as hwpx_ocr's figure_crop, simpler.
 */
export function figureRect(gray: Gray, box: FigureBox): PixelRect {
  const { width, height } = gray
  const long = Math.max(width, height)
  const pad = Math.round(long * PAD)
  const grow = Math.round(long * GROW)
  const clampX = (value: number) => Math.min(width, Math.max(0, value))
  const clampY = (value: number) => Math.min(height, Math.max(0, value))
  let x0 = clampX(Math.floor((box[0] / 1000) * width) - pad)
  let y0 = clampY(Math.floor((box[1] / 1000) * height) - pad)
  let x1 = clampX(Math.ceil((box[2] / 1000) * width) + pad)
  let y1 = clampY(Math.ceil((box[3] / 1000) * height) + pad)
  const padded: PixelRect = [x0, y0, x1, y1]
  if (x1 - x0 < 2 || y1 - y0 < 2) return padded
  const limit = [clampX(x0 - grow), clampY(y0 - grow), clampX(x1 + grow), clampY(y1 + grow)]

  // the paper's brightness: a high percentile of a sample of the padded box, so a figure with
  // large dark areas still has paper to compare with
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 40_000)))
  const sample: number[] = []
  for (let y = y0; y < y1; y += step) for (let x = x0; x < x1; x += step) sample.push(gray.at(x, y))
  sample.sort((a, b) => a - b)
  const cut = sample[Math.floor(sample.length * PAPER_PERCENTILE)] * INK_SHARE
  const column = (x: number) => {
    let count = 0
    for (let y = y0; y < y1 && count < INK_PIXELS; y += 1) if (gray.at(x, y) < cut) count += 1
    return count >= INK_PIXELS
  }
  const row = (y: number) => {
    let count = 0
    for (let x = x0; x < x1 && count < INK_PIXELS; x += 1) if (gray.at(x, y) < cut) count += 1
    return count >= INK_PIXELS
  }

  for (let moved = true; moved; ) {
    moved = false
    if (x0 > limit[0] && column(x0)) { x0 -= 1; moved = true }
    if (x1 < limit[2] && column(x1 - 1)) { x1 += 1; moved = true }
    if (y0 > limit[1] && row(y0)) { y0 -= 1; moved = true }
    if (y1 < limit[3] && row(y1 - 1)) { y1 += 1; moved = true }
  }
  while (x0 < x1 && !column(x0)) x0 += 1
  while (x1 > x0 && !column(x1 - 1)) x1 -= 1
  if (x0 >= x1) return padded // no ink at all: keep what the model said
  while (y0 < y1 && !row(y0)) y0 += 1
  while (y1 > y0 && !row(y1 - 1)) y1 -= 1
  return [clampX(x0 - MARGIN), clampY(y0 - MARGIN), clampX(x1 + MARGIN), clampY(y1 + MARGIN)]
}

function grayOf(canvas: HTMLCanvasElement): Gray {
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('no 2d context')
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
  return {
    width, height,
    at: (x, y) => {
      const i = (y * width + x) * 4
      return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    },
  }
}

function cutOut(canvas: HTMLCanvasElement, [x0, y0, x1, y1]: PixelRect): string {
  const piece = document.createElement('canvas')
  piece.width = x1 - x0
  piece.height = y1 - y0
  piece.getContext('2d')?.drawImage(canvas, x0, y0, piece.width, piece.height, 0, 0, piece.width, piece.height)
  return piece.toDataURL('image/png')
}

/** Read the pictures of one side into text, and cut their figures out of them. */
export async function readSourceImages(files: File[], attachedTo: SourcePartName, complete: Complete): Promise<SourceReadResult> {
  const pictures = await Promise.all(files.map(sourceImage))
  const reading = await readPictures(pictures.map((picture) => picture.url), attachedTo, complete)
  const grays = new Map<number, Gray>()
  const figures: SourceReadResult['figures'] = []
  reading.figures.forEach((figure, index) => {
    try {
      const { canvas } = pictures[figure.image - 1]
      if (!grays.has(figure.image)) grays.set(figure.image, grayOf(canvas))
      figures.push({ part: figure.part, number: index + 1, image: cutOut(canvas, figureRect(grays.get(figure.image)!, figure.box)) })
    } catch {
      // the text is what generation uses; a figure that cannot be cut out is only not shown
    }
  })
  const { problem, explanation, order, skipped, unreadable } = reading
  return { problem, explanation, order, skipped, figures, unreadable }
}
