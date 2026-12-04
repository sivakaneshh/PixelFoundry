# Contributing

Thanks for helping improve PixelFoundry.

## Development setup

1. Install Node.js 20.19+ or 22.12+ and npm.
2. Fork and clone the repository.
3. Install dependencies and start the development server:

   ```sh
   npm install
   npm run dev
   ```

4. Before opening a pull request, run:

   ```sh
   npm run build
   ```

## Pull requests

- Keep changes focused and explain the user-visible behavior they change.
- Include reproduction steps for bug fixes and screenshots for UI changes when useful.
- Test browser-dependent features in the browsers you claim to support.
- Do not commit generated output, credentials, private images, or downloaded model weights.
- Preserve the local-processing privacy guarantee. Do not add code that uploads image contents or metadata.
- Update documentation when changing setup, supported formats, privacy behavior, or browser requirements.

By submitting a contribution, you agree that it may be distributed under the project license. Third-party dependencies and model files remain under their respective licenses.

## Reporting issues

Use the GitHub issue templates for bugs and feature requests. Do not include private images or sensitive metadata in a public issue. Report security issues privately using [SECURITY.md](./SECURITY.md).
