/// <reference types="vite/client" />

declare module 'piexifjs' {
  const piexif: {
    load(data: string): Record<string, Record<string, unknown>>;
    dump(data: Record<string, Record<string, unknown>>): string;
    insert(exif: string, jpeg: string): string;
    ExifIFD: Record<string, number>;
    GPSIFD: Record<string, number>;
    ImageIFD: { Orientation: number };
  };
  export default piexif;
}

declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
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
  const createModule: () => HeifModule | Promise<HeifModule>;
  export default createModule;
}
