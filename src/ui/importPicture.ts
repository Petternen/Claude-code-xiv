/** Opens photos, scans and PDF maps as one picture of a size the device can handle. */
const LONGEST = 4096;

export interface Imported {
  name: string;
  /** PDF files may have several pages; the page is chosen before placing. */
  pages: number;
  page: (n: number) => Promise<HTMLCanvasElement>;
}

function canvasOf(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  [c.width, c.height] = [Math.round(w), Math.round(h)];
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  return [c, g];
}

export async function openFile(file: File): Promise<Imported> {
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 60) || 'Kart';
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    const [pdf, { default: worker }] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    pdf.GlobalWorkerOptions.workerSrc = worker;
    const doc = await pdf.getDocument({ data: await file.arrayBuffer(), wasmUrl: new URL('pdf/wasm/', document.baseURI).href, iccUrl: new URL('pdf/iccs/', document.baseURI).href }).promise.catch(() => {
      throw new Error('PDF-filen kunne ikke åpnes. Er den passordbeskyttet?');
    });
    return {
      name,
      pages: doc.numPages,
      page: async (n) => {
        const p = await doc.getPage(n);
        const one = p.getViewport({ scale: 1 });
        const viewport = p.getViewport({ scale: LONGEST / Math.max(one.width, one.height) });
        const [canvas, canvasContext] = canvasOf(viewport.width, viewport.height);
        await p.render({ canvas, canvasContext, viewport }).promise;
        // A PDF knows its size on paper, so nothing has to be measured when the scale is given.
        canvas.dataset.cm = String((one.width / 72) * 2.54);
        return canvas;
      },
    };
  }
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw new Error('Filen kunne ikke åpnes. Bruk JPG, PNG, WebP eller PDF.');
  });
  return {
    name: /^(img|image|dsc|pxl|\d)/i.test(name) ? `Kart ${new Date().toLocaleDateString('nb')}` : name,
    pages: 1,
    page: async () => {
      const k = Math.min(1, LONGEST / Math.max(bmp.width, bmp.height));
      const [c, g] = canvasOf(bmp.width * k, bmp.height * k);
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, 0, 0, c.width, c.height);
      return c;
    },
  };
}
