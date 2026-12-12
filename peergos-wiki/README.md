# Peergos Wiki

Standalone Markdown folder navigator and text editor. It lists `.md`/`.markdown` files under an active grant and displays a safe text preview that does not interpret raw HTML. The preview supports headings, unordered and ordered lists (preserving the first ordered-list number), `*emphasis*`, `**strong**`, inline code, fenced code blocks, blockquotes, and `[links](https://example.com)` using absolute `http://` or `https://` URLs. Emphasis delimiters use asterisks only; underscore emphasis is not supported. Safe links open in a new tab with `noopener noreferrer`.

This is a deliberately small Markdown subset, not a full CommonMark renderer. Raw HTML and image syntax remain visible as text: the preview does not create HTML from source or load images. Malformed or unfinished Markdown remains visible instead of removing its source. For responsiveness, one preview render processes at most 100,000 source characters and indicates when the preview is truncated; the editor and saved note retain the complete source.

Folder editing starts read-only. **Autoriser l’écriture…** explicitly opens Peergos' persistent grant picker with `write=true`; the app checks the returned `write` flag before sending a `PUT`. A note opened from its own Peergos file context can be edited with `EDIT_CHOSEN_FILE`. **Enregistrer sous…** uses the documented Peergos save dialog.

The app does not use a CDN, external Markdown renderer, CalDAV/WebDAV route or collaboration API. A real server is required to validate picker consent and edits.
