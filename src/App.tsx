import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine, ArrowLeftRight, Check, ChevronDown, Clipboard, FileImage, FolderOpen,
  ImagePlus, LoaderCircle, LockKeyhole, Maximize2, Minus, Plus, ScanLine, ShieldCheck,
  Sparkles, Trash2, Upload, WandSparkles, X, Zap,
} from 'lucide-react';
import * as Comlink from 'comlink';
import { parse as parseExif } from 'exifr';
import { Zip, ZipPassThrough } from 'fflate';
import type { Remote } from 'comlink';
import type { ConvertOptions, ImageFormat, ImageItem, ImageWorker, MetadataPolicy } from './types';

type DirectoryHandle = {
  name: string;
  kind: 'directory' | 'file';
  values(): AsyncIterable<DirectoryHandle>;
  getFile(): Promise<File>;
  isSameEntry?(other: DirectoryHandle): Promise<boolean>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{
    createWritable(): Promise<{ write(data: Blob): Promise<void>; close(): Promise<void> }>;
  }>;
};

type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { mode?: 'read' | 'readwrite' }) => Promise<DirectoryHandle>;
};

type BackgroundRemover = (image: Blob) => Promise<Array<{ data: Uint8Array | Uint8ClampedArray; width: number; height: number; channels: number }>>;
let backgroundRemoverPromise: Promise<BackgroundRemover> | null = null;

const formats: Array<{ value: ImageFormat; label: string }> = [
  { value: 'webp', label: 'WebP' },
  { value: 'avif', label: 'AVIF' },
  { value: 'jpeg', label: 'JPEG' },
  { value: 'png', label: 'PNG' },
  { value: 'ico', label: 'ICO' },
];

const prettyBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const extensionOf = (name: string) => name.split('.').pop()?.toLowerCase() ?? '';
const isImageFile = (file: File) =>
  file.type.startsWith('image/') || ['heic', 'heif', 'tif', 'tiff', 'ico'].includes(extensionOf(file.name));

async function rasterizeSvg(file: File): Promise<File> {
  const parsedSvg = new DOMParser().parseFromString(await file.text(), 'image/svg+xml');
  if (parsedSvg.querySelector('parsererror') || parsedSvg.documentElement.localName !== 'svg') {
    throw new Error('This SVG file is not valid XML.');
  }
  parsedSvg.querySelectorAll('script, foreignObject, style').forEach((node) => node.remove());
  parsedSvg.querySelectorAll('*').forEach((element) => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      const externalUrl = /url\(\s*(['"]?)(?!#|data:image\/)[^)]*\)/i.test(value);
      if (name.startsWith('on') || name === 'style' || name === 'srcset' || externalUrl) element.removeAttribute(attribute.name);
      else if ((name === 'href' || name.endsWith(':href') || name === 'src') &&
        !value.startsWith('#') && !value.startsWith('data:image/')) element.removeAttribute(attribute.name);
    }
  });
  const serialized = new XMLSerializer().serializeToString(parsedSvg.documentElement);
  const safeUrl = URL.createObjectURL(new Blob([serialized], { type: 'image/svg+xml' }));
  try {
    const image = new Image();
    image.src = safeUrl;
    await image.decode();
    const scale = Math.min(1, 8192 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create an SVG preview canvas.');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('Could not rasterize this SVG image.'));
    }, 'image/png'));
    return new File([blob], file.name, { type: 'image/png', lastModified: file.lastModified });
  } finally {
    URL.revokeObjectURL(safeUrl);
  }
}

function hashDistance(left: string, right: string): number {
  let value = BigInt(`0x${left}`) ^ BigInt(`0x${right}`);
  let count = 0;
  while (value) {
    count += Number(value & 1n);
    value >>= 1n;
  }
  return count;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function makeZip(files: Array<{ name: string; blob: Blob }>): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    const zip = new Zip((error, chunk, final) => {
      if (error) {
        reject(error);
        return;
      }
      chunks.push(chunk);
      if (final) resolve(new Blob(chunks, { type: 'application/zip' }));
    });

    void (async () => {
      try {
        for (const file of files) {
          const entry = new ZipPassThrough(file.name);
          zip.add(entry);
          const reader = file.blob.stream().getReader();
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            entry.push(value);
          }
          entry.push(new Uint8Array(0), true);
        }
        zip.end();
      } catch (error) {
        reject(error);
      }
    })();
  });
}

async function writeFile(directory: DirectoryHandle, name: string, blob: Blob) {
  const handle = await directory.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  await writer.write(blob);
  await writer.close();
}

async function scanDirectory(directory: DirectoryHandle, prefix = '', excluded?: DirectoryHandle): Promise<Array<{ file: File; path: string }>> {
  const found: Array<{ file: File; path: string }> = [];
  for await (const entry of directory.values()) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === 'directory') {
      if (excluded && await entry.isSameEntry?.(excluded)) continue;
      found.push(...await scanDirectory(entry, path, excluded));
    }
    else {
      const file = await entry.getFile();
      if (isImageFile(file)) found.push({ file, path });
    }
  }
  return found;
}

