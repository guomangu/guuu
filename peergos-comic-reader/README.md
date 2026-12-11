# Peergos Comic Reader

Standalone CBZ/ZIP reader using the local `assets/vendor/jszip.min.js` bundle. Vendor provenance, version, license choice, transitive notices and SHA-256 are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). The app reads an archive chosen in Peergos' documented file picker or supplied through the documented `?path=` file context and stores page progress in app-private `comics-progress.json`.

Reading modes are single page, two-page spread and continuous vertical scroll; the reading direction can be set LTR/RTL. Page names are naturally sorted. For memory safety the app accepts archives up to 150 MiB compressed, 500 MiB estimated uncompressed image data and 2,000 pages. It supports JPG/JPEG, PNG, WebP and GIF images. Very large archives may still exceed a browser's practical memory limit.

This is a local archive reader, not a DRM reader. Actual Peergos file reads, archive limits in target browsers, private-data persistence and CSP behavior need runtime testing on a Peergos instance.
