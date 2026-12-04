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

## Get started

These steps download PixelFoundry to your computer and run it locally. You do not need to upload your images or set up a server.

### 1. Install the prerequisites

- Install [Git](https://git-scm.com/downloads) so you can download the project.
- Install [Node.js](https://nodejs.org/en/download), version 20.19 or newer in the 20.x line, or 22.12 or newer in the 22.x line. npm is included with Node.js.
- Use a modern browser such as Chrome, Edge, or Firefox.

To check that Git, Node.js, and npm are installed, open a terminal (PowerShell on Windows, or Terminal on macOS/Linux) and run:

```sh
git --version
node --version
npm --version
```

If a command is not recognized, install or reinstall the corresponding prerequisite, then close and reopen the terminal.

### 2. Clone the project

In the terminal, go to the folder where you want to keep the project, then run:

```sh
git clone https://github.com/sivakaneshh/PixelFoundry.git
cd PixelFoundry
```

If GitHub asks you to sign in or says you do not have access, make sure you are signed in with an account that can access this repository.

### 3. Install project dependencies

Run this from inside the `PixelFoundry` folder:

```sh
npm install
```

npm downloads the libraries PixelFoundry needs into a local `node_modules` folder. You only need to do this the first time, or after project dependencies change.

### 4. Start PixelFoundry

```sh
npm run dev
```

Keep the terminal open while using the app. Vite prints a local address, usually `http://localhost:5173/`; open that address in your browser. To stop the development server, focus the terminal and press `Ctrl+C`.

The development server is for local use. Browser features such as service workers and folder access require `localhost` or HTTPS.

## Production build

To check and build the project for deployment:

```sh
npm run build
```

The production files are written to `dist/`. To preview that build on your computer:

```sh
npm run preview
```

Open the local address printed in the terminal. To publish the app, deploy the contents of `dist/` to a static HTTPS host. There is no application backend or image-upload endpoint.

## Privacy and external assets

- Image decoding, conversion, hashing, EXIF inspection, and ZIP creation run locally in the browser.
- Optional background removal loads its Transformers.js runtime and model on first use. Model files are downloaded from the model host and cached by the runtime; the selected image is processed locally and is not sent to that host.
- Static hosting necessarily serves the app's HTML, JavaScript, and assets. PixelFoundry itself does not send image files to the host.
- Folder watch polls the selected source directory every three seconds and requires a separate output directory.

## Open-source licensing

Original PixelFoundry source code is licensed under the MIT License; see [LICENSE](./LICENSE). Third-party libraries, their bundled code, and downloaded AI model weights are not relicensed by that grant. See [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) and each dependency's license and model card for applicable terms.

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, checks, and pull request guidance. Please report security issues privately as described in [SECURITY.md](./SECURITY.md).
