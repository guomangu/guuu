# Ingesting local media

`ingest-media.py` prepares a local media library for the Peergos Media Center. It runs on the user's workstation, reads the source file, and writes a new organized copy under a destination directory that the user selects. It does not publish, deploy, or synchronize files to Peergos.

## Requirements

- Python 3 (the CLI is implemented with the Python standard library; there are no Python package dependencies).
- `ffmpeg` and `ffprobe` installed locally and available on `PATH` for video conversion, stream inspection, and subtitle extraction. The script does not install these tools.
- A TMDb API key only when retrieving film or TV metadata and artwork. Set `TMDB_API_KEY` in the current shell or in a private environment manager. Do not put a real key in this repository, a command line argument, a checked-in `.env` file, or logs. For metadata-only runs without TMDb, use `--no-tmdb`.

Check that the local media tools are installed before starting:

```sh
python3 --version
ffmpeg -version
ffprobe -version
```

## Examples

Choose an output path that is separate from the source library and that you own. The examples below use `/srv/media-staging`; replace it with a directory on your computer. The final CLI accepts an explicit `--output-dir` and refuses to replace existing destinations.

Prepare a film with TMDb metadata and artwork:

```sh
# Load TMDB_API_KEY from a private environment manager before running this command.
python3 ingest-media.py video \
  --input '/path/to/source.mkv' \
  --output-dir '/srv/media-staging' \
  --kind movie \
  --title 'Inception' \
  --year 2010 \
  --language fr-FR
```

Do not paste a real key into shell history. Use a private environment manager or prompt-based secret store to populate `TMDB_API_KEY` for the process.

Prepare one TV episode:

```sh
python3 ingest-media.py video \
  --input '/path/to/episode.mkv' \
  --output-dir '/srv/media-staging' \
  --kind tv \
  --title 'Severance' \
  --season 1 \
  --episode 1 \
  --language fr-FR
```

Stage an audiobook without querying TMDb:

```sh
python3 ingest-media.py stage \
  --input '/path/to/book.m4b' \
  --output-dir '/srv/media-staging' \
  --category audiobooks \
  --title 'Example audiobook' \
  --artist 'Example author' \
  --year 2024
```

To copy embedded chapter markers from an M4B into the adjacent `metadata.json` sidecar, opt in explicitly:

```sh
python3 ingest-media.py stage \
  --input '/path/to/book.m4b' \
  --output-dir '/srv/media-staging' \
  --category audiobooks \
  --title 'Example audiobook' \
  --author 'Example author' \
  --extract-chapters
```

`--extract-chapters` is accepted only for `stage --category audiobooks` with a `.m4b` input. It requires `ffprobe`; the command uses the existing cgroup, CPU, wall-clock and host-memory limits, and caps ffprobe output. At most 100 chapters are written, with titles limited to 200 characters and unique, ordered start times. Invalid individual entries are ignored with a warning. A missing chapter list still stages the audiobook normally and omits the `chapters` field. Corrupt ffprobe JSON or more than 100 embedded chapter entries fail before the destination file or sidecar is created. The source remains untouched, and this option does not transcode or upload the audiobook.

## Stage a multi-track music album

Run one `stage --category music` command per track, using the same artist and album values. The source file is copied into `Musique/<artist>/<album>/`; staging does not decode or transcode it. `--track-title` sets the track's display title and defaults to the source filename without its extension. Optional track and disc numbers are stored with that entry.

```sh
python3 ingest-media.py stage \
  --input '/path/to/01-first-track.mp3' \
  --output-dir '/srv/media-staging' \
  --category music \
  --artist 'Example Artist' \
  --album 'Example Album' \
  --track-title 'First Track' \
  --track-number 1 \
  --disc-number 1

python3 ingest-media.py stage \
  --input '/path/to/02-second-track.mp3' \
  --output-dir '/srv/media-staging' \
  --category music \
  --artist 'Example Artist' \
  --album 'Example Album' \
  --track-title 'Second Track' \
  --track-number 2 \
  --disc-number 1
```

The album sidecar keeps shared album metadata and a `tracks` array containing up to 1,000 per-file entries (`audioFile`, `title`, and optional `trackNumber`/`discNumber`). Its root `audioFile` remains the first track for older consumers. The Media Center uses a matching entry's track title and otherwise falls back to the filename. A legacy single-track sidecar is accepted and upgraded when a later track is staged.

Staging refuses an existing audio destination, a track already named in the sidecar, an artist/album mismatch, a malformed sidecar or sidecar for another media type. These checks occur before copying. The audio file and sidecar update use temporary files and atomic replacement; if the sidecar cannot be committed, only the newly copied track is removed and prior metadata is retained. The source file is never edited. These commands do not call TMDb, Peergos or another network service.

Inspect the command's help output in the checked-out project before scripting it; it lists the accepted categories and flags for the installed revision.

## Safe workflow

