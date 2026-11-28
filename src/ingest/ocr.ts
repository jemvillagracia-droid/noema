// Optical character recognition for scanned PDFs and images (Tesseract, runs locally in the browser).
// The Tesseract engine and language data are fetched on first use and then cached by the browser.

type TWorker = { recognize: (img: any) => Promise<{ data: { text: string } }>; terminate: () => Promise<any> };
let worker: TWorker | null = null;
let workerLang = '';

function timeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), ms))]);
}

async function getWorker(lang: string): Promise<TWorker> {
  if (worker && workerLang === lang) return worker;
  if (worker) await worker.terminate().catch(() => undefined);
  worker = null;
  const T = await import('tesseract.js');
  // English ships inside the app (works offline); other languages are downloaded on first use.
  const local = lang === 'eng' && typeof location !== 'undefined' && location.protocol !== 'file:';
  const base = typeof location !== 'undefined' ? new URL('./ocr/', location.href).href : '';
  const opts = local ? { workerPath: `${base}worker.min.js`, corePath: base, langPath: `${base}lang`, gzip: true, workerBlobURL: false } : {};
  worker = (await timeout(T.createWorker(lang, 1, opts) as Promise<unknown>, 90_000, local ? 'Starting the text-recognition engine' : 'Downloading the text-recognition engine (internet needed the first time)')) as TWorker;
  workerLang = lang;
  return worker;
}

export async function ocrCanvas(canvas: HTMLCanvasElement | Blob | File, lang = 'eng'): Promise<string> {
  const w = await getWorker(lang);
  const res = await timeout(w.recognize(canvas), 120_000, 'Text recognition');
  return res.data.text || '';
}

export async function releaseOcr() {
  if (worker) await worker.terminate();
  worker = null;
}
