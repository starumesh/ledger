import type { TextLine } from '../domain/statementText'
import { AppError } from './errors'
import { toLines } from '../domain/statementText'

export class PdfPasswordError extends AppError {
  constructor(readonly wrong: boolean) {
    super(wrong ? 'That password did not open the file.' : 'This statement is protected by a password.')
  }
}

const MAX_BYTES = 20 * 1024 * 1024
const MAX_PAGES = 60

/** Reads a PDF inside the browser. Neither the file nor the password leaves this device. */
export async function readPdfLines(file: File, password: string): Promise<TextLine[]> {
  if (file.size > MAX_BYTES) throw new AppError('This file is larger than 20 MB.')
  // The reader is large, so it loads only when a statement is chosen.
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), password: password || undefined, isEvalSupported: false })
  try {
    const pdf = await task.promise
    if (pdf.numPages > MAX_PAGES) throw new AppError(`This file has more than ${MAX_PAGES} pages.`)
    const lines: TextLine[] = []
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const content = await (await pdf.getPage(number)).getTextContent()
      lines.push(...toLines(content.items.flatMap((item) => 'str' in item
        ? [{ text: item.str, x: item.transform[4], y: item.transform[5], width: item.width, size: Math.hypot(item.transform[2], item.transform[3]) || item.height }]
        : [])))
    }
    return lines
  } catch (err) {
    const { name, code } = err as { name?: string; code?: number }
    if (name === 'PasswordException') throw new PdfPasswordError(code === pdfjs.PasswordResponses.INCORRECT_PASSWORD)
    if (name === 'InvalidPDFException') throw new AppError('This file is not a PDF that can be read.')
    throw err
  } finally {
    void task.destroy()
  }
}
