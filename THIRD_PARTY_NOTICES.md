# Third-party notices

PixelFoundry uses third-party packages listed in `package.json` and `package-lock.json`. Those packages retain their own copyright and license terms; the MIT license for PixelFoundry does not replace them. The license text shipped with each installed package is available under `node_modules/<package>/` after `npm install`.

Notable runtime dependencies include:

| Package | License | Notes |
| --- | --- | --- |
| `@huggingface/transformers` | Apache-2.0 | Runtime for optional local background removal. |
| `comlink` | Apache-2.0 | Worker communication. |
| `exifr` | MIT | EXIF inspection. |
| `fflate` | MIT | ZIP generation. |
| `libheif-js` | LGPL-3.0 | HEIC/HEIF decoder; its browser bundle is included in production builds. Preserve its license and comply with the LGPL when redistributing builds. |
| `lucide-react` | ISC | User interface icons. |
| `piexifjs` | MIT | JPEG EXIF handling. |
| `react`, `react-dom` | MIT | UI framework. |
| `utif` | MIT | TIFF decoding. |

Build tooling also includes Vite, TypeScript, Tailwind CSS, and their transitive dependencies. Consult the license files in the exact dependency versions in `package-lock.json` when redistributing.

The optional background-removal model (`Xenova/modnet`) is downloaded separately at runtime and is not covered by PixelFoundry's MIT license. Review the model card and its license/usage terms before using or redistributing model files or model outputs.