1. Keep the original media in its existing library and make sure there is enough free space for a second copy and any temporary conversion output.
2. Select an explicit output directory. Review the generated paths and metadata before using the files elsewhere.
3. If a destination already exists, stop and choose another output directory or resolve it manually. The CLI must not overwrite an existing item or delete/alter the source.
4. For Peergos, first confirm a local Peergos mount is available and that the destination is the intended directory. Run ingestion to a staging directory, review the result, then copy/synchronize the completed files yourself using your normal Peergos client. The CLI does not know Peergos mount paths, does not call Peergos APIs, and does not trigger a sync or publication.
5. Keep `TMDB_API_KEY` private. It is the TMDb v3 API key and is sent as the `api_key` query parameter to the official TMDb API; the CLI must never print or persist the key, request URL, or raw HTTP exception. Its errors should expose only safe status information. TMDb's Bearer authorization uses a separate Read Access Token, which this CLI does not use. Disable lookup with `--no-tmdb` when no metadata service is needed.

## Video handling

The tool uses `ffprobe` to inspect stream codecs, then selects the supported ffmpeg operation: remux H.264/AAC without re-encoding, copy supported H.264 video while converting AC3/EAC3/DTS audio to AAC, or convert HEVC/AV1 video to H.264 with AAC audio. MP4 output uses `-movflags +faststart`; SRT subtitle streams can be exported as WebVTT. These operations need the relevant codecs to be present in the local ffmpeg build. Unsupported or malformed input should fail with an error and leave source files untouched.

Audio, audiobooks, and comics are staged as local copies with metadata; they are not transcoded by this video workflow. Embedded M4B chapters are only extracted when `--extract-chapters` is supplied. The tool does not upload content or contact Peergos.

## Resource ceilings

The video pipeline reads its resource settings from the root `.env` and applies them to every `ffprobe` and `ffmpeg` child. The default profile uses one CPU thread, a 1.5 GiB cgroup memory ceiling, no swap, a two-hour wall-clock timeout, and bounded input/output sizes. `MEDIA_FFMPEG_THREADS` can be raised to two; the code rejects values above that hard limit. A per-user nonblocking lock refuses a second simultaneous media child, so separate CLI invocations cannot stack their FFmpeg memory budgets.

On Linux, FFmpeg is launched in a `systemd-run --user --scope` with cgroup v2 `MemoryMax`, `MemorySwapMax=0`, and `CPUQuota`. A small in-scope helper checks `memory.max`, `memory.swap.max`, and `cpu.max` before it replaces itself with FFmpeg. `RLIMIT_AS` is only a secondary virtual-address-space guard; the cgroup `MemoryMax` is the resident-memory ceiling. Timeout handling stops the entire scope and confirms it is inactive before another media task can start. Captured probe output and diagnostics are read with fixed memory bounds. If user systemd/cgroup v2 cannot enforce the requested limits, the video process is refused instead of launched without a memory cap.

## TMDb attribution and API use

TMDb requires applications using its API or images to identify TMDb as the source, display the notice “This product uses the TMDB API but is not endorsed or certified by TMDB.” in an About/Credits section, and use an approved, unmodified TMDB logo. See the [official TMDb API FAQ](https://developer.themoviedb.org/docs/faq), [image URL documentation](https://developer.themoviedb.org/docs/image-basics), and [TMDb logos and attribution page](https://www.themoviedb.org/about/logos-attribution).

This CLI is terminal-only. `python3 ingest-media.py --about` prints the required notice and official TMDb links; it does not display or bundle a logo. If ingested TMDb metadata or images are presented in a GUI, media catalogue, or other application, obtain an approved logo from TMDb's official logos page and display it unmodified in that application's About/Credits section. Keep it visually secondary to the product's own identity and display the exact notice alongside it. No logo asset is bundled here, and logo placement or display in a runtime UI has not been tested.

TMDb API access and image downloads require internet access and an accepted TMDb API key. Unit tests use mocked responses; they do not prove live API availability, image rights for a specific use, or a successful lookup. Review TMDb's current terms and your use case before redistributing generated artwork or metadata.

## Runtime limitations

The pipeline is a local preparation tool. Conversion time, supported codecs, file permissions, available disk space, and mount behavior depend on the workstation. The current bounded FFmpeg runner requires Linux with a cgroup v2 user manager; other platforms can still use non-video staging features, but video processing fails closed until an equivalent OS resource guard is provided. Tests use synthetic inputs and mocked `ffmpeg`, `ffprobe`, and HTTP; no real media, live TMDb request, Peergos mount, or sync is part of the automated validation.

## Credits

This product uses the TMDB API but is not endorsed or certified by TMDB. A GUI or media catalogue that presents TMDb data or images must also display an approved, unmodified TMDb logo in its About/Credits section, secondary to the product identity. Obtain the logo from the [official TMDb logos and attribution page](https://www.themoviedb.org/about/logos-attribution). The terminal CLI prints this link with `--about`; it does not render the logo.