function App() {
  const [items, setItems] = useState<ImageItem[]>([]);
  const [format, setFormat] = useState<ImageFormat>('webp');
  const [quality, setQuality] = useState(82);
  const [maxWidth, setMaxWidth] = useState('');
  const [fitSize, setFitSize] = useState(false);
  const [maxKb, setMaxKb] = useState('500');
  const [fillBackground, setFillBackground] = useState(false);
  const [background, setBackground] = useState('#ffffff');
  const [metadataPolicy, setMetadataPolicy] = useState<MetadataPolicy>('strip-gps');
  const [aiIds, setAiIds] = useState<Set<string>>(new Set());
  const [aiState, setAiState] = useState<'idle' | 'loading' | 'ready'>('idle');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [activePreview, setActivePreview] = useState<ImageItem | null>(null);
  const [split, setSplit] = useState(50);
  const [avifSupported, setAvifSupported] = useState(true);
  const [watching, setWatching] = useState(false);
  const [watchMessage, setWatchMessage] = useState('');
  const [zipUrl, setZipUrl] = useState('');
  const [zipName, setZipName] = useState('');
  const [pictureSnippet, setPictureSnippet] = useState('');
  const [notice, setNotice] = useState('');
  const workers = useRef<Worker[]>([]);
  const clients = useRef<Array<Remote<ImageWorker>>>([]);
  const workerIndex = useRef(0);
  const itemsRef = useRef<ImageItem[]>([]);
  const watchTimer = useRef<number | null>(null);
  const seenWatchFiles = useRef<Set<string>>(new Set());
  const watchLock = useRef(false);
  const sourceFolder = useRef<DirectoryHandle | null>(null);
  const outputFolder = useRef<DirectoryHandle | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const concurrency = Math.max(1, Math.min(navigator.hardwareConcurrency || 4, 8));
    workers.current = Array.from({ length: concurrency }, () =>
      new Worker(new URL('./image.worker.ts', import.meta.url), { type: 'module' }));
    clients.current = workers.current.map((worker) => Comlink.wrap<ImageWorker>(worker));
    if (typeof OffscreenCanvas === 'undefined') {
      setAvifSupported(false);
    } else {
      const canvas = new OffscreenCanvas(1, 1);
      void canvas.convertToBlob({ type: 'image/avif' })
        .then((blob) => setAvifSupported(blob.type === 'image/avif'))
        .catch(() => setAvifSupported(false));
    }
    return () => {
      workers.current.forEach((worker) => worker.terminate());
      itemsRef.current.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
      });
    };
  }, []);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(() => () => {
    if (watchTimer.current !== null) window.clearInterval(watchTimer.current);
  }, []);

  useEffect(() => () => {
    if (zipUrl) URL.revokeObjectURL(zipUrl);
  }, [zipUrl]);

  const selectedItems = useMemo(() => items.filter((item) => item.selected), [items]);
  const duplicateIds = useMemo(() => {
    const duplicateMap = new Map<string, { exact: boolean; similar: boolean }>();
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!;
      for (let earlier = 0; earlier < index; earlier += 1) {
        const candidate = items[earlier]!;
        if (item.exactHash && item.exactHash === candidate.exactHash) {
          duplicateMap.set(item.id, { exact: true, similar: false });
          break;
        }
        if (item.hash && candidate.hash && hashDistance(item.hash, candidate.hash) <= 5) {
          duplicateMap.set(item.id, { exact: false, similar: true });
          break;
        }
      }
    }
    return duplicateMap;
  }, [items]);

  const useWorker = useCallback(async <T,>(operation: (client: Remote<ImageWorker>) => Promise<T>): Promise<T> => {
    const pool = clients.current;
    if (!pool.length) throw new Error('Image workers are not ready. Refresh the page and try again.');
    const client = pool[workerIndex.current % pool.length]!;
    workerIndex.current += 1;
    return operation(client);
  }, []);

  const addFiles = useCallback(async (incoming: FileList | File[]): Promise<ImageItem[]> => {
    const accepted = Array.from(incoming).filter(isImageFile);
    if (!accepted.length) {
      setNotice('No supported images found. Try JPEG, PNG, WebP, AVIF, GIF, BMP, SVG, HEIC, TIFF, or ICO.');
      return [];
    }
    setNotice('');
    const prepared = await Promise.all(accepted.map(async (file): Promise<ImageItem> => {
      const id = crypto.randomUUID();
      try {
        const processingFile = extensionOf(file.name) === 'svg' ? await rasterizeSvg(file) : file;
        const inspection = await useWorker((worker) => worker.inspect(processingFile));
        let exactHash = '';
        try {
          const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
          exactHash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        } catch {
          exactHash = '';
        }
        let gpsStatus: boolean | null = null;
        try {
          const metadata = await parseExif(file, ['GPSLatitude', 'GPSLongitude']);
          gpsStatus = Boolean(metadata?.GPSLatitude || metadata?.GPSLongitude);
        } catch {
          gpsStatus = null;
        }
        return {
          id, file, processingFile, previewUrl: URL.createObjectURL(inspection.thumbnail), hash: inspection.hash,
          exactHash, width: inspection.width, height: inspection.height, gpsStatus,
          selected: true, status: 'ready',
        };
      } catch (error) {
        return {
          id, file, previewUrl: '', hash: '', exactHash: '', width: 0, height: 0,
          selected: true, status: 'error', error: error instanceof Error ? error.message : 'Could not read this image.',
        };
      }
    }));
    setItems((current) => [...current, ...prepared]);
    return prepared;
  }, [useWorker]);

  useEffect(() => {
    const handlePaste = (event: ClipboardEvent) => {
      const files = event.clipboardData?.files;
      if (files?.length) void addFiles(files);
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [addFiles]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const buildOptions = useCallback((item: ImageItem, width = maxWidth): ConvertOptions => ({
    format: item.formatOverride ?? format,
    quality,
    maxWidth: width ? Math.max(1, Number(width)) : null,
    background: fillBackground ? background : null,
    maxBytes: fitSize ? Math.max(1, Number(maxKb)) * 1024 : null,
    metadataPolicy,
  }), [background, fillBackground, fitSize, format, maxKb, maxWidth, metadataPolicy, quality]);

  const convertItems = useCallback(async (ids: string[], directFolder?: DirectoryHandle, providedItems?: ImageItem[]) => {
    const requested = providedItems ?? items.filter((item) => ids.includes(item.id));
    if (!requested.length) return;
    setBusy(true);
    setNotice('');
    setItems((current) => current.map((item) => {
      if (!ids.includes(item.id)) return item;
      if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
      return { ...item, status: 'converting', error: undefined, result: undefined, outputUrl: undefined };
    }));

    const queue = [...requested];
    const run = async (client: Remote<ImageWorker>) => {
      while (queue.length) {
        const item = queue.shift();
        if (!item) return;
        try {
          let source = item.processingFile ?? item.file;
          if (aiIds.has(item.id)) source = await removeBackground(source);
          const converted = await client.convert(source, buildOptions(item));
          if (directFolder) {
            await writeFile(directFolder, converted.outputName, converted.blob);
            setItems((current) => current.map((entry) => {
              if (entry.id !== item.id) return entry;
              if (entry.outputUrl) URL.revokeObjectURL(entry.outputUrl);
              return { ...entry, status: 'done', result: undefined, outputUrl: undefined };
            }));
          } else {
            const outputUrl = URL.createObjectURL(converted.blob);
            setItems((current) => current.map((entry) => {
              if (entry.id !== item.id) return entry;
              if (entry.outputUrl) URL.revokeObjectURL(entry.outputUrl);
              return { ...entry, status: 'done', result: converted, outputUrl };
            }));
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Conversion failed.';
          setItems((current) => current.map((entry) => entry.id === item.id
            ? { ...entry, status: 'error', error: message } : entry));
        }
      }
    };

    try {
      await Promise.all(clients.current.map((client) => run(client)));
    } finally {
      setBusy(false);
    }
  }, [aiIds, buildOptions, items]);

  const removeBackground = useCallback(async (file: File): Promise<File> => {
    setAiState('loading');
    if (!backgroundRemoverPromise) {
      backgroundRemoverPromise = (async () => {
        const { pipeline } = await import('@huggingface/transformers');
        const useWebGpu = Boolean((navigator as Navigator & { gpu?: unknown }).gpu);
        try {
          const remover = await pipeline<'background-removal'>('background-removal', 'Xenova/modnet', { device: useWebGpu ? 'webgpu' : 'wasm' });
          return (image: Blob) => remover(image);
        } catch (error) {
          if (!useWebGpu) throw error;
          const remover = await pipeline<'background-removal'>('background-removal', 'Xenova/modnet', { device: 'wasm' });
          return (image: Blob) => remover(image);
        }
      })();
    }
    try {
      const remover = await backgroundRemoverPromise;
      setAiState('ready');
      const output = await remover(file);
      const image = output[0];
      if (!image) throw new Error('The local background model returned no image.');
      const { data, width, height, channels } = image;
      if (channels < 1 || channels > 4 || data.length !== width * height * channels) {
        throw new Error('The local background model returned an unsupported image format.');
      }
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let pixel = 0; pixel < width * height; pixel += 1) {
      const source = pixel * channels;
      const target = pixel * 4;
      rgba[target] = channels >= 3 ? data[source]! : 255;
      rgba[target + 1] = channels >= 3 ? data[source + 1]! : 255;
      rgba[target + 2] = channels >= 3 ? data[source + 2]! : 255;
      rgba[target + 3] = channels === 4 ? data[source + 3]! : channels === 1 ? data[source]! : 255;
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not create an image for background removal.');
    context.putImageData(new ImageData(rgba, width, height), 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error('Could not export the background-removed image.'));
    }, 'image/png'));
    return new File([blob], file.name.replace(/\.[^.]+$/, '.png'), { type: 'image/png' });
    } catch (error) {
      setAiState('idle');
      backgroundRemoverPromise = null;
      throw error;
    }
  }, []);

  const onDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void addFiles(event.dataTransfer.files);
  }, [addFiles]);

  const toggleDuplicates = () => {
    setItems((current) => {
      const first: ImageItem[] = [];
      return current.map((item) => {
      if (!item.hash) return item;
      const duplicate = first.some((candidate) =>
        (item.exactHash && item.exactHash === candidate.exactHash) ||
        (candidate.hash && hashDistance(candidate.hash, item.hash) <= 5));
      if (!duplicate) first.push(item);
      return duplicate ? { ...item, selected: false } : item;
      });
    });
  };

  const clearAll = () => {
    items.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
    });
    if (zipUrl) URL.revokeObjectURL(zipUrl);
    setZipUrl('');
    setItems([]);
    setAiIds(new Set());
    setPictureSnippet('');
    setNotice('');
  };

  const downloadItem = (item: ImageItem) => {
    if (!item.result) return;
    download(item.result.blob, item.result.outputName);
    if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
    setItems((current) => current.map((entry) => entry.id === item.id
      ? { ...entry, result: undefined, outputUrl: undefined, status: 'ready' } : entry));
  };

  const downloadAll = async () => {
    const ready = selectedItems.filter((item) => item.result);
    if (!ready.length) {
      setNotice('Convert selected images before downloading the batch.');
      return;
    }
    setBusy(true);
    try {
      const archive = await makeZip(ready.map((item) => ({ name: item.result!.outputName, blob: item.result!.blob })));
      download(archive, 'pixelfoundry-images.zip');
      setItems((current) => current.map((item) => {
        if (!ready.some((entry) => entry.id === item.id)) return item;
        if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
        return { ...item, result: undefined, outputUrl: undefined, status: 'ready' };
      }));
      setNotice(`Downloaded ${ready.length} optimized image${ready.length === 1 ? '' : 's'} as a ZIP.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not package this batch.');
    } finally {
      setBusy(false);
    }
  };

  const saveToFolder = async () => {
    const picker = window as PickerWindow;
    if (!picker.showDirectoryPicker) {
      setNotice('Direct folder saving is not available in this browser. Download the files instead.');
      return;
    }
    const ready = selectedItems.filter((item) => item.result);
    if (!ready.length) {
      setNotice('Convert selected images before saving them.');
      return;
    }
    try {
      const folder = await picker.showDirectoryPicker({ mode: 'readwrite' });
      for (const item of ready) await writeFile(folder, item.result!.outputName, item.result!.blob);
      setItems((current) => current.map((item) => {
        if (!ready.some((entry) => entry.id === item.id)) return item;
        if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
        return { ...item, result: undefined, outputUrl: undefined, status: 'ready' };
      }));
      setNotice(`Saved ${ready.length} file${ready.length === 1 ? '' : 's'} to ${folder.name}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save to that folder.');
    }
  };

  const startWatch = async () => {
    const picker = window as PickerWindow;
    if (!picker.showDirectoryPicker) {
      setWatchMessage('Live folder watch requires a Chromium browser with the File System Access API.');
      return;
    }
    try {
      const source = await picker.showDirectoryPicker({ mode: 'read' });
      const destination = await picker.showDirectoryPicker({ mode: 'readwrite' });
      if (await source.isSameEntry?.(destination)) {
        throw new Error('Choose a different output folder so converted images are not picked up and converted again.');
      }
      sourceFolder.current = source;
      outputFolder.current = destination;
      seenWatchFiles.current.clear();
      setWatching(true);
      setWatchMessage(`Watching ${source.name} → ${destination.name}`);
      const poll = async () => {
        if (watchLock.current || !sourceFolder.current || !outputFolder.current) return;
        watchLock.current = true;
        try {
          const found = await scanDirectory(sourceFolder.current, '', outputFolder.current ?? undefined);
          const fresh = found.filter(({ file, path }) => {
            const key = `${path}:${file.size}:${file.lastModified}`;
            if (seenWatchFiles.current.has(key)) return false;
            seenWatchFiles.current.add(key);
            return true;
          });
          if (fresh.length) {
            const prepared = await addFiles(fresh.map(({ file }) => file));
            const valid = prepared.filter((item) => item.status !== 'error');
            await convertItems(valid.map((item) => item.id), outputFolder.current, valid);
            setWatchMessage(`Watching ${source.name} → ${destination.name} · converted ${fresh.length} new image${fresh.length === 1 ? '' : 's'}`);
          }
        } catch (error) {
          setWatchMessage(error instanceof Error ? error.message : 'Folder watch encountered an error.');
        } finally {
          watchLock.current = false;
        }
      };
      await poll();
      watchTimer.current = window.setInterval(() => void poll(), 3000);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setWatchMessage(error instanceof Error ? error.message : 'Could not start folder watch.');
    }
  };

  const stopWatch = () => {
    if (watchTimer.current !== null) window.clearInterval(watchTimer.current);
    watchTimer.current = null;
    sourceFolder.current = null;
    outputFolder.current = null;
    setWatching(false);
    setWatchMessage('Folder watch stopped.');
  };

  const makeResponsiveBundle = async () => {
    const image = selectedItems[0];
    if (!image) {
      setNotice('Select one image to create a responsive bundle.');
      return;
    }
    setBusy(true);
    setNotice('Building nine responsive image variants locally…');
    try {
      const variants: Array<{ name: string; blob: Blob; format: ImageFormat; width: number }> = [];
      const supportedFormats: ImageFormat[] = avifSupported ? ['avif', 'webp', 'jpeg'] : ['webp', 'jpeg'];
      for (const width of [480, 1080, 1920]) {
        const results = await Promise.all(supportedFormats.map((variantFormat) =>
          useWorker((worker) => worker.convert(image.processingFile ?? image.file, {
            format: variantFormat, quality: variantFormat === 'jpeg' ? 85 : 80,
            maxWidth: width, background: null, maxBytes: null, metadataPolicy: 'strip-all',
          }))));
        for (const result of results) {
          const suffix = result.outputName.split('.').pop();
          variants.push({
            name: `${image.file.name.replace(/\.[^.]+$/, '')}-${width}.${suffix}`,
            blob: result.blob,
            format: result.outputName.endsWith('.jpg') ? 'jpeg' : result.outputName.endsWith('.avif') ? 'avif' : 'webp',
            width: result.width,
          });
        }
      }
      const archive = await makeZip(variants);
      if (zipUrl) URL.revokeObjectURL(zipUrl);
      setZipUrl(URL.createObjectURL(archive));
      setZipName('responsive-picture-bundle.zip');
      const sources = supportedFormats.filter((variantFormat) => variantFormat !== 'jpeg').map((variantFormat) => {
        const mime = `image/${variantFormat}`;
        const srcset = variants.filter((variant) => variant.format === variantFormat)
          .filter((variant, index, values) => values.findIndex((candidate) => candidate.width === variant.width) === index)
          .map((variant) => `/${variant.name} ${variant.width}w`)
          .join(', ');
        return `  <source type="${mime}" srcset="${srcset}">`;
      }).join('\n');
      const jpegSrcset = variants.filter((variant) => variant.format === 'jpeg')
        .filter((variant, index, values) => values.findIndex((candidate) => candidate.width === variant.width) === index)
        .map((variant) => `/${variant.name} ${variant.width}w`)
        .join(', ');
      setPictureSnippet(`<picture>\n${sources}\n  <img src="/${image.file.name.replace(/\.[^.]+$/, '')}-1080.jpg" srcset="${jpegSrcset}" alt="" loading="lazy">\n</picture>`);
      setNotice(avifSupported
        ? 'Responsive bundle ready: AVIF, WebP, and JPEG at 480, 1080, and 1920px.'
        : 'AVIF encoding is not supported here; the bundle contains WebP and JPEG at all three widths.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not create the responsive bundle.');
    } finally {
      setBusy(false);
    }
  };

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(pictureSnippet);
      setNotice('Responsive <picture> snippet copied.');
    } catch {
      setNotice('Clipboard access is unavailable. Select and copy the snippet manually.');
    }
  };

  const toggleAi = (id: string) => setAiIds((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <div className="app-shell" onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
      onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false); }} onDrop={onDrop}>
      <header className="topbar">
        <a className="brand" href="#" aria-label="PixelFoundry home">
          <span className="brand-mark"><ScanLine size={19} /></span>
          <span>pixel<span className="brand-light">foundry</span></span>
        </a>
        <div className="top-actions">
          <div className="privacy-badge"><span className="live-dot" /> 100% LOCAL <span className="badge-divider" /> ZERO SERVER UPLOADS</div>
          <button className={`watch-button ${watching ? 'watching' : ''}`} onClick={watching ? stopWatch : () => void startWatch()}>
            <span className="watch-dot" /> {watching ? 'Watching folder' : 'Watch a folder'}
          </button>
        </div>
      </header>

      <main className="main-content">
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow"><span className="eyebrow-line" /> YOUR IMAGES. YOUR DEVICE.</div>
            <h1>Image work,<br /><span>without the upload.</span></h1>
            <p>Convert, compress, and optimize your images in one private workspace. Files never leave your browser.</p>
            <div className="hero-proof"><span><ShieldCheck size={15} /> Private by design</span><i /><span><Zap size={15} /> Batch-ready</span><i /><span><LockKeyhole size={14} /> No account needed</span></div>
          </div>
          <div className="hero-graphic" aria-hidden="true">
            <div className="graphic-orbit orbit-one" /><div className="graphic-orbit orbit-two" />
            <div className="graphic-glow" /><div className="graphic-image"><ScanLine size={54} strokeWidth={1.2} /></div>
            <div className="float-chip chip-a"><span className="chip-square lime" /> LOCAL ONLY</div>
            <div className="float-chip chip-b"><Zap size={14} /> −68% SIZE</div>
            <span className="sparkle sparkle-a">✳</span><span className="sparkle sparkle-b">✳</span>
          </div>
        </section>

        <section className="workspace">
          <div className="section-heading">
            <div><div className="section-kicker">01 <span>·</span> WORKSPACE</div><h2>Make it lighter.</h2></div>
            <div className="ready-status"><span className="status-dot" /> READY WHEN YOU ARE</div>
          </div>

          <div className="workspace-grid">
            <div className="left-column">
              <div className={`dropzone ${dragging ? 'is-dragging' : ''} ${items.length ? 'has-items' : ''}`}
                onDragEnter={() => setDragging(true)}>
                <input ref={fileInput} className="sr-only" type="file" multiple
                  accept="image/*,.heic,.heif,.tif,.tiff,.ico" onChange={(event) => {
                    if (event.target.files) void addFiles(event.target.files);
                    event.target.value = '';
                  }} />
                <input ref={directoryInput} className="sr-only" type="file" multiple
                  {...{ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>}
                  onChange={(event) => {
                    if (event.target.files) void addFiles(event.target.files);
                    event.target.value = '';
                  }} />
                <div className="upload-icon"><Upload size={19} /></div>
                <div className="drop-copy"><strong>Drop your images here</strong><span>or pick a few to get started</span></div>
                <div className="drop-actions">
                  <button className="button button-primary" onClick={() => fileInput.current?.click()}><ImagePlus size={16} /> Choose images</button>
                  <button className="button button-outline" onClick={() => directoryInput.current?.click()}><FolderOpen size={16} /> Choose folder</button>
                </div>
                <div className="supported-formats">JPEG <b>·</b> PNG <b>·</b> WEBP <b>·</b> AVIF <b>·</b> GIF <b>·</b> BMP <b>·</b> SVG <b>·</b> HEIC <b>·</b> TIFF</div>
                <div className="drop-foot"><Clipboard size={13} /> Paste from clipboard with <kbd>⌘</kbd><kbd>V</kbd> or <kbd>Ctrl</kbd><kbd>V</kbd></div>
              </div>

              {watchMessage && <div className={`watch-message ${watching ? 'watch-message-live' : ''}`}><span className="watch-dot" /> {watchMessage}</div>}

              <div className="feature-ribbon">
                <div><span className="ribbon-icon"><ShieldCheck size={16} /></span><span><b>Private by default</b><small>Never leaves your device</small></span></div>
                <i />
                <div><span className="ribbon-icon purple"><Sparkles size={16} /></span><span><b>Smart compression</b><small>Quality meets file size</small></span></div>
                <i />
                <div><span className="ribbon-icon blue"><Zap size={16} /></span><span><b>One tidy bundle</b><small>Download as a ZIP</small></span></div>
              </div>
            </div>

            <aside className="settings-card">
              <div className="settings-title"><div><div className="section-kicker">02 <span>·</span> OUTPUT</div><h3>Fine-tune</h3></div><span className="settings-icon"><ScanLine size={17} /></span></div>
              <label className="field-label" htmlFor="format">Output format</label>
              <div className="select-wrap"><select id="format" value={format} onChange={(event) => setFormat(event.target.value as ImageFormat)}>
                {formats.map((item) => <option key={item.value} value={item.value}>{item.label}{item.value === 'avif' && !avifSupported ? ' · unsupported' : ''}</option>)}
              </select><ChevronDown size={15} /></div>
              {!avifSupported && format === 'avif' && <p className="field-hint warning">AVIF encoding is not available in this browser.</p>}

              <div className="quality-heading"><label className="field-label" htmlFor="quality">Quality</label><span className="quality-value">{quality}<small>%</small></span></div>
              <input id="quality" className="range-input" type="range" min="1" max="100" value={quality}
                style={{ '--range-progress': `${quality}%` } as React.CSSProperties}
                onChange={(event) => setQuality(Number(event.target.value))} />
              <div className="range-notes"><span>Smaller file</span><span>Sharper detail</span></div>

              <label className="toggle-row">
                <span className="toggle-text"><b>Fit under a file size</b><small>Optimize to a maximum size</small></span>
                <input type="checkbox" checked={fitSize} onChange={(event) => setFitSize(event.target.checked)} /><span className="toggle-ui" />
              </label>
              {fitSize && <div className="inline-input"><input aria-label="Maximum output size in kilobytes" type="number" min="1" value={maxKb}
                onChange={(event) => setMaxKb(event.target.value)} /><span>KB max</span></div>}

              <div className="compact-row">
                <label className="field-label" htmlFor="max-width">Resize width</label>
                <div className="number-input"><input id="max-width" type="number" min="1" placeholder="Original size"
                  value={maxWidth} onChange={(event) => setMaxWidth(event.target.value)} /><span>px</span></div>
              </div>

              <div className="field-label metadata-label">Metadata privacy</div>
              <div className="select-wrap"><select value={metadataPolicy} onChange={(event) => setMetadataPolicy(event.target.value as MetadataPolicy)}>
                <option value="strip-gps">Strip GPS only · default (JPEG)</option>
                <option value="keep">Keep EXIF · JPEG to JPEG</option>
                <option value="strip-all">Strip all metadata</option>
              </select><ChevronDown size={15} /></div>
              {metadataPolicy === 'keep' && <p className="field-hint">EXIF is kept for JPEG → JPEG only. Other conversions re-encode metadata-free.</p>}
              {metadataPolicy === 'strip-gps' && <p className="field-hint">For JPEG → JPEG, non-GPS EXIF is preserved. Other formats are re-encoded without metadata.</p>}

              <label className="toggle-row background-row">
                <span className="toggle-text"><b>Fill transparent areas</b><small>Choose a background color</small></span>
                <input type="checkbox" checked={fillBackground} onChange={(event) => setFillBackground(event.target.checked)} /><span className="toggle-ui" />
              </label>
              {fillBackground && <div className="color-row"><input type="color" value={background} onChange={(event) => setBackground(event.target.value)} /><span>{background.toUpperCase()}</span></div>}

              <div className="settings-bottom"><span><LockKeyhole size={13} /> Settings apply to selected images</span><button onClick={() => {
                setFormat('webp'); setQuality(82); setMaxWidth(''); setFitSize(false); setMaxKb('500');
                setFillBackground(false); setMetadataPolicy('strip-gps');
              }}>Reset</button></div>
            </aside>
          </div>
        </section>

        <section className="batch-section">
          <div className="batch-heading">
            <div><div className="section-kicker">03 <span>·</span> YOUR BATCH</div><h2>Your images <span className="count-pill">{items.length}</span></h2></div>
            {items.length > 0 && <div className="batch-actions">
              <button className="text-button" onClick={toggleDuplicates}><Minus size={14} /> Deselect duplicates</button>
              <button className="text-button" onClick={() => setItems((current) => current.map((item) => ({ ...item, selected: true })))}><Check size={14} /> Select all</button>
              <button className="text-button danger-text" onClick={clearAll}><Trash2 size={14} /> Clear</button>
            </div>}
          </div>

          {items.length === 0 ? <div className="empty-batch"><div className="empty-art"><FileImage size={26} /></div><div><b>Your batch is waiting</b><span>Add images to see their sizes, spot duplicates, and convert them together.</span></div></div> :
            <div className="image-grid">
              {items.map((item) => {
                const duplicate = duplicateIds.get(item.id);
                return <article className={`image-card ${item.selected ? '' : 'is-unselected'}`} key={item.id}>
                  <div className="preview-wrap">
                    {item.previewUrl ? <img src={item.previewUrl} alt={item.file.name} /> : <div className="preview-error"><FileImage size={24} /></div>}
                    <label className="select-check" aria-label={`Select ${item.file.name}`}><input type="checkbox" checked={item.selected}
                      onChange={(event) => setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, selected: event.target.checked } : entry))} /><span><Check size={12} /></span></label>
                    {duplicate && <span className={`duplicate-tag ${duplicate.exact ? 'exact' : ''}`}>{duplicate.exact ? 'Exact duplicate' : 'Similar'}</span>}
                    {item.gpsStatus && <span className="gps-tag"><LockKeyhole size={10} /> GPS</span>}
                    {item.result && item.outputUrl && <button className="preview-action" title="Compare before and after" onClick={() => { setActivePreview(item); setSplit(50); }}><ArrowLeftRight size={14} /></button>}
                  </div>
                  <div className="card-details">
                    <div className="file-name" title={item.file.name}>{item.file.name}</div>
                    <div className="file-meta"><span>{item.width ? `${item.width} × ${item.height}` : prettyBytes(item.file.size)}</span><span>{prettyBytes(item.file.size)}</span></div>
                    <div className="card-controls">
                      <select aria-label={`Format for ${item.file.name}`} value={item.formatOverride ?? format}
                        onChange={(event) => setItems((current) => current.map((entry) => entry.id === item.id
                          ? { ...entry, formatOverride: event.target.value as ImageFormat } : entry))}>
                        {formats.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      </select>
                      <label className="ai-toggle" title="Remove background locally"><input type="checkbox" checked={aiIds.has(item.id)}
                        onChange={() => toggleAi(item.id)} /><WandSparkles size={14} /> BG</label>
                    </div>
                    {item.status === 'converting' && <div className="card-state"><LoaderCircle size={13} className="spin" /> Converting on device</div>}
                    {item.status === 'error' && <div className="card-state error-state" title={item.error}><X size={13} /> {item.error}</div>}
                    {item.result && <div className="result-row"><span>{prettyBytes(item.result.blob.size)} · {item.result.quality}%</span><span className={item.result.blob.size < item.file.size ? 'saved' : ''}>
                      {item.file.size ? `${Math.max(0, Math.round((1 - item.result.blob.size / item.file.size) * 100))}% smaller` : 'Ready'}
                    </span></div>}
                    {item.status === 'done' && !item.result && <div className="card-state done-state"><Check size={13} /> Saved to folder</div>}
                    <div className="card-footer">
                      {item.result ? <button className="card-download" onClick={() => downloadItem(item)}><ArrowDownToLine size={14} /> Download</button>
                        : item.status !== 'converting' && <button className="card-download" onClick={() => void convertItems([item.id])}><Zap size={14} /> {item.status === 'done' ? 'Convert again' : 'Convert'}</button>}
                      {item.result && <button className="icon-button" title="Compare before and after" onClick={() => { setActivePreview(item); setSplit(50); }}><Maximize2 size={14} /></button>}
                    </div>
                  </div>
                </article>;
              })}
            </div>}
        </section>

        <section className="tool-section">
          <div><div className="section-kicker">04 <span>·</span> POWER TOOLS</div><h2>More than a converter.</h2><p>Thoughtful tools, running right here on your device.</p></div>
          <div className="tool-cards">
            <button className="tool-card" onClick={() => setAiIds((current) => {
              const next = new Set(current);
              selectedItems.forEach((item) => next.add(item.id));
              return next;
            })}>
              <span className="tool-icon purple"><Sparkles size={18} /></span><b>Local background removal</b>
              <small>{aiState === 'loading' ? 'Loading the AI model…' : 'Add a local AI pass to selected images.'}</small><span className="tool-link">Mark selected <Plus size={13} /></span>
            </button>
            <button className="tool-card" onClick={() => void makeResponsiveBundle()}>
              <span className="tool-icon blue"><ScanLine size={18} /></span><b>Responsive &lt;picture&gt; bundle</b>
              <small>AVIF when available, plus WebP and JPEG at 480, 1080, and 1920px.</small><span className="tool-link">Build bundle <ArrowDownToLine size={13} /></span>
            </button>
            <button className="tool-card" onClick={() => void downloadAll()}>
              <span className="tool-icon green"><FolderOpen size={18} /></span><b>Batch ZIP</b>
              <small>Package your converted images into one download.</small><span className="tool-link">Download all <ArrowDownToLine size={13} /></span>
            </button>
          </div>
          {zipUrl && <div className="bundle-result"><span><Check size={15} /> {zipName} is ready</span><div>
            <a className="button button-primary" href={zipUrl} download={zipName} onClick={() => {
              window.setTimeout(() => {
                URL.revokeObjectURL(zipUrl);
                setZipUrl('');
              }, 50);
            }}><ArrowDownToLine size={15} /> Download bundle</a>
            {pictureSnippet && <button className="button button-outline" onClick={() => void copySnippet()}><Clipboard size={15} /> Copy &lt;picture&gt; HTML</button>}
          </div></div>}
          {pictureSnippet && <details className="snippet-details"><summary>View generated HTML</summary><pre>{pictureSnippet}</pre></details>}
        </section>

        {selectedItems.length > 0 && <div className="action-bar">
          <div className="action-summary"><span className="action-count">{selectedItems.length}</span><span>image{selectedItems.length === 1 ? '' : 's'} selected</span>
            {aiIds.size > 0 && <span className="ai-note"><Sparkles size={12} /> AI background removal</span>}</div>
          <div className="action-buttons">
            <button className="button button-outline save-folder" onClick={() => void saveToFolder()}><FolderOpen size={16} /> Save to folder</button>
            <button className="button button-outline" onClick={() => void downloadAll()}><ArrowDownToLine size={16} /> Download ZIP</button>
            <button className="button button-primary convert-button" disabled={busy || selectedItems.every((item) => item.status === 'converting')}
              onClick={() => void convertItems(selectedItems.map((item) => item.id))}>
              {busy ? <LoaderCircle size={16} className="spin" /> : <Zap size={16} />} {busy ? 'Working locally…' : 'Convert selected'}
            </button>
          </div>
        </div>}

        {(notice || aiState === 'loading') && <div className="notice" role="status">{aiState === 'loading' && <LoaderCircle size={14} className="spin" />}{notice}</div>}

        <footer className="footer"><div className="footer-brand"><span className="brand-mark small"><ScanLine size={13} /></span> pixel<span>foundry</span></div>
          <span>LOCAL TOOLS FOR YOUR IMAGE WORKFLOW</span><span className="footer-lock"><LockKeyhole size={12} /> Your files stay yours.</span></footer>
      </main>

      {dragging && <div className="drag-overlay"><div><Upload size={27} /><b>Drop to add images</b><span>Files stay on this device</span></div></div>}

      {activePreview && activePreview.result && activePreview.outputUrl && <div className="modal-backdrop" onMouseDown={(event) => {
        if (event.target === event.currentTarget) setActivePreview(null);
      }}>
        <div className="preview-modal">
          <div className="modal-header"><div><span className="section-kicker">BEFORE & AFTER</span><h3>{activePreview.file.name}</h3></div>
            <button className="icon-button modal-close" onClick={() => setActivePreview(null)} aria-label="Close preview"><X size={18} /></button></div>
          <div className="split-preview">
            <img className="split-after" src={activePreview.outputUrl} alt="Converted output" />
            <div className="split-before" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}><img src={activePreview.previewUrl} alt="Original image" /></div>
            <span className="split-label before-label">ORIGINAL</span><span className="split-label after-label">CONVERTED</span>
            <div className="split-line" style={{ left: `${split}%` }}><span><ArrowLeftRight size={14} /></span></div>
          </div>
          <input className="split-range" aria-label="Comparison split position" type="range" min="0" max="100" value={split} onChange={(event) => setSplit(Number(event.target.value))} />
          <div className="modal-footer"><span>{prettyBytes(activePreview.file.size)} <ArrowLeftRight size={12} /> {prettyBytes(activePreview.result.blob.size)}</span>
            <button className="button button-primary" onClick={() => { downloadItem(activePreview); setActivePreview(null); }}><ArrowDownToLine size={15} /> Download result</button></div>
        </div>
      </div>}
    </div>
  );
}

export default App;
