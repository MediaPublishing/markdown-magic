# Markdown Magic document review, 2026-12-12

Local only. MediaPublishing/markdown-magic, base 92d071edb2cbfcc4054a77155e21a0e705c61e85 (0.4.3 review branch, ahead of local main). File references below use that base. Tests use synthetic documents and temporary profiles.

## Flow and findings

- **High, fixed.** After editing a separate paragraph, Milkdown changed `![Red kite](kite.png "Photo")` to `![1.00](kite.png "Photo")` and converted CRLF body lines to LF. See src/renderer/milkdown-editor.ts:57,123 and src/renderer/document-editor.ts:46-49. The transaction and reader now agree on one source string. Preserve descriptions separately from the legacy numeric image scale, preserve CRLF, and restore the original string when the document returns to the starting serialization. The description takes precedence over persisting a new resize ratio on a described image.
- **High, fixed.** src/main/document-assets.ts:24-39 matched code examples and YAML as local assets, causing an ENOENT when duplicating. With matching alt and URL it changed the label and left the destination broken. Parse source positions for Markdown and HTML before copying, keep non-Markdown text verbatim, verify the file size before reading. The existing permission callback still resolves each local path.
- **High, fixed.** src/renderer/ui.ts:3563-3568 supplied relative image paths to src/main/document-ipc.ts:134-143, which only embeds authorized file URLs. Poppler found zero images in the original PDF and one 1x1 image after correction. Text extraction returned the same heading and last paragraph. Resolve relative URLs in an inert template and embed only the matching src attributes in main.
- **Medium, fixed.** src/renderer/ui.ts:3299-3306 and src/renderer/styles.css:471-474 clipped a single long source block (4191 px of content in 890 px). Allow an oversized sheet to grow, including late image loads. Page layout remains an approximation, not print pagination.
- **Medium, feature target.** src/renderer/ui.ts:3194,3272-3275 and src/renderer/source-editor.ts:149 leave footnote documents in source with a disabled formatted switch and raw PDF. Provide read-only rendering from the actual source and a direct route back, with no serializer pass.
- **Medium, open.** src/main/main.ts:467,513 assumes UTF-8. Other encodings have no detection or explicit conversion path. The raw byte check in src/main/files.ts protects normal saves, but a new copy can contain replacement characters. Test an explicit encoding decision before adding other codecs.
- **Medium, open.** src/main/main.ts:271-275,724-732 and src/main/document-ipc.ts:76-81 grant persistent directory-level access, including Home on first run. Keep realpath checks, sender/main-frame validation, context isolation and sandboxing. Consider explicit file-only grants with a migration plan. No permission changes made.

The isolated renderer owns sessions, editor state and the print/preview decision. The preload exposes typed calls, main validates paths, serializes writes and checkpoints changes. src/renderer/ui.ts mixes these decisions with view state. Keep read-only rendering separate from editing. Existing saves use hashes plus mtime and atomic replacement. Copies and moves have separate error paths, so missing assets should fail visibly before replacing the document. No external service or real user profile was tested.

## Checks

No tracked GitHub Actions workflow in this checkout. package.json defines local quality checks. The previous untouched-save test in tests/document-lifecycle.spec.ts:261-276 did not cover an edit or inspect a PDF. Add the focused roundtrip cases to future macOS checks.

Baseline typecheck and 94 tests passed. Both new unit cases failed on the base. The first Electron run exposed a missing embedded PDF image and timed out on teardown. An independent measurement confirmed clipping. After the fix typecheck, renderer and Electron builds, 96 unit tests and both new Electron flows passed. The new flows allow 120 seconds including shutdown. A low-space run failed 13 tests with ENOSPC before a clean rerun with two workers.

Offline npm cache missed a package and registry installation timed out. Used an isolated APFS clone of existing dependencies with Electron 43.4.1, Crepe 7.22.1 and Vite 8.3.5 instead of locked Vite 8.2.2. Three previously transitive parser packages are now declared at existing lock versions. No clean install, full Electron suite, physical print, packaging or release was verified.

## Read-only preview on the feature branch

Based on fix 9d6615cab1746dddc05355bed6bf540ec78d3496. Apply the fix first. Uses micromark-extension-gfm 3.0.0, already locked, as a direct build dependency. This is a local source change only. The release and website remain unchanged.

Acceptance case in tests/document-lifecycle.spec.ts:593 uses a synthetic CRLF article with YAML, a table, emphasis and a footnote. The previous formatted button was disabled for this input. Preview now opens a read-only page. The editor stays mounted. Escape and the footer button return to editing. Switching tabs leaves the temporary preview. Export from preview prints formatted Markdown, while printing from source still prints the literal source. Inline HTML remains escaped, remote images use their alt text in this preview, and custom syntax such as wiki links and formulas has no special rendering.

Verified that preview, PDF and tab switching retained the original bytes and modification time. An intentional heading edit then appeared in both the preview and saved CRLF file. Poppler extracted the heading, emphasis text, table values and footnote without YAML or Markdown markers. Inspected screenshots at 1360×900 and 900×620. The intermediate image filter syntax error was corrected before the final run.

Final typecheck, renderer and main builds, 98 unit tests, three roundtrip Electron flows and eight compatibility flows passed. Compatibility coverage includes JSON, YAML, Markdown references, metadata, visual and source passage selections. No external AI calls. File dialogs used test paths. Remaining checks before integration include npm ci with exact locked tooling on a Mac with adequate free space and the broader app suite. Reconcile the separate uncommitted Vite/undici changes in the primary checkout when integrating. Do not overwrite those manifests.
