# PixelFoundry

Private, client-side image conversion and optimization. PixelFoundry processes image contents in your browser and does not upload them to an application server.

## Features

- Add images by drag-and-drop, file picker, folder picker, or clipboard paste.
- Convert JPEG, PNG, WebP, AVIF (browser-dependent), GIF, BMP, SVG, HEIC/HEIF, TIFF, and ICO inputs to JPEG, PNG, WebP, AVIF, or ICO.
- Batch conversion in browser workers, configurable quality and resizing, and a maximum output-size target.
- Perceptual duplicate badges, before/after comparison, batch ZIP download, and direct folder saving where supported.
- JPEG EXIF controls: strip GPS (default), keep EXIF for JPEG-to-JPEG, or strip all metadata. Other conversions are re-encoded without EXIF.
- Optional on-device background removal and responsive image bundles with a `<picture>` HTML snippet.
- Installable PWA app shell with offline shell caching.

## Requirements

- Node.js 20.19+ or 22.12+ and npm.
- A modern browser with Web Workers, `OffscreenCanvas`, and `createImageBitmap`.
- HTTPS or `localhost` for service workers and browser folder access.

Folder selection, direct folder saving, and live folder watch depend on the browser's File System Access API. AVIF encoding and WebGPU also vary by browser/device. The app detects AVIF encoding support; use WebP or JPEG if it is unavailable.

## Run locally

```sh
npm install
npm run dev
```

Create and preview a production build:

```sh
npm run build
npm run preview
```

The production files are written to `dist/`. Deploy that directory to any static HTTPS host. There is no application backend or image-upload endpoint.

## Privacy and external assets

- Image decoding, conversion, hashing, EXIF inspection, and ZIP creation run locally in the browser.
- Optional background removal loads its Transformers.js runtime and model on first use. Model files are downloaded from the model host and cached by the runtime; the selected image is processed locally and is not sent to that host.
- Static hosting necessarily serves the app's HTML, JavaScript, and assets. PixelFoundry itself does not send image files to the host.
- Folder watch polls the selected source directory every three seconds and requires a separate output directory.

## Open-source licensing

Original PixelFoundry source code is licensed under the MIT License; see [LICENSE](./LICENSE). Third-party libraries, their bundled code, and downloaded AI model weights are not relicensed by that grant. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and each dependency's license and model card for applicable terms.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, checks, and pull request guidance. Please report security issues privately as described in [SECURITY.md](./SECURITY.md).
