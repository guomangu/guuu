# Peergos Comic Reader

Standalone CBZ/ZIP reader using the local `assets/vendor/jszip.min.js` bundle. Vendor provenance, version, license choice, transitive notices and SHA-256 are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). The app reads an archive chosen in Peergos' documented file picker or supplied through the documented `?path=` file context and stores page progress in app-private `comics-progress.json`.

Reading modes are single page, two-page spread and continuous vertical scroll; the reading direction can be set LTR/RTL. Page names are naturally sorted. For memory safety the app accepts archives up to 150 MiB compressed, 500 MiB estimated uncompressed image data and 2,000 pages. It supports JPG/JPEG, PNG, WebP and GIF images. Very large archives may still exceed a browser's practical memory limit.

This is a local archive reader, not a DRM reader. Actual Peergos file reads, archive limits in target browsers, private-data persistence and CSP behavior need runtime testing on a Peergos instance.

Continuous mode keeps lightweight slots for all pages but inflates image data only near the reader viewport. `IntersectionObserver` watches the scroll container with a 120 px vertical margin; at most two decompressions run concurrently and at most three image resources are resident. Object URLs are revoked when a page leaves the window and when the mode/archive changes or the page is hidden. Scroll tracking measures only observed candidates. If `IntersectionObserver` is unavailable, the reader switches to simple-page mode with a clear message; it never falls back to inflating every page.

Progress writes capture the archive path and page before network waits and serialize their read-merge-write operations. Only HTTP 404 means the private progress file is not initialized. Network, HTTP, invalid JSON, or invalid-shape errors fail closed and do not send a replacement PUT.

These bounds limit active decompressions and image object URLs; they do not cap the browser's decoded memory for a high-resolution image. The compressed archive buffer still has a 150 MiB limit, all page slots remain in the DOM, and the 500 MiB estimate does not guarantee every archive fits a device's available memory. Actual Peergos reads, limits, and private-data persistence still require runtime testing on an authenticated instance.
