#!/usr/bin/env python3
"""Generate small synthetic Media Center migration fixtures in a new directory."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import wave


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write_wav(path, frequency, title):
    # Integer arithmetic keeps the waveform independent of floating-point libraries.
    rate = 22050
    samples = bytearray()
    for index in range(rate * 2):
        phase = (index * frequency) % rate
        sample = 12000 - abs(phase * 48000 // rate - 24000)
        samples.extend(struct.pack("<h", sample))
    with wave.open(str(path), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframes(samples)
    # Add a standard RIFF INFO list after the PCM data.
    info = bytearray(b"INFO")
    for tag, value in ((b"INAM", title), (b"IART", "GUUU Fixture"), (b"IPRD", "Album Test")):
        data = value.encode("ascii") + b"\0"
        info.extend(tag + struct.pack("<I", len(data)) + data)
        if len(data) % 2:
            info.append(0)
    content = bytearray(path.read_bytes())
    content.extend(b"LIST" + struct.pack("<I", len(info)) + info)
    struct.pack_into("<I", content, 4, len(content) - 8)
    path.write_bytes(content)


def video_encoder(ffmpeg):
    try:
        result = subprocess.run([ffmpeg, "-hide_banner", "-encoders"], stdin=subprocess.DEVNULL,
                                capture_output=True, check=True, timeout=15)
    except (OSError, subprocess.SubprocessError) as error:
        raise RuntimeError("Impossible de vérifier les encodeurs vidéo.") from error
    return "libx264" if b" libx264 " in result.stdout else "mpeg4"


def write_video(ffmpeg, encoder, path, frequency, title):
    video_options = (["-c:v", "libx264", "-preset", "veryfast", "-crf", "26"]
                     if encoder == "libx264" else ["-c:v", "mpeg4", "-q:v", "5"])
    command = [
        ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-filter_threads", "1",
        "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=12",
        "-f", "lavfi", "-i", f"sine=frequency={frequency}:sample_rate=44100",
        "-t", "2", "-map_metadata", "-1", "-metadata", f"title={title}",
        *video_options, "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "64k", "-threads", "1",
        "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
        "-movflags", "+faststart", "-y", str(path),
    ]
    try:
        subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, check=True, timeout=45)
    except (OSError, subprocess.SubprocessError) as error:
        raise RuntimeError("La génération vidéo synthétique a échoué.") from error


def generate(output, video=True):
    output = Path(output)
    ffmpeg = shutil.which("ffmpeg") if video else None
    encoder = video_encoder(ffmpeg) if ffmpeg else None
    # Exclusive creation protects existing directories and files.
    output.mkdir(parents=False, exist_ok=False)
    try:
        media = output / "media"
        music = media / "Musique" / "Album-Test"
        music.mkdir(parents=True)
        for number, frequency in ((1, 220), (2, 330)):
            write_wav(music / f"Signal-{number:02}.wav", frequency, f"Signal {number:02}")
        records = [{
            "id": "fixture-musique:Album-Test/Signal-01.wav",
            "grantId": "fixture-musique", "relativePath": "Album-Test/Signal-01.wav",
            "mediaPath": "Album-Test/Signal-01.wav", "type": "music",
            "title": "Signal 01", "artist": "GUUU Fixture", "album": "Album Test",
            "trackNumber": 1,
        }, {
            "id": "fixture-musique:Album-Test/Signal-02.wav",
            "grantId": "fixture-musique", "relativePath": "Album-Test/Signal-02.wav",
            "mediaPath": "Album-Test/Signal-02.wav", "type": "music",
            "title": "Signal 02", "artist": "GUUU Fixture", "album": "Album Test",
            "trackNumber": 2,
        }]
        grants = ["fixture-musique"]
        if ffmpeg:
            films = media / "Films"
            episodes = media / "Series" / "Station" / "S01"
            films.mkdir(parents=True)
            episodes.mkdir(parents=True)
            write_video(ffmpeg, encoder, films / "Planete-01.mp4", 440, "Planete 01")
            write_video(ffmpeg, encoder, episodes / "Station.S01E01.mp4", 550, "Station 01")
            grants.extend(["fixture-films", "fixture-series"])
            records.extend([{
                "id": "fixture-films:Planete-01.mp4", "grantId": "fixture-films",
                "relativePath": "Planete-01.mp4", "mediaPath": "Planete-01.mp4",
                "type": "movie", "title": "Planete 01",
            }, {
                "id": "fixture-series:Station", "grantId": "fixture-series",
                "relativePath": "Station", "folderPath": "Station", "type": "series",
                "title": "Station", "children": [{
                    "id": "fixture-series:Station/S01/Station.S01E01.mp4",
                    "grantId": "fixture-series", "relativePath": "Station/S01/Station.S01E01.mp4",
                    "mediaPath": "Station/S01/Station.S01E01.mp4", "type": "episode",
                    "title": "Station 01", "seasonNumber": 1, "episodeNumber": 1,
                }],
            }])
        favorite = records[0]["id"]
        catalog = {"grantIds": grants, "scannedAt": 1735689600000, "items": records,
                   "favorites": [favorite], "lastOpened": {favorite: 1735689600000}}
        (output / "legacy-catalog.json").write_text(
            json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        paths = sorted(path for path in output.rglob("*") if path.is_file())
        sums = "".join(f"{digest(path)}  {path.relative_to(output).as_posix()}\n" for path in paths)
        (output / "SHA256SUMS").write_text(sums, encoding="utf-8")
        return sums, encoder
    except BaseException:
        shutil.rmtree(output)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="New directory in an existing parent")
    parser.add_argument("--no-video", action="store_true", help="Generate WAV and catalogue only")
    args = parser.parse_args()
    try:
        sums, encoder = generate(args.output, video=not args.no_video)
    except (OSError, RuntimeError) as error:
        print(f"Échec de génération ({type(error).__name__}).", file=sys.stderr)
        return 1
    print(sums, end="")
    if not encoder:
        print("Vidéos omises, ffmpeg absent ou désactivé.", file=sys.stderr)
    elif encoder == "mpeg4":
        print("Encodeur H.264 absent. La lecture MPEG-4 dépend du navigateur.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
