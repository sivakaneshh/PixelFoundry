export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'ico';
export type MetadataPolicy = 'strip-gps' | 'keep' | 'strip-all';

export interface ConvertOptions {
  format: ImageFormat;
  quality: number;
  maxWidth: number | null;
  background: string | null;
  maxBytes: number | null;
  metadataPolicy: MetadataPolicy;
}

export interface ImageInspection {
  width: number;
  height: number;
  thumbnail: Blob;
  hash: string;
}

export interface ConvertResult {
  blob: Blob;
  width: number;
  height: number;
  outputName: string;
  quality: number;
  originalBytes: number;
}

export interface ImageWorker {
  inspect(file: File): Promise<ImageInspection>;
  convert(file: File, options: ConvertOptions): Promise<ConvertResult>;
}

export interface ImageItem {
  id: string;
  file: File;
  processingFile?: File;
  previewUrl: string;
  hash: string;
  exactHash: string;
  gpsStatus?: boolean | null;
  width: number;
  height: number;
  selected: boolean;
  status: 'ready' | 'converting' | 'done' | 'error';
  result?: ConvertResult;
  outputUrl?: string;
  error?: string;
  formatOverride?: ImageFormat;
}
