// An uploaded picture of the source, cut down to what the reader (read_source) is shown.
// The model sees at most about 2048 px of the long side anyway, and the worker takes at most
// MAX_IMAGE_CHARS per picture, so a phone photo is reduced here, in this browser. The canvas is
// kept so figures can be cut out of the same pixels the model's boxes refer to.

import { MAX_IMAGE_CHARS } from '../promptText'

const MAX_SIDE = 2048
/** Lower qualities are tried only when a picture is still too large. */
const QUALITIES = [0.92, 0.82, 0.7]

export class SourceImageError extends Error {}

export interface SourcePicture {
  /** JPEG data URL for the model. */
  url: string
  /** The reduced picture before JPEG compression, same size as `url`. */
  canvas: HTMLCanvasElement
}

export async function sourceImage(file: File): Promise<SourcePicture> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new SourceImageError(/heic|heif/i.test(`${file.type} ${file.name}`)
      ? 'HEIC 사진은 이 브라우저에서 열 수 없습니다. JPG나 PNG로 바꾸거나 화면을 캡처해 올려 주세요.'
      : '이미지를 열 수 없습니다. PNG나 JPG 파일로 다시 올려 주세요.')
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new SourceImageError('이 브라우저에서는 이미지를 줄일 수 없습니다. 다른 브라우저에서 올려 주세요.')
  // a transparent capture would turn black in a JPEG
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  for (const quality of QUALITIES) {
    const url = canvas.toDataURL('image/jpeg', quality)
    if (url.length <= MAX_IMAGE_CHARS) return { url, canvas }
  }
  throw new SourceImageError('이미지가 너무 큽니다. 문항이나 해설 부분만 잘라서 올려 주세요.')
}
