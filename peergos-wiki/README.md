# Peergos Wiki

Standalone Markdown folder navigator and text editor. It lists `.md`/`.markdown` files under an active grant and displays a safe text preview that never interprets raw HTML. The preview formats headings, bullet lists and blockquotes; it is not a full CommonMark renderer.

Folder editing starts read-only. **Autoriser l’écriture…** explicitly opens Peergos' persistent grant picker with `write=true`; the app checks the returned `write` flag before sending a `PUT`. A note opened from its own Peergos file context can be edited with `EDIT_CHOSEN_FILE`. **Enregistrer sous…** uses the documented Peergos save dialog.

The app does not use a CDN, external Markdown renderer, CalDAV/WebDAV route or collaboration API. A real server is required to validate picker consent and edits.
