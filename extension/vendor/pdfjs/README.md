# PDF.js (vendored)

Mozilla PDF.js, used by `reader.html` to draw PDF pages and their selectable text layer.

- Package: `pdfjs-dist` 6.5.438 from the npm registry (https://www.npmjs.com/package/pdfjs-dist),
  tarball SHA-256 `7461aefcd27c4ef0dd76f9ca5760f09466eb6b3f934432670c12132e7b3d6faa`. Downloaded 2026-12-27.
- License: Apache-2.0 (`LICENSE`). Font and decoder licenses sit next to those files.

## What is here, and why

| Files | From the package | Why |
| --- | --- | --- |
| `pdf.min.mjs`, `pdf.worker.min.mjs` | `legacy/build/` | The legacy build polyfills newer APIs (for example `URL.parse`, Chrome 126+) so it runs on Chrome 116+, the extension's minimum |
| `cmaps/` | `cmaps/` | Character maps: needed to read the text of PDFs with CJK and other CID fonts |
| `standard_fonts/` | `standard_fonts/` | Fonts for PDFs that use the 14 standard fonts without embedding them |
| `wasm/*_nowasm_fallback.js` | `wasm/` | JBIG2 and JPEG 2000 image decoders in plain JavaScript: the extension's script policy allows no wasm, so the reader sets `useWasm: false` |

Left out: source maps, the modern build, the viewer components (`web/`), the scripting sandbox, the wasm binaries and ICC profiles.

## Updating

```
npm pack pdfjs-dist@<version>
tar -xzf pdfjs-dist-<version>.tgz
```

Copy the files in the table above from `package/` over these, update the version and checksum here and in
`docs/ARCHITECTURE.md`, then run `node tools/e2e/run.mjs`. If the text layer looks misplaced, compare the
`.textLayer` rules in `reader.css` with `package/web/pdf_viewer.css`.
