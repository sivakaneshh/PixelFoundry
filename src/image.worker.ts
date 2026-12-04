import * as Comlink from 'comlink';
import piexif from 'piexifjs';
import * as UTIF from 'utif';
import type { ConvertOptions, ConvertResult, ImageInspection, ImageWorker } from './types';

type Drawable = ImageBitmap | OffscreenCanvas;
type HeifImage = {
  get_width(): number;
  get_height(): number;
  display(
    image: { data: Uint8ClampedArray; width: number; height: number },
    callback: (result: { data: Uint8ClampedArray } | null) => void,
  ): void;
};
type HeifModule = {
  HeifDecoder: new () => { decode(data: ArrayBuffer | Uint8Array): HeifImage[] };
};

let heifModulePromise: Promise<HeifModule> | null = null;

async function getHeifModule(): Promise<HeifModule> {
  heifModulePromise ??= import('libheif-js/libheif-wasm/libheif-bundle.mjs')
    .then(({ default: createModule }) => Promise.resolve(createModule()))
    .catch((error: unknown) => {
      heifModulePromise = null;
      throw new Error(
        `Could not load the local HEIC decoder. ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  return heifModulePromise;
}

async function decode(file: File): Promise<Drawable> {
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (extension === 'tif' || extension === 'tiff') {
    const buffer = await file.arrayBuffer();
    const pages = UTIF.decode(buffer);
    const page = pages[0];
    if (!page) throw new Error('This TIFF file contains no readable image.');
    UTIF.decodeImage(buffer, page);
    const pixels = UTIF.toRGBA8(page);
    const canvas = new OffscreenCanvas(page.width, page.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not create an image canvas.');
    context.putImageData(new ImageData(new Uint8ClampedArray(pixels), page.width, page.height), 0, 0);
    return canvas;
  }

  if (extension === 'heic' || extension === 'heif') {
    const { HeifDecoder } = await getHeifModule();
    let decoded: HeifImage[];
    try {
      decoded = new HeifDecoder().decode(await file.arrayBuffer());
    } catch (error) {
      throw new Error(`Could not decode ${file.name} as HEIC/HEIF. ${error instanceof Error ? error.message : String(error)}`);
    }
    const image = decoded[0];
    if (!image) throw new Error('No image was found in this HEIC/HEIF file.');
    const width = image.get_width();
    const height = image.get_height();
    const data = new Uint8ClampedArray(width * height * 4);
    const rgba = await new Promise<Uint8ClampedArray>((resolve, reject) => {
      image.display({ data, width, height }, (result) => {
        if (result?.data) resolve(result.data);
        else reject(new Error('The HEIC/HEIF decoder could not render this image.'));
      });
    });
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser could not create an image canvas.');
    context.putImageData(new ImageData(rgba, width, height), 0, 0);
    return canvas;
  }

  try {
    return await createImageBitmap(file);
  } catch {
    throw new Error(`This browser could not decode ${file.name}.`);
  }
}

function getSize(image: Drawable): { width: number; height: number } {
  if (image instanceof OffscreenCanvas) return { width: image.width, height: image.height };
  return { width: image.width, height: image.height };
}

function draw(image: Drawable, width: number, height: number, background: string | null): OffscreenCanvas {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This browser could not create an image canvas.');
  if (background) {
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

async function encode(canvas: OffscreenCanvas, format: string, quality: number): Promise<Blob> {
  const mime = format === 'jpeg' ? 'image/jpeg' : `image/${format}`;
  const blob = await canvas.convertToBlob({ type: mime, quality });
  if (format === 'avif' && blob.type !== 'image/avif') {
    throw new Error('AVIF encoding is not supported by this browser. Choose WebP or JPEG instead.');
  }
  return blob;
}

function toIco(png: Uint8Array): Blob {
  const header = new ArrayBuffer(22);
  const view = new DataView(header);
  const pngView = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = pngView.getUint32(16, false);
  const height = pngView.getUint32(20, false);
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, 1, true);
  view.setUint8(6, width === 256 ? 0 : width);
  view.setUint8(7, height === 256 ? 0 : height);
  view.setUint8(8, 0);
  view.setUint8(9, 0);
  view.setUint16(10, 1, true);
  view.setUint16(12, 32, true);
  view.setUint32(14, png.length, true);
  view.setUint32(18, 22, true);
  return new Blob([header, png], { type: 'image/x-icon' });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function fitToSize(
  image: Drawable,
  options: ConvertOptions,
  initialWidth: number,
  initialHeight: number,
  finalize: (blob: Blob) => Promise<Blob>,
): Promise<{ canvas: OffscreenCanvas; blob: Blob; quality: number; width: number; height: number }> {
  let width = initialWidth;
  let height = initialHeight;
  const targetBytes = options.maxBytes;
  const lossy = options.format === 'jpeg' || options.format === 'webp' || options.format === 'avif';
  for (let scalePass = 0; scalePass < 100; scalePass += 1) {
    const canvas = draw(image, width, height, options.background);
    if (!targetBytes) {
      const blob = await finalize(await encode(canvas, options.format, options.quality / 100));
      return { canvas, blob, quality: options.quality / 100, width, height };
    }

    if (lossy) {
      let low = 0.01;
      let high = options.quality / 100;
      let best: { blob: Blob; quality: number } | undefined;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const quality = (low + high) / 2;
        const blob = await finalize(await encode(canvas, options.format, quality));
        if (blob.size <= targetBytes) {
          best = { blob, quality };
          low = quality;
        } else {
          high = quality;
        }
      }
      if (best) return { canvas, ...best, width, height };
    } else {
      const blob = await finalize(await encode(canvas, options.format, 1));
      if (blob.size <= targetBytes) return { canvas, blob, quality: 1, width, height };
    }

    width = Math.max(1, Math.floor(width * 0.86));
    height = Math.max(1, Math.floor(height * 0.86));
    if (width === 1 && height === 1) {
      const finalCanvas = draw(image, width, height, options.background);
      const blob = await finalize(await encode(finalCanvas, options.format, lossy ? 0.01 : 1));
      if (blob.size <= targetBytes) {
        return { canvas: finalCanvas, blob, quality: lossy ? 0.01 : 1, width, height };
      }
      throw new Error(`Could not fit under ${Math.ceil(targetBytes / 1024)} KB, even at minimum dimensions.`);
    }
  }
  throw new Error('The requested file-size limit could not be reached.');
}

async function preserveMetadata(file: File, blob: Blob, policy: ConvertOptions['metadataPolicy']): Promise<Blob> {
  if (policy === 'strip-all' || (!file.type.includes('jpeg') && !/\.jpe?g$/i.test(file.name)) || blob.type !== 'image/jpeg') return blob;
  const original = `data:image/jpeg;base64,${bytesToBase64(new Uint8Array(await file.arrayBuffer()))}`;
  const output = `data:image/jpeg;base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`;
  const metadata = piexif.load(original);
  if (policy === 'strip-gps') metadata.GPS = {};
  if (metadata['0th']) metadata['0th'][piexif.ImageIFD.Orientation] = 1;
  const result = piexif.insert(piexif.dump(metadata), output);
  const encoded = result.split(',')[1];
  const binary = atob(encoded);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new Blob([bytes], { type: 'image/jpeg' });
}

function perceptualHash(canvas: OffscreenCanvas): string {
  const sample = new OffscreenCanvas(32, 32);
  const sampleContext = sample.getContext('2d');
  if (!sampleContext) throw new Error('Could not create an image preview.');
  sampleContext.drawImage(canvas, 0, 0, 32, 32);
  const pixels = sampleContext.getImageData(0, 0, 32, 32).data;
  const gray = new Float64Array(1024);
  for (let i = 0; i < gray.length; i += 1) {
    const offset = i * 4;
    gray[i] = 0.299 * pixels[offset]! + 0.587 * pixels[offset + 1]! + 0.114 * pixels[offset + 2]!;
  }

  const coefficients: number[] = [];
  for (let v = 0; v < 8; v += 1) {
    for (let u = 0; u < 8; u += 1) {
      let sum = 0;
      for (let y = 0; y < 32; y += 1) {
        for (let x = 0; x < 32; x += 1) {
          sum += gray[y * 32 + x]! *
            Math.cos(((2 * x + 1) * u * Math.PI) / 64) *
            Math.cos(((2 * y + 1) * v * Math.PI) / 64);
        }
      }
      coefficients.push(sum);
    }
  }
  const sorted = coefficients.slice(1).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  return coefficients.reduce((hash, value) => {
    return (hash << 1n) | (value > median ? 1n : 0n);
  }, 0n).toString(16).padStart(16, '0');
}

async function inspect(file: File): Promise<ImageInspection> {
  const image = await decode(file);
  try {
    const { width, height } = getSize(image);
    const thumbnailScale = Math.min(1, 480 / Math.max(width, height));
    const thumbnail = draw(image, Math.max(1, Math.round(width * thumbnailScale)), Math.max(1, Math.round(height * thumbnailScale)), null);
    const preview = await thumbnail.convertToBlob({ type: 'image/jpeg', quality: 0.78 });
    const hashScale = Math.min(1, 256 / Math.max(width, height));
    const hash = perceptualHash(draw(image, Math.max(1, Math.round(width * hashScale)), Math.max(1, Math.round(height * hashScale)), null));
    return { width, height, thumbnail: preview, hash };
  } finally {
    if (image instanceof ImageBitmap) image.close();
  }
}

async function convert(file: File, options: ConvertOptions): Promise<ConvertResult> {
  const image = await decode(file);
  try {
    const original = getSize(image);
    const requestedScale = options.maxWidth ? options.maxWidth / original.width : 1;
    const iconScale = options.format === 'ico' ? 256 / Math.max(original.width, original.height) : 1;
    const initialScale = Math.min(1, requestedScale, iconScale);
    const width = Math.max(1, Math.round(original.width * initialScale));
    const height = Math.max(1, Math.round(original.height * initialScale));
    const finalize = async (encoded: Blob) => {
      const container = options.format === 'ico'
        ? toIco(new Uint8Array(await encoded.arrayBuffer()))
        : encoded;
      return preserveMetadata(file, container, options.metadataPolicy);
    };
    const fitted = await fitToSize(image, options, width, height, finalize);
    const blob = fitted.blob;
    if (options.maxBytes && blob.size > options.maxBytes) {
      throw new Error('The final output, including metadata or the ICO container, exceeds the selected size limit.');
    }
    const base = file.name.replace(/\.[^.]+$/, '');
    const extension = options.format === 'jpeg' ? 'jpg' : options.format;
    return {
      blob,
      width: fitted.width,
      height: fitted.height,
      outputName: `${base}.${extension}`,
      quality: Math.round(fitted.quality * 100),
      originalBytes: file.size,
    };
  } finally {
    if (image instanceof ImageBitmap) image.close();
  }
}

Comlink.expose({ inspect, convert } satisfies ImageWorker);
