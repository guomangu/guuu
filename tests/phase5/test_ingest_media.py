"""Mock-only unit coverage for the local media ingestion CLI."""

from __future__ import annotations

import importlib.util
import contextlib
import io
import json
import math
import multiprocessing
import os
import queue
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


PROJECT_ROOT = Path(__file__).resolve().parents[2]
CLI_PATH = PROJECT_ROOT / "ingest-media.py"
SPEC = importlib.util.spec_from_file_location("ingest_media", CLI_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError(f"Could not load CLI module at {CLI_PATH}")
ingest_media = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ingest_media)


class Response:
    def __init__(self, payload: bytes):
        self.payload = payload

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, _limit=-1):
        return self.payload


def _music_stage_process_entry(
    worker_id: int,
    source: str,
    output: str,
    album: str,
    first_lock_acquired,
    release_first_lock,
    second_flock_attempted,
    second_flock_contended,
    second_flock_acquired,
    outcomes,
) -> None:
    """Run one synthetic staging command with observable lock boundaries."""
    real_music_lock = ingest_media._music_stage_lock
    real_flock = ingest_media.fcntl.flock

    def trace_flock(lock_fd, operation):
        if worker_id == 2 and operation & ingest_media.fcntl.LOCK_EX:
            second_flock_attempted.set()
            try:
                real_flock(lock_fd, operation | ingest_media.fcntl.LOCK_NB)
            except BlockingIOError:
                second_flock_contended.set()
                real_flock(lock_fd, operation)
            else:
                second_flock_acquired.set()
                return None
            second_flock_acquired.set()
            return None
        return real_flock(lock_fd, operation)

    @contextlib.contextmanager
    def observed_music_lock(album_dir):
        with real_music_lock(album_dir):
            if worker_id == 1:
                first_lock_acquired.set()
                if not release_first_lock.wait(10):
                    raise TimeoutError("test did not release first music staging lock")
            yield

    ingest_media.fcntl.flock = trace_flock
    ingest_media._music_stage_lock = observed_music_lock
    args = type("Args", (), {
        "input": source,
        "output_dir": output,
        "category": "music",
        "title": album,
        "album": album,
        "artist": "Synthetic Artist",
        "track_title": None,
        "track_number": worker_id + 1,
        "disc_number": 1,
        "year": None,
        "overview": None,
        "extract_chapters": False,
    })()
    try:
        ingest_media.stage_command(args)
        outcomes.put((worker_id, "ok", ""))
    except BaseException as error:
        outcomes.put((worker_id, "error", f"{type(error).__name__}: {error}"))


def _media_lock_process_entry(temporary_directory, acquired, release, outcomes):
    """Acquire the real media flock under a process-local temporary directory."""
    lock_fd = None
    original_gettempdir = tempfile.gettempdir
    tempfile.gettempdir = lambda: temporary_directory
    try:
        lock_fd = ingest_media._media_process_lock()
        acquired.set()
        if not release.wait(10):
            raise TimeoutError("test did not release the media lock")
        ingest_media.fcntl.flock(lock_fd, ingest_media.fcntl.LOCK_UN)
        os.close(lock_fd)
        lock_fd = None
        outcomes.put((os.getpid(), "ok", ""))
    except BaseException as error:
        outcomes.put((os.getpid(), "error", f"{type(error).__name__}: {error}"))
    finally:
        tempfile.gettempdir = original_gettempdir
        if lock_fd is not None:
            try:
                ingest_media.fcntl.flock(lock_fd, ingest_media.fcntl.LOCK_UN)
            finally:
                os.close(lock_fd)


class SafePathTests(unittest.TestCase):
    def test_safe_name_removes_path_components_and_control_chars(self):
        name = ingest_media.safe_name("../Film/../Saison\n01")
        self.assertNotIn("/", name)
        self.assertEqual(1, len(Path(name).parts))
        self.assertNotIn(name, {".", ".."})
        self.assertNotIn("\n", name)

    def test_ensure_destination_keeps_result_under_explicit_root(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            destination = ingest_media.ensure_destination(root, ["../Films"], "../x.mp4")
            self.assertEqual(root.resolve(), destination.parent.parent)
            self.assertTrue(destination.is_relative_to(root.resolve()))

    def test_ensure_destination_rejects_symlink_escape(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "root"
            outside = Path(temporary) / "outside"
            root.mkdir()
            outside.mkdir()
            try:
                (root / "Films").symlink_to(outside, target_is_directory=True)
            except (OSError, NotImplementedError) as error:
                self.skipTest(f"directory symlinks are unavailable: {error}")
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.ensure_destination(root, ["Films", "Movie"], "Movie.mp4")

    def test_year_validation_accepts_boundaries_and_rejects_outside(self):
        self.assertEqual(1800, ingest_media.validate_year(1800))
        self.assertEqual(2200, ingest_media.validate_year(2200))
        for year in (1799, 2201):
            with self.subTest(year=year), self.assertRaises(ingest_media.IngestError):
                ingest_media.validate_year(year)

    def test_atomic_write_creates_new_file_and_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "metadata.json"
            ingest_media.atomic_write(path, b'{"type":"movie"}\n')
            self.assertEqual(b'{"type":"movie"}\n', path.read_bytes())
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.atomic_write(path, b"replacement")
            self.assertEqual(b'{"type":"movie"}\n', path.read_bytes())
            self.assertEqual([path], list(Path(temporary).iterdir()))

    def test_finalize_no_clobber_preserves_existing_destination(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            destination = root / "final.mp4"
            temporary_file = root / ".final.part.mp4"
            destination.write_bytes(b"existing")
            temporary_file.write_bytes(b"new")
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.finalize_no_clobber(temporary_file, destination)
            self.assertEqual(b"existing", destination.read_bytes())


class TmdbTests(unittest.TestCase):
    def test_v3_key_is_query_encoded_and_http_errors_are_redacted(self):
        api_key = "private/key?value"
        seen = {}

        def opener(request, timeout):
            seen["url"] = request.full_url
            seen["timeout"] = timeout
            raise ingest_media.urllib.error.URLError(f"bad URL includes {request.full_url}")

        with self.assertRaises(ingest_media.IngestError) as raised:
            ingest_media.tmdb_request("search/movie", api_key, {"query": "A Film"}, opener=opener)
        self.assertIn("api_key=private%2Fkey%3Fvalue", seen["url"])
        self.assertNotIn(api_key, str(raised.exception))
        self.assertNotIn(seen["url"], str(raised.exception))

    def test_cross_host_redirect_is_blocked_before_second_request_and_redacted(self):
        api_key = "private-cross-origin-key"
        calls = []

        class SimulatedOpener:
            def __init__(self, handler_type):
                self.redirect_handler = handler_type()

            def open(self, request, timeout):
                calls.append(request.full_url)
                redirected = self.redirect_handler.redirect_request(
                    request, None, 302, "Found", {}, "https://evil.example/steal"
                )
                if redirected is None:
                    raise ingest_media.urllib.error.HTTPError(request.full_url, 302, "Redirect blocked", {}, None)
                calls.append(redirected.full_url)
                return Response(b"{}")

        def build_opener(handler_type):
            return SimulatedOpener(handler_type)

        with mock.patch.object(ingest_media.urllib.request, "build_opener", side_effect=build_opener):
            with self.assertRaises(ingest_media.IngestError) as raised:
                ingest_media.tmdb_request("movie/1", api_key)

        self.assertEqual(1, len(calls), "the cross-host redirect must not trigger a second request")
        self.assertIn("api_key=private-cross-origin-key", calls[0])
        self.assertNotIn(api_key, str(raised.exception))
        self.assertNotIn(calls[0], str(raised.exception))

    def test_tmdb_rejects_a_response_whose_final_url_is_cross_host(self):
        class CrossHostResponse(Response):
            def geturl(self):
                return "https://evil.example/redirected"

        api_key = "private-final-url-key"
        request_url = []

        def opener(request, timeout):
            request_url.append(request.full_url)
            return CrossHostResponse(b"{}")

        with self.assertRaises(ingest_media.IngestError) as raised:
            ingest_media.tmdb_request("movie/1", api_key, opener=opener)
        self.assertEqual(1, len(request_url))
        self.assertNotIn(api_key, str(raised.exception))
        self.assertNotIn(request_url[0], str(raised.exception))

    def test_tmdb_image_rejects_a_response_whose_final_url_is_cross_host(self):
        class CrossHostResponse(Response):
            def geturl(self):
                return "https://evil.example/redirected-image"

        request_url = []

        def opener(request, timeout):
            request_url.append(request.full_url)
            return CrossHostResponse(b"image-bytes")

        with self.assertRaises(ingest_media.IngestError) as raised:
            ingest_media.tmdb_image("https://image.tmdb.org/t/p/w500/poster.jpg", opener=opener)
        self.assertEqual(1, len(request_url))
        self.assertNotIn(request_url[0], str(raised.exception))

    def test_metadata_search_detail_images_and_attribution_are_mapped(self):
        calls = []
        payloads = [
            {"results": [{"id": 7, "title": "A Film", "release_date": "2020-03-04"}]},
            {
                "id": 7,
                "title": "A Film",
                "original_title": "A Film Original",
                "release_date": "2020-03-04",
                "overview": "Summary",
                "genres": [{"name": "Drama"}],
                "vote_average": 8.2,
                "runtime": 99,
                "credits": {"cast": [{"name": "Actor"}]},
                "poster_path": "/poster.jpg",
                "backdrop_path": "/backdrop.jpg",
            },
            {"images": {"secure_base_url": "https://image.tmdb.org/t/p/", "poster_sizes": ["w500"], "backdrop_sizes": ["w1280"]}},
        ]

        def request(path, api_key, params=None, *, opener=None):
            calls.append((path, api_key, params or {}))
            return payloads.pop(0)

        with mock.patch.object(ingest_media, "tmdb_request", side_effect=request), mock.patch.object(
            ingest_media, "tmdb_image", side_effect=lambda url, opener=None: url.encode("utf-8")
        ) as image:
            metadata, images = ingest_media.tmdb_metadata("movie", "A Film", 2020, "fr-FR", "key")

        self.assertEqual(1, metadata["schemaVersion"])
        self.assertEqual("movie", metadata["type"])
        self.assertEqual("A Film Original", metadata["originalTitle"])
        self.assertEqual(2020, metadata["year"])
        self.assertEqual("2020-03-04", metadata["releaseDate"])
        self.assertEqual(["Drama"], metadata["genres"])
        self.assertEqual(["Actor"], metadata["cast"])
        self.assertEqual(99, metadata["durationMinutes"])
        self.assertEqual("TMDb", metadata["source"]["provider"])
        self.assertEqual("movie", metadata["source"]["mediaType"])
        self.assertIn("not endorsed or certified by TMDB", ingest_media.TMDB_ATTRIBUTION)
        self.assertEqual({"poster.jpg", "backdrop.jpg"}, set(images))
        self.assertEqual("search/movie", calls[0][0])
        self.assertEqual({"query": "A Film", "language": "fr-FR", "year": "2020"}, calls[0][2])
        image.assert_any_call("https://image.tmdb.org/t/p/w500/poster.jpg", opener=mock.ANY)

    def test_non_tmdb_image_host_is_rejected(self):
        with self.assertRaises(ingest_media.IngestError):
            ingest_media.tmdb_image("https://example.invalid/poster.jpg", opener=mock.Mock())

    def test_about_output_contains_required_notice_and_official_link(self):
        with mock.patch("sys.stdout") as stdout:
            with self.assertRaises(SystemExit) as raised:
                ingest_media.main(["--about"])
        self.assertEqual(0, raised.exception.code)
        self.assertIn("not endorsed or certified by TMDB", stdout.write.call_args.args[0])
        self.assertIn("https://www.themoviedb.org", stdout.write.call_args.args[0])

    def test_api_key_is_not_a_command_line_option(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as raised:
            ingest_media.main(["video", "--api-key", "must-not-be-accepted"])
        self.assertEqual(2, raised.exception.code)


class FfmpegTests(unittest.TestCase):
    def _run_transcode(self, streams):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / "input.mkv"
            source.write_bytes(b"synthetic-media-fixture")
            output = Path(temporary) / "output.mp4"
            calls = []

            def run(argv, **kwargs):
                calls.append((argv, kwargs))
                Path(argv[-1]).write_bytes(b"mock ffmpeg output")
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

            with mock.patch.object(ingest_media, "probe_media", return_value={"streams": streams}), mock.patch.object(
                ingest_media, "run_program", side_effect=run
            ):
                strategy = ingest_media.transcode_video(source, output, ffmpeg="ffmpeg", ffprobe="ffprobe")
            output_bytes = output.read_bytes()
            return strategy, calls, output_bytes

    def test_h264_aac_remuxes_with_copy_and_faststart(self):
        strategy, calls, output_bytes = self._run_transcode([
            {"codec_type": "video", "codec_name": "h264"},
            {"codec_type": "audio", "codec_name": "aac"},
        ])
        argv = calls[0][0]
        self.assertEqual("remux-copy", strategy["strategy"])
        self.assertIn("-c:v", argv)
        self.assertEqual(["-c:v", "copy", "-c:a", "copy"], argv[argv.index("-c:v"):argv.index("-movflags")])
        self.assertIn("+faststart", argv)
        self.assertEqual(b"mock ffmpeg output", output_bytes)

    def test_h264_ac3_copies_video_and_converts_audio_to_aac_stereo(self):
        strategy, calls, _output = self._run_transcode([
            {"codec_type": "video", "codec_name": "h264"},
            {"codec_type": "audio", "codec_name": "ac3"},
        ])
        argv = calls[0][0]
        self.assertEqual("copy-video-aac-audio", strategy["strategy"])
        output_audio_threads = len(argv) - 1 - argv[::-1].index("-threads:a")
        self.assertEqual(["-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-ac", "2"], argv[argv.index("-c:v"):output_audio_threads])
        self.assertEqual("1", argv[output_audio_threads + 1])

    def test_hevc_and_av1_transcode_to_h264_aac(self):
        for codec in ("hevc", "av1"):
            with self.subTest(codec=codec):
                _strategy, calls, _output = self._run_transcode([
                    {"codec_type": "video", "codec_name": codec},
                    {"codec_type": "audio", "codec_name": "dts"},
                ])
                argv = calls[0][0]
                self.assertEqual("libx264", argv[argv.index("-c:v") + 1])
                self.assertEqual("20", argv[argv.index("-crf") + 1])
                self.assertEqual("yuv420p", argv[argv.index("-pix_fmt") + 1])
                self.assertEqual("aac", argv[argv.index("-c:a") + 1])
                self.assertIn("+faststart", argv)

    def test_unknown_codec_fails_before_invoking_ffmpeg(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / "input.mkv"
            source.write_bytes(b"synthetic-media-fixture")
            with mock.patch.object(ingest_media, "probe_media", return_value={"streams": [
                {"codec_type": "video", "codec_name": "mpeg4"}
            ]}), mock.patch.object(ingest_media, "run_program") as run:
                with self.assertRaises(ingest_media.IngestError):
                    ingest_media.transcode_video(source, Path(temporary) / "out.mp4", ffmpeg="ffmpeg", ffprobe="ffprobe")
                run.assert_not_called()

    def test_failed_transcode_removes_temporary_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / "input.mkv"
            source.write_bytes(b"synthetic-media-fixture")
            output = Path(temporary) / "out.mp4"
            with mock.patch.object(ingest_media, "probe_media", return_value={"streams": [
                {"codec_type": "video", "codec_name": "h264"},
                {"codec_type": "audio", "codec_name": "aac"},
            ]}), mock.patch.object(ingest_media, "run_program", side_effect=ingest_media.IngestError("mock ffmpeg failure")):
                with self.assertRaises(ingest_media.IngestError):
                    ingest_media.transcode_video(source, output, ffmpeg="ffmpeg", ffprobe="ffprobe")
            self.assertFalse(output.exists())
            self.assertEqual([source], list(Path(temporary).iterdir()))

    def test_srt_streams_are_exported_as_webvtt_and_other_subtitles_skipped(self):
        with tempfile.TemporaryDirectory() as temporary:
            output_dir = Path(temporary)
            calls = []

            def run(argv, **kwargs):
                calls.append(argv)
                Path(argv[-1]).write_bytes(b"WEBVTT\n")
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

            streams = [
                {"codec_type": "subtitle", "codec_name": "subrip", "index": 2, "tags": {"language": "fr"}},
                {"codec_type": "subtitle", "codec_name": "ass", "index": 3, "tags": {"language": "en"}},
            ]
            with mock.patch.object(ingest_media, "run_program", side_effect=run):
                result = ingest_media.extract_subtitles(Path("input.mkv"), output_dir, streams, "ffmpeg", "und")
            self.assertEqual([{"lang": "fr", "label": "fr", "file": "sub_fr.vtt"}], result)
            self.assertEqual("0:2", calls[0][calls[0].index("-map") + 1])
            self.assertEqual("webvtt", calls[0][calls[0].index("-c:s") + 1])
            self.assertTrue((output_dir / "sub_fr.vtt").exists())

    def test_run_program_uses_limited_runner_and_stops_timed_out_scope(self):
        if os.name != "posix" or ingest_media.fcntl is None:
            self.skipTest("the media process lock uses POSIX flock")

        units = []
        launched_commands = []

        def fake_systemd_command(argv, *, memory_limit_bytes, cpu_quota_percent):
            self.assertEqual(["ffmpeg", "-version"], argv)
            self.assertEqual(256 * 1024**2, memory_limit_bytes)
            self.assertEqual(30, cpu_quota_percent)
            unit = f"synthetic-{len(units) + 1}.scope"
            units.append(unit)
            command = ["synthetic-systemd-run", "--", *argv]
            launched_commands.append(command)
            return command, unit

        class FakeProcess:
            def __init__(self):
                self.stdout = io.BytesIO(b"bounded child\n")
                self.stderr = io.BytesIO(b"")
                self.returncode = 0

            def wait(self, timeout=None):
                return self.returncode

        processes = []

        def fake_process_factory(command, **kwargs):
            self.assertEqual(launched_commands[-1], command)
            self.assertIs(subprocess.PIPE, kwargs["stdout"])
            self.assertIs(subprocess.PIPE, kwargs["stderr"])
            self.assertFalse(kwargs["shell"])
            process = FakeProcess()
            processes.append(process)
            return process

        common_limits = {
            "memory_limit_bytes": 256 * 1024**2,
            "cpu_quota_percent": 30,
            "host_min_available_bytes": 512 * 1024**2,
        }
        with tempfile.TemporaryDirectory() as lock_directory:
            with mock.patch.object(ingest_media.tempfile, "gettempdir", return_value=lock_directory):
                with (
                    mock.patch.object(ingest_media, "_systemd_media_command", side_effect=fake_systemd_command),
                    mock.patch.object(
                        ingest_media.subprocess, "Popen",
                        side_effect=AssertionError("run_program must use the injected fake process"),
                    ),
                    mock.patch.object(ingest_media, "_confirm_systemd_scope_inactive") as confirm_inactive,
                ):
                    completed = ingest_media.run_program(
                        ["ffmpeg", "-version"],
                        timeout=5,
                        _process_factory=fake_process_factory,
                        _headroom_checker=lambda: None,
                        _initial_budget_waiter=lambda quota, **_kwargs: (quota, {0: (1, 1)}),
                        **common_limits,
                    )
                self.assertEqual("bounded child", completed.stdout.strip())
                self.assertEqual(0, completed.returncode)
                self.assertEqual(1, len(units))
                confirm_inactive.assert_called_once_with(units[0])

                with (
                    mock.patch.object(ingest_media, "_systemd_media_command", side_effect=fake_systemd_command),
                    mock.patch.object(
                        ingest_media.subprocess, "Popen",
                        side_effect=AssertionError("run_program must use the injected fake process"),
                    ),
                    mock.patch.object(ingest_media, "_stop_systemd_scope", return_value=False) as stop_scope,
                ):
                    with self.assertRaisesRegex(ingest_media.IngestError, "timed out after 0 seconds"):
                        ingest_media.run_program(
                            ["ffmpeg", "-version"],
                            timeout=0,
                            _process_factory=fake_process_factory,
                            _headroom_checker=lambda: None,
                            _initial_budget_waiter=lambda quota, **_kwargs: (quota, {0: (1, 1)}),
                            **common_limits,
                        )
                self.assertEqual(2, len(units))
                stop_scope.assert_called_once_with(units[1])
                self.assertEqual(2, len(processes))
                self.assertEqual(2, len(launched_commands))

    def test_native_runner_fails_closed_when_systemd_cgroup_runner_is_unavailable(self):
        with tempfile.TemporaryDirectory() as lock_directory:
            with (
                mock.patch.object(ingest_media.tempfile, "gettempdir", return_value=lock_directory),
                mock.patch.object(ingest_media, "read_host_mem_available_bytes", return_value=3 * 1024**3),
                mock.patch.object(ingest_media.shutil, "which", return_value=None),
            ):
                factory = mock.Mock(side_effect=AssertionError("process factory must not run"))
                with self.assertRaisesRegex(ingest_media.IngestError, "systemd-run/systemctl est requis"):
                    ingest_media.run_program(
                        [sys.executable, "-c", "raise SystemExit(99)"],
                        _process_factory=factory,
                        _headroom_checker=lambda: None,
                        _initial_budget_waiter=lambda quota, **_kwargs: (quota, {0: (1, 1)}),
                    )
                factory.assert_not_called()
                self.assertTrue((Path(lock_directory) / f"guuu-ffmpeg-{os.getuid()}.lock").exists())

    def test_media_process_lock_preserves_same_directory_contention(self):
        if os.name != "posix" or ingest_media.fcntl is None:
            self.skipTest("the media process lock uses POSIX flock")

        with tempfile.TemporaryDirectory() as lock_directory:
            with mock.patch.object(ingest_media.tempfile, "gettempdir", return_value=lock_directory):
                first_fd = ingest_media._media_process_lock()
                unexpected_second_fd = None
                try:
                    with self.assertRaisesRegex(ingest_media.IngestError, "Une autre tâche FFmpeg est déjà active"):
                        unexpected_second_fd = ingest_media._media_process_lock()
                finally:
                    if unexpected_second_fd is not None:
                        ingest_media.fcntl.flock(unexpected_second_fd, ingest_media.fcntl.LOCK_UN)
                        os.close(unexpected_second_fd)
                    ingest_media.fcntl.flock(first_fd, ingest_media.fcntl.LOCK_UN)
                    os.close(first_fd)

    def test_media_process_lock_isolated_directories_allow_parallel_processes(self):
        if os.name != "posix" or ingest_media.fcntl is None:
            self.skipTest("the media process lock uses POSIX flock")
        try:
            context = multiprocessing.get_context("spawn")
        except ValueError:
            self.skipTest("spawn multiprocessing context is unavailable")

        with tempfile.TemporaryDirectory() as first_directory, tempfile.TemporaryDirectory() as second_directory:
            first_acquired = context.Event()
            second_acquired = context.Event()
            release = context.Event()
            outcomes = context.Queue()
            processes = [
                context.Process(
                    target=_media_lock_process_entry,
                    args=(directory, acquired, release, outcomes),
                )
                for directory, acquired in (
                    (first_directory, first_acquired),
                    (second_directory, second_acquired),
                )
            ]
            for process in processes:
                process.start()
            try:
                both_acquired = first_acquired.wait(10) and second_acquired.wait(10)
                self.assertTrue(both_acquired, "both isolated media locks should be held concurrently")
            finally:
                release.set()
                for process in processes:
                    process.join(10)
                    if process.is_alive():
                        process.terminate()
                        process.join(5)

            self.assertTrue(all(process.exitcode == 0 for process in processes), [p.exitcode for p in processes])
            self.assertEqual(
                {(process.pid, "ok", "") for process in processes},
                {outcomes.get(timeout=2) for _ in processes},
            )
            lock_name = f"guuu-ffmpeg-{os.getuid()}.lock"
            self.assertTrue((Path(first_directory) / lock_name).is_file())
            self.assertTrue((Path(second_directory) / lock_name).is_file())


class StagingTests(unittest.TestCase):
    def setUp(self):
        # Stage tests must not inherit workstation configuration. In particular,
        # chapter extraction must never let load_media_limits() open the repo's
        # .env while this synthetic suite is running.
        self.synthetic_limits = {
            "MEDIA_FFMPEG_THREADS": 1,
            "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
            "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60,
            "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
            "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
            "MEDIA_MAX_INPUT_BYTES": 1024**2,
            "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
        }
        limits_patcher = mock.patch.object(
            ingest_media, "load_media_limits", return_value=self.synthetic_limits
        )
        self.load_media_limits_mock = limits_patcher.start()
        self.addCleanup(limits_patcher.stop)

        # A missing per-test mock must fail closed instead of probing the host
        # for installed media tools or starting a real process.
        for attribute in ("require_program", "run_program"):
            patcher = mock.patch.object(
                ingest_media,
                attribute,
                side_effect=AssertionError(f"unexpected real media operation: {attribute}"),
            )
            patcher.start()
            self.addCleanup(patcher.stop)

    @staticmethod
    def music_args(source, output, *, artist="Synthetic Artist", album="Synthetic Album",
                   track_title=None, track_number=None, disc_number=None, year=None, overview=None):
        return type("Args", (), {
            "input": str(source), "output_dir": str(output), "category": "music",
            "title": album, "artist": artist, "album": album, "track_title": track_title,
            "track_number": track_number, "disc_number": disc_number, "year": year,
            "overview": overview, "extract_chapters": False,
        })()

    @staticmethod
    def audiobook_args(source, output, *, extract_chapters=False, category="audiobooks"):
        return type("Args", (), {
            "input": str(source), "output_dir": str(output), "category": category,
            "title": "Example Book", "artist": "Example Author", "year": 2025,
            "overview": "Synthetic fixture", "extract_chapters": extract_chapters,
        })()

    @staticmethod
    def ffprobe_result(payload):
        return subprocess.CompletedProcess(
            args=["ffprobe"], returncode=0,
            stdout=payload if isinstance(payload, str) else json.dumps(payload), stderr="",
        )

    def test_music_metadata_schema_keeps_legacy_file_and_bounds_per_track_entries(self):
        schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        track_schema = schema["properties"]["tracks"]
        self.assertEqual("array", track_schema["type"])
        self.assertEqual(1, track_schema["minItems"])
        self.assertEqual(1000, track_schema["maxItems"])
        self.assertEqual({"audioFile", "title"}, set(track_schema["items"]["required"]))
        self.assertTrue(track_schema["items"]["additionalProperties"] is False)
        self.assertIn("audioFile", schema["properties"], "the root-level first track stays compatible with legacy readers")
        music_rule = next(
            rule for rule in schema["allOf"]
            if rule.get("if", {}).get("properties", {}).get("type", {}).get("const") == "music"
        )
        self.assertIn("audioFile", music_rule["then"]["required"])
        non_music_rule = next(
            rule for rule in schema["allOf"]
            if rule.get("then", {}).get("properties", {}).get("tracks") is False
        )
        self.assertIs(False, non_music_rule["then"]["properties"]["tracks"])

        legacy = {"schemaVersion": 1, "type": "music", "title": "Album", "audioFile": "01.mp3"}
        album = {
            **legacy,
            "artist": "Synthetic Artist",
            "album": "Synthetic Album",
            "tracks": [
                {"audioFile": "01.mp3", "title": "First", "trackNumber": 1},
                {"audioFile": "02.mp3", "title": "Second", "trackNumber": 2, "discNumber": 2},
            ],
        }
        assert_schema_record(self, legacy)
        assert_schema_record(self, album)

    def test_root_music_track_and_disc_numbers_match_schema_bounds_and_types(self):
        base = {
            "schemaVersion": 1,
            "type": "music",
            "title": "Synthetic Album",
            "audioFile": "01-first.mp3",
        }
        for label, track_number, disc_number in (
            ("minimum", 1, 1),
            ("maximum", 9999, 999),
        ):
            with self.subTest(valid_boundary=label):
                record = {**base, "trackNumber": track_number, "discNumber": disc_number}
                self.assertEqual(record, ingest_media._validated_metadata(record))

        for field in ("trackNumber", "discNumber"):
            with self.subTest(field=field, value="1.0"):
                record = {**base, field: 1.0}
                normalized = ingest_media._validated_metadata(record)
                self.assertEqual(1, normalized[field])
                self.assertIs(type(normalized[field]), int)
                self.assertEqual(1.0, record[field])
                self.assertIs(type(record[field]), float, "normalization must not mutate the caller's mapping")

        invalid_values = (True, 0, -1, 1.5, "1", [], {}, None, 10000, 1000)
        for field in ("trackNumber", "discNumber"):
            for value in invalid_values:
                if value == 1000 and field == "trackNumber":
                    continue
                with self.subTest(field=field, value=repr(value)):
                    record = {**base, field: value}
                    with self.assertRaises(ingest_media.IngestError):
                        ingest_media._validated_metadata(record)

    def test_music_append_rejects_legacy_sidecar_root_numbers_out_of_range(self):
        for field, invalid_value in (("trackNumber", 10000), ("discNumber", 1000)):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                output = root / "out"
                album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
                album_dir.mkdir(parents=True)
                first_name = "01-existing.mp3"
                first_bytes = b"existing tiny synthetic track"
                (album_dir / first_name).write_bytes(first_bytes)
                sidecar_path = album_dir / "metadata.json"
                legacy = {
                    "schemaVersion": 1,
                    "type": "music",
                    "title": "Synthetic Album",
                    "originalTitle": "Synthetic Album",
                    "audioFile": first_name,
                    "artist": "Synthetic Artist",
                    "album": "Synthetic Album",
                    "source": {"provider": "manual"},
                    "trackNumber": 1,
                    "discNumber": 1,
                }
                legacy[field] = invalid_value
                original_sidecar = (json.dumps(legacy, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
                sidecar_path.write_bytes(original_sidecar)
                second = root / "02-new-track.mp3"
                second_bytes = b"new tiny synthetic track"
                second.write_bytes(second_bytes)

                with self.assertRaises(ingest_media.IngestError):
                    ingest_media.stage_command(self.music_args(
                        second, output, track_number=2, disc_number=1,
                    ))

                self.assertEqual(original_sidecar, sidecar_path.read_bytes())
                self.assertEqual(first_bytes, (album_dir / first_name).read_bytes())
                self.assertFalse((album_dir / second.name).exists())
                self.assertEqual(second_bytes, second.read_bytes())
                self.assertEqual([], list(album_dir.glob("*.part*")))

    def test_music_stage_appends_tracks_with_explicit_and_filename_titles(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "out"
            first = root / "01-opening.mp3"
            second = root / "02-theme.mp3"
            first_bytes = b"tiny synthetic track one"
            second_bytes = b"tiny synthetic track two"
            first.write_bytes(first_bytes)
            second.write_bytes(second_bytes)

            ingest_media.stage_command(self.music_args(
                first, output, track_title="Opening Theme", track_number=1, disc_number=1,
                year=2024, overview="Synthetic album description",
            ))
            ingest_media.stage_command(self.music_args(
                second, output, track_number=2, disc_number=1, year=2024,
                overview="Synthetic album description",
            ))

            album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
            sidecar_path = album_dir / "metadata.json"
            metadata = json.loads(sidecar_path.read_text(encoding="utf-8"))
            self.assertEqual(first_bytes, (album_dir / first.name).read_bytes())
            self.assertEqual(second_bytes, (album_dir / second.name).read_bytes())
            self.assertEqual(first_bytes, first.read_bytes())
            self.assertEqual(second_bytes, second.read_bytes())
            self.assertEqual(first.name, metadata["audioFile"], "the legacy root reference remains the first track")
            self.assertEqual("Synthetic Artist", metadata["artist"])
            self.assertEqual("Synthetic Album", metadata["album"])
            self.assertEqual(2024, metadata["year"])
            self.assertEqual("Synthetic album description", metadata["overview"])
            self.assertEqual([
                {"audioFile": first.name, "title": "Opening Theme", "trackNumber": 1, "discNumber": 1},
                {"audioFile": second.name, "title": second.stem, "trackNumber": 2, "discNumber": 1},
            ], metadata["tracks"])
            self.assertEqual(2, len(metadata["tracks"]))
            assert_schema_record(self, metadata)
            sidecar_bytes = sidecar_path.read_bytes()
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.stage_command(self.music_args(
                    second, output, track_number=2, disc_number=1,
                    year=2024, overview="Synthetic album description",
                ))
            self.assertEqual(sidecar_bytes, sidecar_path.read_bytes(), "retrying a staged track must be idempotent")
            self.assertEqual(second_bytes, (album_dir / second.name).read_bytes())

    def test_music_stage_serializes_concurrent_processes_and_preserves_duplicate_safety(self):
        if os.name != "posix" or ingest_media.fcntl is None:
            self.skipTest("music staging uses POSIX flock")
        try:
            context = multiprocessing.get_context("fork")
        except ValueError:
            self.skipTest("fork multiprocessing context is unavailable")

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "out"
            first = root / "01-first.mp3"
            second = root / "02-second.mp3"
            first_bytes = b"tiny concurrent synthetic track one"
            second_bytes = b"tiny concurrent synthetic track two"
            first.write_bytes(first_bytes)
            second.write_bytes(second_bytes)

            first_lock_acquired = context.Event()
            release_first_lock = context.Event()
            second_flock_attempted = context.Event()
            second_flock_contended = context.Event()
            second_flock_acquired = context.Event()
            outcomes = context.Queue()
            processes = [
                context.Process(
                    target=_music_stage_process_entry,
                    args=(1, str(first), str(output), "Synthetic Album",
                          first_lock_acquired, release_first_lock,
                          second_flock_attempted, second_flock_contended,
                          second_flock_acquired, outcomes),
                ),
                context.Process(
                    target=_music_stage_process_entry,
                    args=(2, str(second), str(output), "Synthetic Album",
                          first_lock_acquired, release_first_lock,
                          second_flock_attempted, second_flock_contended,
                          second_flock_acquired, outcomes),
                ),
            ]

            try:
                processes[0].start()
                self.assertTrue(
                    first_lock_acquired.wait(10),
                    "first staging process did not acquire the album lock",
                )
                processes[1].start()
                self.assertTrue(
                    second_flock_attempted.wait(10),
                    "second process did not attempt the same album lock",
                )
                self.assertTrue(
                    second_flock_contended.wait(10),
                    "second process was not blocked by the first process's album lock",
                )
                self.assertFalse(second_flock_acquired.is_set())
            finally:
                release_first_lock.set()
                for process in processes:
                    if process.pid is not None:
                        process.join(15)
                        if process.is_alive():
                            process.terminate()
                            process.join(5)
                            self.fail("music staging child process did not exit")

            self.assertEqual([0, 0], [process.exitcode for process in processes])
            child_outcomes = sorted(
                (outcomes.get(timeout=5) for _ in processes), key=lambda item: item[0]
            )
            self.assertEqual([(1, "ok", ""), (2, "ok", "")], child_outcomes)
            self.assertTrue(second_flock_acquired.is_set())

            album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
            sidecar_path = album_dir / "metadata.json"
            sidecar_bytes = sidecar_path.read_bytes()
            metadata = json.loads(sidecar_bytes.decode("utf-8"))
            self.assertEqual({first.name, second.name}, {
                track["audioFile"] for track in metadata["tracks"]
            })
            self.assertEqual(2, len(metadata["tracks"]))
            self.assertEqual(first.name, metadata["audioFile"], "the legacy root reference remains stable")
            self.assertEqual(first_bytes, first.read_bytes())
            self.assertEqual(second_bytes, second.read_bytes())
            self.assertEqual(first_bytes, (album_dir / first.name).read_bytes())
            self.assertEqual(second_bytes, (album_dir / second.name).read_bytes())
            assert_schema_record(self, metadata)

            duplicate = root / first.name
            duplicate_bytes = b"different bytes for a duplicate destination"
            duplicate.write_bytes(duplicate_bytes)
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.stage_command(self.music_args(duplicate, output))
            self.assertEqual(sidecar_bytes, sidecar_path.read_bytes())
            self.assertEqual(first_bytes, (album_dir / first.name).read_bytes())
            self.assertEqual(second_bytes, (album_dir / second.name).read_bytes())
            self.assertEqual(duplicate_bytes, duplicate.read_bytes())
            self.assertEqual([], list(album_dir.glob("*.part*")))

    def test_music_stage_appends_to_legacy_sidecar_and_preserves_legacy_position(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "out"
            album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
            album_dir.mkdir(parents=True)
            first_name = "01-old-intro.mp3"
            (album_dir / first_name).write_bytes(b"first tiny fixture")
            sidecar_path = album_dir / "metadata.json"
            legacy = {
                "schemaVersion": 1, "type": "music", "title": "Synthetic Album",
                "originalTitle": "Synthetic Album", "audioFile": first_name,
                "artist": "Synthetic Artist", "album": "Synthetic Album",
                "trackNumber": 1, "discNumber": 2, "source": {"provider": "manual"},
            }
            legacy_bytes = (json.dumps(legacy, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
            sidecar_path.write_bytes(legacy_bytes)
            second = root / "02-new-song.mp3"
            second_bytes = b"second tiny fixture"
            second.write_bytes(second_bytes)

            ingest_media.stage_command(self.music_args(
                second, output, track_title="New Song", track_number=2, disc_number=2,
            ))

            updated = json.loads(sidecar_path.read_text(encoding="utf-8"))
            self.assertEqual(first_name, updated["audioFile"])
            self.assertEqual([
                {"audioFile": first_name, "title": Path(first_name).stem, "trackNumber": 1, "discNumber": 2},
                {"audioFile": second.name, "title": "New Song", "trackNumber": 2, "discNumber": 2},
            ], updated["tracks"])
            self.assertEqual(second_bytes, (album_dir / second.name).read_bytes())
            assert_schema_record(self, updated)

    def test_music_stage_rejects_malformed_unrelated_or_incompatible_sidecars_atomically(self):
        sidecars = [
            (b"{not json", "malformed JSON"),
            (b'{"schemaVersion":1,"schemaVersion":1,"type":"music","title":"Synthetic Album","audioFile":"01.mp3"}',
             "duplicate JSON keys"),
            ((json.dumps({
                "schemaVersion": 1, "type": "movie", "title": "Synthetic Album",
                "videoFile": "movie.mp4", "source": {"provider": "manual"},
            }) + "\n").encode(), "unrelated media type"),
            ((json.dumps({
                "schemaVersion": 1, "type": "music", "title": "Different Album",
                "audioFile": "01.mp3", "artist": "Synthetic Artist", "album": "Different Album",
            }) + "\n").encode(), "different album"),
            ((json.dumps({
                "schemaVersion": 1, "type": "music", "title": "Synthetic Album",
                "audioFile": "01.mp3", "artist": "Different Artist", "album": "Synthetic Album",
            }) + "\n").encode(), "different artist"),
            ((json.dumps({
                "schemaVersion": 1, "type": "music", "title": "Synthetic Album",
                "audioFile": "01.mp3", "artist": "Synthetic Artist", "album": "Synthetic Album",
                "tracks": [{"audioFile": "01.mp3", "title": "First"}, {"audioFile": "01.mp3", "title": "Duplicate"}],
            }) + "\n").encode(), "invalid duplicate track references"),
        ]
        for sidecar_bytes, label in sidecars:
            with self.subTest(sidecar=label), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                output = root / "out"
                album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
                album_dir.mkdir(parents=True)
                sidecar_path = album_dir / "metadata.json"
                sidecar_path.write_bytes(sidecar_bytes)
                source = root / "new-track.mp3"
                source_bytes = b"tiny synthetic track"
                source.write_bytes(source_bytes)

                with self.assertRaises(ingest_media.IngestError):
                    ingest_media.stage_command(self.music_args(source, output))

                self.assertEqual(sidecar_bytes, sidecar_path.read_bytes())
                self.assertEqual(source_bytes, source.read_bytes())
                self.assertFalse((album_dir / source.name).exists())
                self.assertEqual([], list(album_dir.glob("*.part*")))

    def test_music_stage_rejects_duplicate_destination_and_referenced_track_without_changes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "out"
            album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
            album_dir.mkdir(parents=True)
            sidecar_path = album_dir / "metadata.json"
            metadata = {
                "schemaVersion": 1, "type": "music", "title": "Synthetic Album",
                "originalTitle": "Synthetic Album", "audioFile": "01-first.mp3",
                "artist": "Synthetic Artist", "album": "Synthetic Album",
                "source": {"provider": "manual"},
                "tracks": [{"audioFile": "01-first.mp3", "title": "First", "trackNumber": 1}],
            }
            original_sidecar = (json.dumps(metadata, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
            sidecar_path.write_bytes(original_sidecar)
            source = root / "01-first.mp3"
            source_bytes = b"another tiny synthetic track"
            source.write_bytes(source_bytes)
            destination = album_dir / source.name
            existing_bytes = b"existing staged file"
            destination.write_bytes(existing_bytes)

            with self.assertRaises(ingest_media.IngestError):
                ingest_media.stage_command(self.music_args(source, output))

            self.assertEqual(original_sidecar, sidecar_path.read_bytes())
            self.assertEqual(existing_bytes, destination.read_bytes(), "a duplicate destination must not be overwritten")
            self.assertEqual(source_bytes, source.read_bytes())

            # A stale sidecar reference must also prevent the same output name
            # from being copied, even when that file is no longer present.
            destination.unlink()
            with self.assertRaisesRegex(ingest_media.IngestError, "already listed"):
                ingest_media.stage_command(self.music_args(source, output))
            self.assertEqual(original_sidecar, sidecar_path.read_bytes())
            self.assertFalse(destination.exists())
            self.assertEqual([], list(album_dir.glob("*.part*")))

    def test_music_stage_rolls_back_copied_track_when_sidecar_append_fails(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "out"
            first = root / "01-first.mp3"
            second = root / "02-second.mp3"
            first.write_bytes(b"first tiny fixture")
            second_bytes = b"second tiny fixture"
            second.write_bytes(second_bytes)
            ingest_media.stage_command(self.music_args(first, output, track_number=1))
            album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
            sidecar_path = album_dir / "metadata.json"
            original_sidecar = sidecar_path.read_bytes()

            with mock.patch.object(ingest_media, "write_json", side_effect=ingest_media.IngestError("synthetic write failure")):
                with self.assertRaisesRegex(ingest_media.IngestError, "synthetic write failure"):
                    ingest_media.stage_command(self.music_args(second, output, track_number=2))

            self.assertEqual(original_sidecar, sidecar_path.read_bytes())
            self.assertTrue((album_dir / first.name).is_file())
            self.assertFalse((album_dir / second.name).exists())
            self.assertEqual(second_bytes, second.read_bytes())
            self.assertEqual([], list(album_dir.glob("*.part*")))

    def test_music_stage_enforces_the_one_thousand_track_limit_before_copy(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "out"
            album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
            album_dir.mkdir(parents=True)
            tracks = [
                {"audioFile": f"track-{index:04d}.mp3", "title": f"Track {index}", "trackNumber": index}
                for index in range(1, 1001)
            ]
            metadata = {
                "schemaVersion": 1, "type": "music", "title": "Synthetic Album",
                "originalTitle": "Synthetic Album", "audioFile": tracks[0]["audioFile"],
                "artist": "Synthetic Artist", "album": "Synthetic Album",
                "source": {"provider": "manual"}, "tracks": tracks,
            }
            sidecar_path = album_dir / "metadata.json"
            original_sidecar = (json.dumps(metadata, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
            sidecar_path.write_bytes(original_sidecar)
            source = root / "track-1001.mp3"
            source.write_bytes(b"one tiny synthetic fixture")

            with self.assertRaisesRegex(ingest_media.IngestError, "maximum of 1000"):
                ingest_media.stage_command(self.music_args(source, output, track_number=1001))

            self.assertEqual(original_sidecar, sidecar_path.read_bytes())
            self.assertFalse((album_dir / source.name).exists())
            self.assertEqual(b"one tiny synthetic fixture", source.read_bytes())
            self.assertEqual([], list(album_dir.glob("*.part*")))

    def test_stage_parser_exposes_explicit_music_track_title(self):
        parsed = ingest_media.build_parser().parse_args([
            "stage", "--input", "/tmp/song.mp3", "--output-dir", "/tmp/staging",
            "--category", "music", "--artist", "Synthetic Artist", "--album", "Synthetic Album",
            "--track-title", "Song title",
        ])
        self.assertEqual("Song title", parsed.track_title)

    def test_stage_copies_synthetic_bytes_and_preserves_source(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.m4b"
            original = b"synthetic fixture bytes; not an audio file"
            source.write_bytes(original)
            args = type("Args", (), {
                "input": str(source), "output_dir": str(root / "out"), "category": "audiobooks",
                "title": "Example Book", "artist": "Example Author", "year": 2025, "overview": "Fixture",
            })()
            ingest_media.stage_command(args)
            staged = root / "out" / "Podcasts" / "Example Book" / "source.m4b"
            self.assertEqual(original, source.read_bytes())
            self.assertEqual(original, staged.read_bytes())
            metadata = json.loads((staged.parent / "metadata.json").read_text(encoding="utf-8"))
            self.assertEqual(1, metadata["schemaVersion"])
            self.assertEqual("audiobook", metadata["type"])
            self.assertEqual("Example Author", metadata["artist"])
            self.assertEqual("source.m4b", metadata["audioFile"])

    def test_stage_m4b_extracts_embedded_chapters_with_bounded_ffprobe(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.m4b"
            original = b"synthetic M4B bytes; ffprobe is mocked"
            source.write_bytes(original)
            payload = {
                "format": {"duration": "120.500"},
                "chapters": [
                    {"start_time": "10.250", "tags": {"title": "Second"}},
                    {"start_time": "0", "tags": {"title": "Opening"}},
                    {"start_time": "60", "tags": {"title": "Final"}},
                ],
            }
            args = self.audiobook_args(source, root / "out", extract_chapters=True)
            with (
                mock.patch.object(ingest_media, "require_program", return_value="/usr/bin/ffprobe") as require,
                mock.patch.object(ingest_media, "run_program", return_value=self.ffprobe_result(payload)) as run,
            ):
                ingest_media.stage_command(args)

            self.load_media_limits_mock.assert_called_once_with()
            require.assert_called_once_with("ffprobe")
            run.assert_called_once()
            self.assertEqual(60, run.call_args.kwargs["timeout"])
            self.assertEqual(256 * 1024**2, run.call_args.kwargs["memory_limit_bytes"])
            self.assertEqual(512 * 1024**2, run.call_args.kwargs["host_min_available_bytes"])
            argv = run.call_args.args[0]
            self.assertEqual("/usr/bin/ffprobe", argv[0])
            self.assertIn("-show_chapters", argv)
            self.assertIn("-show_entries", argv)
            self.assertIn("-show_format", argv)
            self.assertIn("-of", argv)
            self.assertIn("json", argv)
            self.assertEqual(str(source), argv[-1])
            self.assertGreater(run.call_args.kwargs.get("timeout", 0), 0)
            self.assertGreater(run.call_args.kwargs.get("memory_limit_bytes", 0), 0)
            self.assertGreater(run.call_args.kwargs.get("host_min_available_bytes", 0), 0)

            staged = root / "out" / "Podcasts" / "Example Book" / "source.m4b"
            self.assertEqual(original, source.read_bytes())
            self.assertEqual(original, staged.read_bytes())
            metadata = json.loads((staged.parent / "metadata.json").read_text(encoding="utf-8"))
            self.assertEqual([
                {"title": "Opening", "startSeconds": 0.0},
                {"title": "Second", "startSeconds": 10.25},
                {"title": "Final", "startSeconds": 60.0},
            ], metadata["chapters"])
            assert_schema_record(self, metadata)

    def test_stage_m4b_without_option_does_not_run_ffprobe(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.m4b"
            source.write_bytes(b"synthetic M4B bytes")
            args = self.audiobook_args(source, root / "out")
            with (
                mock.patch.object(ingest_media, "require_program") as require,
                mock.patch.object(ingest_media, "run_program") as run,
            ):
                ingest_media.stage_command(args)
            require.assert_not_called()
            run.assert_not_called()

    def test_stage_parser_exposes_explicit_extract_chapters_switch(self):
        parsed = ingest_media.build_parser().parse_args([
            "stage", "--input", "/tmp/book.m4b", "--output-dir", "/tmp/staging",
            "--category", "audiobooks", "--extract-chapters",
        ])
        self.assertTrue(parsed.extract_chapters)

    def test_stage_m4b_with_no_chapters_keeps_normal_audiobook_sidecar(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.m4b"
            original = b"synthetic M4B bytes; no embedded chapters"
            source.write_bytes(original)
            result = self.ffprobe_result({"format": {"duration": "12.0"}, "chapters": []})
            with (
                mock.patch.object(ingest_media, "require_program", return_value="ffprobe"),
                mock.patch.object(ingest_media, "run_program", return_value=result),
            ):
                ingest_media.stage_command(self.audiobook_args(source, root / "out", extract_chapters=True))
            staged = root / "out" / "Podcasts" / "Example Book" / "source.m4b"
            metadata = json.loads((staged.parent / "metadata.json").read_text(encoding="utf-8"))
            self.assertTrue(staged.is_file())
            self.assertEqual(original, source.read_bytes())
            self.assertNotIn("chapters", metadata)
            assert_schema_record(self, metadata)

    def test_stage_extract_chapters_rejects_non_m4b_or_non_audiobook_before_probe(self):
        cases = [("audiobooks", "source.mp3"), ("music", "source.m4b"), ("comics", "source.m4b")]
        for category, filename in cases:
            with self.subTest(category=category, filename=filename), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / filename
                source.write_bytes(b"synthetic source")
                with (
                    mock.patch.object(ingest_media, "require_program") as require,
                    mock.patch.object(ingest_media, "run_program") as run,
                ):
                    with self.assertRaises(ingest_media.IngestError):
                        ingest_media.stage_command(self.audiobook_args(
                            source, root / "out", extract_chapters=True, category=category,
                        ))
                require.assert_not_called()
                run.assert_not_called()
                self.assertEqual(b"synthetic source", source.read_bytes())
                self.assertFalse((root / "out").exists())

    def test_stage_extract_chapters_skips_invalid_rows_duplicates_and_out_of_range_times(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.m4b"
            source.write_bytes(b"synthetic M4B bytes")
            payload = {
                "format": {"duration": "30"},
                "chapters": [
                    {"start_time": "20", "tags": {"title": "Later"}},
                    {"start_time": "0", "tags": {"title": "Intro\u0000 title"}},
                    {"start_time": "10.5", "tags": {"title": "x" * 250}},
                    {"start_time": "20.0", "tags": {"title": "Duplicate start"}},
                    {"start_time": "-1", "tags": {"title": "Negative"}},
                    {"start_time": "NaN", "tags": {"title": "Not finite"}},
                    {"start_time": "31", "tags": {"title": "Past duration"}},
                    {"start_time": "unknown", "tags": {"title": "Invalid"}},
                    {"tags": {"title": "Missing start"}},
                ],
            }
            with (
                mock.patch.object(ingest_media, "require_program", return_value="ffprobe"),
                mock.patch.object(ingest_media, "run_program", return_value=self.ffprobe_result(payload)),
            ):
                ingest_media.stage_command(self.audiobook_args(source, root / "out", extract_chapters=True))
            metadata_path = root / "out" / "Podcasts" / "Example Book" / "metadata.json"
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            self.assertEqual([0.0, 10.5, 20.0], [chapter["startSeconds"] for chapter in metadata["chapters"]])
            self.assertEqual("Intro title", metadata["chapters"][0]["title"])
            self.assertEqual(200, len(metadata["chapters"][1]["title"]))
            self.assertEqual("Later", metadata["chapters"][2]["title"])
            assert_schema_record(self, metadata)

    def test_stage_extract_chapters_rejects_invalid_json_and_excessive_count_without_partial_outputs(self):
        invalid_results = [
            self.ffprobe_result("not-json"),
            self.ffprobe_result({"format": {"duration": "20"}, "chapters": {"unexpected": "shape"}}),
            self.ffprobe_result({"format": {"duration": "20"}, "chapters": [
                {"start_time": str(index), "tags": {"title": f"Chapter {index}"}}
                for index in range(101)
            ]}),
        ]
        for result in invalid_results:
            with self.subTest(stdout_prefix=result.stdout[:20]), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "source.m4b"
                original = b"synthetic M4B bytes"
                source.write_bytes(original)
                with (
                    mock.patch.object(ingest_media, "require_program", return_value="ffprobe"),
                    mock.patch.object(ingest_media, "run_program", return_value=result),
                ):
                    with self.assertRaises(ingest_media.IngestError):
                        ingest_media.stage_command(self.audiobook_args(source, root / "out", extract_chapters=True))
                self.assertEqual(original, source.read_bytes())
                self.assertFalse((root / "out" / "Podcasts" / "Example Book" / "source.m4b").exists())
                self.assertFalse((root / "out" / "Podcasts" / "Example Book" / "metadata.json").exists())
                self.assertEqual([], list(root.rglob("*.part*")))

    def test_comic_stage_uses_comic_file_field_and_schema(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "issue.cbz"
            source.write_bytes(b"synthetic comic archive fixture")
            args = type("Args", (), {
                "input": str(source), "output_dir": str(root / "out"), "category": "comics",
                "title": "Issue", "artist": None, "year": 2021, "overview": "Fixture",
            })()
            ingest_media.stage_command(args)
            folder = root / "out" / "BD" / "Issue"
            metadata = json.loads((folder / "metadata.json").read_text(encoding="utf-8"))
            self.assertEqual("comic", metadata["type"])
            self.assertEqual("issue.cbz", metadata["comicFile"])
            self.assertFalse("audioFile" in metadata)
            assert_schema_record(self, metadata)

    def test_comic_stage_rejects_metadata_over_schema_limits_without_publication(self):
        invalid_fields = (
            ("overview", "x" * 20001),
            ("credits", "x" * 501),
            ("volume_number", 0),
            ("volume_number", 10000),
            ("page_count", 100001),
        )
        for field, value in invalid_fields:
            with self.subTest(field=field), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "issue.cbz"
                original = b"tiny synthetic comic fixture"
                source.write_bytes(original)
                output = root / "out"
                args = type("Args", (), {
                    "input": str(source), "output_dir": str(output), "category": "comics",
                    "title": "Issue", "artist": None, "year": 2021,
                    "overview": "Synthetic issue",
                })()
                setattr(args, field, value)

                with self.assertRaises(ingest_media.IngestError):
                    ingest_media.stage_command(args)

                staged = output / "BD" / "Issue" / source.name
                sidecar = staged.parent / "metadata.json"
                self.assertFalse(staged.exists(), "invalid metadata must be rejected before copying the source")
                self.assertFalse(sidecar.exists(), "invalid metadata must not publish metadata.json")
                self.assertEqual(original, source.read_bytes())
                self.assertEqual([], list(root.rglob("*.part*")))

    def test_comic_stage_accepts_exact_schema_boundaries(self):
        from jsonschema import Draft202012Validator

        schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        for label, volume, pages in (("minimum", 1, 1), ("maximum", 9999, 100000)):
            with self.subTest(boundary=label), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "issue.cbz"
                original = b"tiny synthetic comic fixture"
                source.write_bytes(original)
                output = root / "out"
                args = type("Args", (), {
                    "input": str(source), "output_dir": str(output), "category": "comics",
                    "title": "Issue", "artist": None, "year": 2021,
                    "overview": "x" * 20000, "credits": "c" * 500,
                    "volume_number": volume, "page_count": pages,
                })()

                ingest_media.stage_command(args)

                staged = output / "BD" / "Issue" / source.name
                sidecar = staged.parent / "metadata.json"
                metadata = json.loads(sidecar.read_text(encoding="utf-8"))
                validator.validate(metadata)
                self.assertEqual(volume, metadata["volumeNumber"])
                self.assertEqual(pages, metadata["pageCount"])
                self.assertEqual(500, len(metadata["credits"]["text"]))
                self.assertEqual(20000, len(metadata["overview"]))
                self.assertEqual(original, source.read_bytes())
                self.assertEqual(original, staged.read_bytes())

    def test_stage_refuses_to_replace_existing_output(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.cbz"
            source.write_bytes(b"synthetic comic fixture")
            destination = root / "out" / "BD" / "Book" / "source.cbz"
            destination.parent.mkdir(parents=True)
            destination.write_bytes(b"existing")
            args = type("Args", (), {
                "input": str(source), "output_dir": str(root / "out"), "category": "comics",
                "title": "Book", "artist": None, "year": None, "overview": None,
            })()
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.stage_command(args)
            self.assertEqual(b"existing", destination.read_bytes())
            self.assertEqual(b"synthetic comic fixture", source.read_bytes())


def assert_schema_record(test_case, record):
    schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
    properties = schema["properties"]
    test_case.assertTrue(set(record).issubset(set(properties)))
    test_case.assertTrue(set(schema["required"]).issubset(record))
    test_case.assertEqual(1, record["schemaVersion"])
    test_case.assertIn(record["type"], properties["type"]["enum"])
    test_case.assertIsInstance(record["title"], str)
    test_case.assertTrue(record["title"])
    for field in ("videoFile", "audioFile", "comicFile", "posterFile", "backdropFile", "coverFile"):
        if field in record:
            test_case.assertFalse(record[field].startswith("/"))
            test_case.assertNotIn("..", Path(record[field]).parts)
    for field in ("releaseDate", "airDate"):
        if field in record:
            test_case.assertIsNotNone(ingest_media.normalized_iso_date(record[field]))
    if "source" in record:
        test_case.assertIn(record["source"]["provider"], ["TMDb", "manual", "other"])


class VideoCommandTests(unittest.TestCase):
    @staticmethod
    def _args(source, output, kind="movie", season=None, episode=None, air_date=None):
        return type("Args", (), {
            "input": str(source), "output_dir": str(output), "kind": kind,
            "title": "Inception" if kind == "movie" else "Example Series",
            "year": 2010 if kind == "movie" else 2024, "language": "fr-FR", "no_tmdb": True,
            "season": season, "episode": episode, "episode_title": "Pilot", "subtitle_language": "fr",
            "air_date": air_date,
        })()

    @staticmethod
    def _patch_pipeline():
        def transcode(_source, destination, **_kwargs):
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(b"mock converted output")
            return {"strategy": "remux-copy", "videoCodec": "h264", "audioCodecs": ["aac"]}

        return (
            mock.patch.object(ingest_media, "require_program", side_effect=lambda name: name),
            mock.patch.object(ingest_media, "probe_media", return_value={"streams": [
                {"codec_type": "video", "codec_name": "h264"},
                {"codec_type": "audio", "codec_name": "aac"},
            ]}),
            mock.patch.object(ingest_media, "transcode_video", side_effect=transcode),
            mock.patch.object(ingest_media, "extract_subtitles", return_value=[]),
        )

    def test_movie_writes_schema_metadata_under_explicit_root_and_keeps_source(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "original.mkv"
            original = b"synthetic video fixture; no media decoding"
            source.write_bytes(original)
            output = root / "selected-output"
            with contextlib.ExitStack() as stack:
                for patcher in self._patch_pipeline():
                    stack.enter_context(patcher)
                ingest_media.video_command(self._args(source, output))
            media_dir = output / "Films" / "Inception (2010)"
            video = media_dir / "Inception (2010).mp4"
            metadata = json.loads((media_dir / "metadata.json").read_text(encoding="utf-8"))
            self.assertTrue(video.is_file())
            self.assertEqual(original, source.read_bytes())
            self.assertEqual(video.name, metadata["videoFile"])
            self.assertEqual("manual", metadata["source"]["provider"])
            self.assertTrue((video.parent / "metadata.json").is_file())
            assert_schema_record(self, metadata)

    def test_tv_episode_and_series_sidecars_use_schema_types(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "episode-source.mkv"
            original = b"synthetic video fixture; no media decoding"
            source.write_bytes(original)
            output = root / "selected-output"
            with contextlib.ExitStack() as stack:
                for patcher in self._patch_pipeline():
                    stack.enter_context(patcher)
                ingest_media.video_command(self._args(source, output, "tv", 1, 2))
            library = output / "Series" / "Example Series (2024)"
            episode_dir = library / "Saison 01" / "S01E02 - Pilot"
            episode_metadata = json.loads((episode_dir / "metadata.json").read_text(encoding="utf-8"))
            series_metadata = json.loads((library / "metadata.json").read_text(encoding="utf-8"))
            self.assertEqual("episode", episode_metadata["type"])
            self.assertEqual("series", series_metadata["type"])
            self.assertEqual("Example Series", episode_metadata["seriesTitle"])
            self.assertEqual(1, episode_metadata["seasonNumber"])
            self.assertEqual(2, episode_metadata["episodeNumber"])
            self.assertEqual("S01E02 - Pilot.mp4", episode_metadata["videoFile"])
            self.assertEqual(original, source.read_bytes())
            assert_schema_record(self, episode_metadata)
            assert_schema_record(self, series_metadata)

    def test_tv_ingest_rejects_episode_numbers_outside_schema_bounds_without_outputs(self):
        invalid_bounds = (
            ("seasonNumber", 1000, 1),
            ("episodeNumber", 1, 10000),
        )
        for field, season, episode in invalid_bounds:
            with self.subTest(field=field), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "episode-source.mkv"
                original = b"tiny synthetic episode source"
                source.write_bytes(original)
                output = root / "selected-output"
                args = self._args(source, output, "tv", season, episode)
                streams = [
                    {"codec_type": "video", "codec_name": "h264"},
                    {"codec_type": "audio", "codec_name": "aac"},
                ]

                def transcode(_source, destination, **_kwargs):
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    destination.write_bytes(b"mock converted output")
                    return {"strategy": "remux-copy", "videoCodec": "h264", "audioCodecs": ["aac"]}

                with (
                    mock.patch.object(ingest_media, "load_media_limits", return_value={
                        "MEDIA_FFMPEG_THREADS": 1,
                        "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
                        "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60,
                        "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
                        "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
                        "MEDIA_MAX_INPUT_BYTES": 1024**2,
                        "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
                    }),
                    mock.patch.object(ingest_media, "require_program", side_effect=lambda name: name),
                    mock.patch.object(ingest_media, "probe_media", return_value={"streams": streams}),
                    mock.patch.object(ingest_media, "transcode_video", side_effect=transcode) as transcode_mock,
                    mock.patch.object(ingest_media, "extract_subtitles", return_value=[]),
                ):
                    with self.assertRaises(ingest_media.IngestError):
                        ingest_media.video_command(args)

                transcode_mock.assert_not_called()
                self.assertFalse(output.exists(), "invalid episode numbers must be rejected before publication")
                self.assertEqual(original, source.read_bytes())

    def test_tv_ingest_accepts_exact_season_and_episode_schema_boundaries(self):
        from jsonschema import Draft202012Validator

        schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        valid_bounds = (("minimum", 0, 1), ("maximum", 999, 9999))
        for label, season, episode in valid_bounds:
            with self.subTest(boundary=label), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "episode-source.mkv"
                original = b"tiny synthetic episode source"
                source.write_bytes(original)
                output = root / "selected-output"
                args = self._args(source, output, "tv", season, episode)
                streams = [
                    {"codec_type": "video", "codec_name": "h264"},
                    {"codec_type": "audio", "codec_name": "aac"},
                ]

                def transcode(_source, destination, **_kwargs):
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    destination.write_bytes(b"mock converted output")
                    return {"strategy": "remux-copy", "videoCodec": "h264", "audioCodecs": ["aac"]}

                with (
                    mock.patch.object(ingest_media, "load_media_limits", return_value={
                        "MEDIA_FFMPEG_THREADS": 1,
                        "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
                        "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60,
                        "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
                        "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
                        "MEDIA_MAX_INPUT_BYTES": 1024**2,
                        "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
                    }),
                    mock.patch.object(ingest_media, "require_program", side_effect=lambda name: name),
                    mock.patch.object(ingest_media, "probe_media", return_value={"streams": streams}),
                    mock.patch.object(ingest_media, "transcode_video", side_effect=transcode),
                    mock.patch.object(ingest_media, "extract_subtitles", return_value=[]),
                ):
                    ingest_media.video_command(args)

                series_dir = output / "Series" / "Example Series (2024)"
                episode_dir = series_dir / f"Saison {season:02d}" / f"S{season:02d}E{episode:02d} - Pilot"
                episode_metadata = json.loads((episode_dir / "metadata.json").read_text(encoding="utf-8"))
                series_metadata = json.loads((series_dir / "metadata.json").read_text(encoding="utf-8"))
                validator.validate(episode_metadata)
                validator.validate(series_metadata)
                self.assertEqual(season, episode_metadata["seasonNumber"])
                self.assertEqual(episode, episode_metadata["episodeNumber"])
                self.assertEqual(original, source.read_bytes())

    def test_tv_subtitle_language_name_is_normalized_to_a_schema_valid_tag(self):
        from jsonschema import Draft202012Validator

        schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "episode-source.mkv"
            original = b"tiny synthetic episode source"
            source.write_bytes(original)
            output = root / "selected-output"
            args = self._args(source, output, "tv", 1, 2)
            streams = [
                {"codec_type": "video", "codec_name": "h264"},
                {"codec_type": "audio", "codec_name": "aac"},
                {"codec_type": "subtitle", "codec_name": "subrip", "index": 2,
                 "tags": {"language": "english"}},
            ]

            def transcode(_source, destination, **_kwargs):
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(b"mock converted output")
                return {"strategy": "remux-copy", "videoCodec": "h264", "audioCodecs": ["aac"]}

            def extract_vtt(argv, **_kwargs):
                Path(argv[-1]).write_bytes(b"WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nsynthetic\n")
                return subprocess.CompletedProcess(argv, 0, stdout="", stderr="")

            with (
                mock.patch.object(ingest_media, "load_media_limits", return_value={
                    "MEDIA_FFMPEG_THREADS": 1,
                    "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
                    "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60,
                    "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
                    "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
                    "MEDIA_MAX_INPUT_BYTES": 1024**2,
                    "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
                }),
                mock.patch.object(ingest_media, "require_program", side_effect=lambda name: name),
                mock.patch.object(ingest_media, "probe_media", return_value={"streams": streams}),
                mock.patch.object(ingest_media, "transcode_video", side_effect=transcode),
                mock.patch.object(ingest_media, "run_program", side_effect=extract_vtt),
            ):
                ingest_media.video_command(args)

            episode_metadata_path = (
                output / "Series" / "Example Series (2024)" / "Saison 01" /
                "S01E02 - Pilot" / "metadata.json"
            )
            metadata = json.loads(episode_metadata_path.read_text(encoding="utf-8"))
            validator.validate(metadata)
            language_tag = metadata["subtitles"][0]["lang"]
            self.assertNotEqual("english", language_tag)
            self.assertEqual(original, source.read_bytes())

    def test_tv_ingest_rejects_more_than_thirty_two_srt_tracks_before_transcode(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "episode-source.mkv"
            original = b"tiny synthetic episode source"
            source.write_bytes(original)
            output = root / "selected-output"
            args = self._args(source, output, "tv", 1, 2)
            streams = [
                {"codec_type": "video", "codec_name": "h264"},
                {"codec_type": "audio", "codec_name": "aac"},
                *[
                    {"codec_type": "subtitle", "codec_name": "subrip", "index": index + 2,
                     "tags": {"language": "en"}}
                    for index in range(33)
                ],
            ]
            transcode_mock = mock.Mock()
            extract_mock = mock.Mock(return_value=[])
            limits = {
                "MEDIA_FFMPEG_THREADS": 1,
                "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
                "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60,
                "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
                "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
                "MEDIA_MAX_INPUT_BYTES": 1024**2,
                "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
            }
            with (
                mock.patch.object(ingest_media, "load_media_limits", return_value=limits),
                mock.patch.object(ingest_media, "require_program", side_effect=lambda name: name),
                mock.patch.object(ingest_media, "probe_media", return_value={"streams": streams}),
                mock.patch.object(ingest_media, "transcode_video", transcode_mock),
                mock.patch.object(ingest_media, "extract_subtitles", extract_mock),
                mock.patch.object(ingest_media, "run_program") as run_mock,
            ):
                with self.assertRaises(ingest_media.IngestError):
                    ingest_media.video_command(args)

            transcode_mock.assert_not_called()
            extract_mock.assert_not_called()
            run_mock.assert_not_called()
            self.assertFalse(output.exists(), "subtitle overflow must be rejected before output creation")
            self.assertEqual(original, source.read_bytes())

    def test_tv_air_date_is_written_for_an_episode_and_invalid_dates_are_rejected_before_conversion(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "episode-source.mkv"
            source.write_bytes(b"synthetic video fixture; no media decoding")
            output = root / "selected-output"
            args = self._args(source, output, "tv", 1, 2, air_date="2024-02-29")
            with contextlib.ExitStack() as stack:
                for patcher in self._patch_pipeline():
                    stack.enter_context(patcher)
                ingest_media.video_command(args)
            episode = output / "Series" / "Example Series (2024)" / "Saison 01" / "S01E02 - Pilot" / "metadata.json"
            episode_metadata = json.loads(episode.read_text(encoding="utf-8"))
            self.assertEqual("2024-02-29", episode_metadata["airDate"])
            assert_schema_record(self, episode_metadata)

        for kind, air_date in (("tv", "2023-02-29"), ("movie", "2024-02-29"),
                               ("tv", "0000-01-01"), ("tv", "9999-12-31")):
            with self.subTest(kind=kind, air_date=air_date), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "source.mkv"
                source.write_bytes(b"synthetic video fixture; no media decoding")
                output = root / "output"
                with contextlib.ExitStack() as stack:
                    pipeline_mocks = [stack.enter_context(patcher) for patcher in self._patch_pipeline()]
                    with self.assertRaises(ingest_media.IngestError):
                        ingest_media.video_command(self._args(source, output, kind, 1, 2, air_date=air_date))
                    for pipeline_mock in pipeline_mocks:
                        pipeline_mock.assert_not_called()
                self.assertEqual(b"synthetic video fixture; no media decoding", source.read_bytes())
                self.assertFalse(output.exists(), "invalid air dates are rejected before creating library output")

    def test_episode_ingest_preserves_minimum_maximum_and_leap_dates(self):
        for air_date in ("0001-01-01", "9998-12-31", "2024-02-29"):
            with self.subTest(air_date=air_date), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "episode-source.mkv"
                source.write_bytes(b"synthetic video fixture; no media decoding")
                output = root / "selected-output"
                with contextlib.ExitStack() as stack:
                    for patcher in self._patch_pipeline():
                        stack.enter_context(patcher)
                    ingest_media.video_command(self._args(source, output, "tv", 1, 2, air_date=air_date))
                episode = output / "Series" / "Example Series (2024)" / "Saison 01" / "S01E02 - Pilot" / "metadata.json"
                metadata = json.loads(episode.read_text(encoding="utf-8"))
                self.assertEqual(air_date, metadata["airDate"])
                assert_schema_record(self, metadata)

    def test_existing_movie_destination_refuses_to_overwrite_before_conversion(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "original.mkv"
            source.write_bytes(b"synthetic input")
            output = root / "selected-output"
            destination = output / "Films" / "Inception (2010)" / "Inception (2010).mp4"
            destination.parent.mkdir(parents=True)
            destination.write_bytes(b"existing output")
            with contextlib.ExitStack() as stack:
                pipeline_mocks = [stack.enter_context(patcher) for patcher in self._patch_pipeline()]
                with self.assertRaises(ingest_media.IngestError):
                    ingest_media.video_command(self._args(source, output))
                pipeline_mocks[2].assert_not_called()
            self.assertEqual(b"existing output", destination.read_bytes())

    def test_subtitle_failure_removes_newly_converted_video(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "original.mkv"
            source.write_bytes(b"synthetic input")
            output = root / "selected-output"
            patchers = list(self._patch_pipeline())
            patchers[-1] = mock.patch.object(ingest_media, "extract_subtitles", side_effect=ingest_media.IngestError("mock subtitle failure"))
            with contextlib.ExitStack() as stack:
                for patcher in patchers:
                    stack.enter_context(patcher)
                with self.assertRaises(ingest_media.IngestError):
                    ingest_media.video_command(self._args(source, output))
            self.assertEqual([], list(output.rglob("*.mp4")) if output.exists() else [])
            self.assertEqual(b"synthetic input", source.read_bytes())


class SchemaTests(unittest.TestCase):
    def _assert_formal_record(self, validator, sidecar_path):
        """Validate the bytes written by the pipeline, not a reconstructed mapping."""
        raw_text = sidecar_path.read_text(encoding="utf-8")
        record = json.loads(raw_text)
        errors = sorted(validator.iter_errors(record), key=lambda error: repr(list(error.absolute_path)))
        self.assertEqual(
            [],
            errors,
            f"{sidecar_path} failed Draft 2020-12 validation: "
            + "; ".join(error.message for error in errors),
        )
        return record

    def test_draft_2020_12_schema_and_pipeline_sidecars_validate_formally(self):
        from jsonschema import Draft202012Validator

        schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(schema)
        validator = Draft202012Validator(schema)
        limits = {
            "MEDIA_FFMPEG_THREADS": 1,
            "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
            "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60,
            "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
            "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
            "MEDIA_MAX_INPUT_BYTES": 1024**2,
            "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
        }

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "library"

            # The video transcode/probe functions are deterministic mocks. The
            # source is synthetic bytes and never opened by an external tool.
            movie_source = root / "movie-source.mkv"
            movie_source.write_bytes(b"tiny synthetic movie source")
            with contextlib.ExitStack() as stack:
                stack.enter_context(mock.patch.object(ingest_media, "load_media_limits", return_value=limits))
                for patcher in VideoCommandTests._patch_pipeline():
                    stack.enter_context(patcher)
                ingest_media.video_command(VideoCommandTests._args(movie_source, output))
            movie_metadata_path = output / "Films" / "Inception (2010)" / "metadata.json"
            movie = self._assert_formal_record(validator, movie_metadata_path)
            self.assertEqual("movie", movie["type"])

            episode_source = root / "episode-source.mkv"
            episode_source.write_bytes(b"tiny synthetic episode source")
            with contextlib.ExitStack() as stack:
                stack.enter_context(mock.patch.object(ingest_media, "load_media_limits", return_value=limits))
                for patcher in VideoCommandTests._patch_pipeline():
                    stack.enter_context(patcher)
                ingest_media.video_command(VideoCommandTests._args(episode_source, output, "tv", 1, 2))
            series_dir = output / "Series" / "Example Series (2024)"
            series = self._assert_formal_record(validator, series_dir / "metadata.json")
            episode_path = series_dir / "Saison 01" / "S01E02 - Pilot" / "metadata.json"
            episode = self._assert_formal_record(validator, episode_path)
            self.assertEqual("series", series["type"])
            self.assertEqual("episode", episode["type"])

            first_track = root / "01-first.mp3"
            second_track = root / "02-second.mp3"
            first_track.write_bytes(b"tiny synthetic track one")
            second_track.write_bytes(b"tiny synthetic track two")
            ingest_media.stage_command(StagingTests.music_args(
                first_track, output, track_title="First", track_number=1, disc_number=1,
            ))
            ingest_media.stage_command(StagingTests.music_args(
                second_track, output, track_title="Second", track_number=2, disc_number=1,
            ))
            album_dir = output / "Musique" / "Synthetic Artist" / "Synthetic Album"
            album = self._assert_formal_record(validator, album_dir / "metadata.json")
            self.assertEqual("music", album["type"])
            self.assertEqual(2, len(album["tracks"]))

            # A pre-tracks-format sidecar is a real legacy file fixture. Validate
            # it as-is, then append via the pipeline and validate the resulting
            # on-disk sidecar too.
            legacy_dir = output / "Musique" / "Legacy Artist" / "Legacy Album"
            legacy_dir.mkdir(parents=True)
            legacy_track = legacy_dir / "01-legacy.mp3"
            legacy_track.write_bytes(b"tiny legacy track")
            legacy_metadata_path = legacy_dir / "metadata.json"
            legacy_record = {
                "schemaVersion": 1,
                "type": "music",
                "title": "Legacy Album",
                "artist": "Legacy Artist",
                "album": "Legacy Album",
                "audioFile": legacy_track.name,
                "trackNumber": 1,
                "discNumber": 1,
                "source": {"provider": "manual"},
            }
            legacy_metadata_path.write_text(json.dumps(legacy_record), encoding="utf-8")
            checked_legacy = self._assert_formal_record(validator, legacy_metadata_path)
            self.assertNotIn("tracks", checked_legacy)
            new_legacy_track = root / "02-new.mp3"
            new_legacy_track.write_bytes(b"tiny appended track")
            ingest_media.stage_command(StagingTests.music_args(
                new_legacy_track,
                output,
                artist="Legacy Artist",
                album="Legacy Album",
                track_title="Appended",
                track_number=2,
                disc_number=1,
            ))
            updated_legacy = self._assert_formal_record(validator, legacy_metadata_path)
            self.assertEqual(2, len(updated_legacy["tracks"]))

            book = root / "book.m4b"
            book.write_bytes(b"tiny synthetic audiobook")
            ingest_media.stage_command(StagingTests.audiobook_args(book, output))
            book_metadata_path = output / "Podcasts" / "Example Book" / "metadata.json"
            self.assertEqual("audiobook", self._assert_formal_record(validator, book_metadata_path)["type"])

            comic = root / "issue.cbz"
            comic.write_bytes(b"tiny synthetic comic")
            comic_args = type("Args", (), {
                "input": str(comic), "output_dir": str(output), "category": "comics",
                "title": "Issue", "artist": None, "year": 2021, "overview": "Synthetic issue",
            })()
            ingest_media.stage_command(comic_args)
            comic_metadata_path = output / "BD" / "Issue" / "metadata.json"
            self.assertEqual("comic", self._assert_formal_record(validator, comic_metadata_path)["type"])

            self.assertEqual(b"tiny synthetic movie source", movie_source.read_bytes())
            self.assertEqual(b"tiny synthetic episode source", episode_source.read_bytes())
            self.assertEqual(b"tiny synthetic track one", first_track.read_bytes())
            self.assertEqual(b"tiny synthetic track two", second_track.read_bytes())

    def test_date_format_checker_rejects_impossible_calendar_date(self):
        from jsonschema import Draft202012Validator, FormatChecker, ValidationError

        schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(schema)
        movie = {
            "schemaVersion": 1,
            "type": "movie",
            "title": "Synthetic movie",
            "videoFile": "movie.mp4",
            "releaseDate": "2024-02-29",
        }

        # JSON Schema treats format as an annotation unless a checker is passed.
        # This project opts into only the stdlib-backed calendar-date check.
        # URI and date-time formats remain annotations here; retrievedAt also
        # has a lexical offset pattern, while runtime validation checks the
        # actual calendar/time values.
        annotation_only = Draft202012Validator(schema)
        checked_dates = Draft202012Validator(
            schema,
            format_checker=FormatChecker(formats=["date"]),
        )
        annotation_only.validate({**movie, "releaseDate": "2024-02-30"})
        checked_dates.validate(movie)
        with self.assertRaises(ValidationError):
            checked_dates.validate({**movie, "releaseDate": "2024-02-30"})
        with self.assertRaises(ingest_media.IngestError):
            ingest_media._validated_metadata({**movie, "releaseDate": "2024-02-30"})

        unchecked_other_formats = {
            **movie,
            "source": {
                "provider": "manual",
                "url": "https://not a URI",
                "retrievedAt": "2026-12-13T04:00:00Z",
            },
        }
        annotation_only.validate(unchecked_other_formats)
        checked_dates.validate(unchecked_other_formats)
        with self.assertRaises(ingest_media.IngestError):
            ingest_media._validated_metadata(unchecked_other_formats)

    def test_schema_is_parseable_and_declares_required_media_types(self):
        schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        self.assertEqual("object", schema["type"])
        self.assertFalse(schema["additionalProperties"])
        self.assertEqual({"schemaVersion", "type", "title"}, set(schema["required"]))
        self.assertEqual({"movie", "series", "episode", "music", "audiobook", "comic"}, set(schema["properties"]["type"]["enum"]))
        self.assertIn("comicFile", schema["properties"])
        self.assertEqual({"type", "minItems", "maxItems", "items"}, set(schema["properties"]["chapters"]))
        self.assertEqual(1, schema["properties"]["chapters"]["minItems"])
        self.assertEqual(100, schema["properties"]["chapters"]["maxItems"])
        self.assertFalse(schema["properties"]["chapters"]["items"]["additionalProperties"])
        self.assertEqual(["title", "startSeconds"], schema["properties"]["chapters"]["items"]["required"])
        self.assertEqual(
            {"type": "string", "minLength": 1, "maxLength": 200,
             "pattern": r"^(?!.*[\u0000-\u001f\u007f-\u009f]).*$"},
            schema["properties"]["chapters"]["items"]["properties"]["title"],
        )
        self.assertEqual({"type": "number", "minimum": 0}, schema["properties"]["chapters"]["items"]["properties"]["startSeconds"])
        self.assertTrue(any(
            conditional.get("if", {}).get("properties", {}).get("type", {}).get("enum")
            == ["movie", "series", "episode", "music", "comic"]
            and conditional.get("then", {}).get("properties", {}).get("chapters") is False
            for conditional in schema["allOf"]
        ), "chapters should be refused for all non-audiobook media types")
        self.assertEqual({"type": "string", "format": "date", "pattern": r"^(?!0000)(?!9999)\d{4}-\d{2}-\d{2}$"}, schema["properties"]["releaseDate"])
        self.assertEqual({"type": "string", "format": "date", "pattern": r"^(?!0000)(?!9999)\d{4}-\d{2}-\d{2}$"}, schema["properties"]["airDate"])
        self.assertIn("relativeFile", schema["$defs"])
        self.assertIn("source", schema["properties"])

    def test_normalized_dates_match_the_fullcalendar_safe_year_range(self):
        for value in ("0001-01-01", "9998-12-31", "2024-02-29"):
            with self.subTest(value=value):
                self.assertEqual(value, ingest_media.normalized_iso_date(value))
        for value in ("0000-01-01", "9999-12-31", "2023-02-29", "9998-13-01"):
            with self.subTest(value=value):
                self.assertIsNone(ingest_media.normalized_iso_date(value))


class MetadataDifferentialCycle43Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from jsonschema import Draft202012Validator

        cls.schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(cls.schema)
        cls.validator = Draft202012Validator(cls.schema)

    @staticmethod
    def _record(media_type="movie", **updates):
        record = {"schemaVersion": 1, "type": media_type, "title": "Synthetic", "source": {"provider": "manual"}}
        required_file = {
            "movie": ("videoFile", "movie.mp4"),
            "episode": ("videoFile", "episode.mp4"),
            "music": ("audioFile", "track.mp3"),
            "audiobook": ("audioFile", "book.m4b"),
            "comic": ("comicFile", "issue.cbz"),
        }.get(media_type)
        if required_file:
            record[required_file[0]] = required_file[1]
        if media_type == "episode":
            record.update(seriesTitle="Synthetic Series", seasonNumber=0, episodeNumber=0)
        record.update(updates)
        return record

    def _assert_both_accept(self, record):
        self.validator.validate(record)
        normalized = ingest_media._validated_metadata(record)
        return normalized

    def _assert_both_reject(self, record):
        self.assertTrue(list(self.validator.iter_errors(record)), f"Draft unexpectedly accepted {record!r}")
        with self.assertRaises(ingest_media.IngestError, msg=f"runtime unexpectedly accepted {record!r}"):
            ingest_media._validated_metadata(record)

    def test_source_id_string_length_matches_schema_and_runtime(self):
        accepted = self._assert_both_accept(self._record(source={"provider": "TMDb", "id": "x" * 255}))
        self.assertEqual("x" * 255, accepted["source"]["id"])

        self._assert_both_reject(self._record(source={"provider": "TMDb", "id": "x" * 256}))

        integer_id = self._assert_both_accept(self._record(source={"provider": "TMDb", "id": 42}))
        self.assertIs(type(integer_id["source"]["id"]), int)
        self.assertEqual(42, integer_id["source"]["id"])

    def test_schema_and_runtime_reject_optional_field_boundaries_and_conditions(self):
        cases = []
        for field in ("title", "originalTitle"):
            cases.append((f"{field} too long", self._record(**{field: "x" * 301})))
        for field in ("seriesTitle",):
            cases.append((f"{field} too long", self._record("episode", **{field: "x" * 301})))
        for field, media_type in (("artist", "music"), ("album", "music"), ("author", "audiobook"),
                                  ("narrator", "audiobook"), ("language", "audiobook")):
            cases.append((f"{field} too long", self._record(media_type, **{field: "x" * (36 if field == "language" else 301)})))
        cases.extend([
            ("overview too long", self._record(overview="x" * 20001)),
            ("episode context missing", {"schemaVersion": 1, "type": "episode", "title": "E", "videoFile": "e.mp4"}),
            ("series video file", self._record("series", videoFile="series.mp4")),
            ("source id empty", self._record(source={"provider": "TMDb", "id": ""})),
            ("source URL HTTP", self._record(source={"provider": "TMDb", "url": "http://example.test/"})),
            ("source URL too long", self._record(source={"provider": "TMDb", "url": "https://x/" + "a" * 2040})),
            ("credits text missing", self._record(credits={"url": "https://example.test/"})),
            ("credits URL HTTP", self._record(credits={"text": "Synthetic", "url": "http://example.test/"})),
            ("empty genre", self._record(genres=[""])),
            ("long genre", self._record(genres=["g" * 101])),
            ("duplicate genres", self._record(genres=["Drama", "Drama"])),
            ("too many genres", self._record(genres=[f"Genre {index}" for index in range(31)])),
            ("empty cast member", self._record(cast=[""])),
            ("long cast member", self._record(cast=["c" * 201])),
            ("too many cast members", self._record(cast=[f"Actor {index}" for index in range(51)])),
            ("root path too long", self._record(videoFile="a" * 256)),
            ("root path C0", self._record(videoFile="bad\nname.mp4")),
            ("root path C1", self._record(videoFile="bad\u007fname.mp4")),
            ("subtitle path C0", self._record(subtitles=[{"file": "bad\nname.vtt", "lang": "en", "label": "English"}])),
            ("subtitle path C1", self._record(subtitles=[{"file": "bad\u007fname.vtt", "lang": "en", "label": "English"}])),
            ("subtitle label too long", self._record(subtitles=[{"file": "sub.vtt", "lang": "en", "label": "x" * 101}])),
            ("subtitle language invalid", self._record(subtitles=[{"file": "sub.vtt", "lang": "english", "label": "English"}])),
            ("empty chapter title", self._record("audiobook", chapters=[{"title": "", "startSeconds": 0}])),
            ("control chapter title C0", self._record("audiobook", chapters=[{"title": "bad\nchapter", "startSeconds": 0}])),
            ("control chapter title C1", self._record("audiobook", chapters=[{"title": "bad\u007fchapter", "startSeconds": 0}])),
            ("track title whitespace", self._record("music", audioFile="01.mp3", tracks=[{"audioFile": "01.mp3", "title": "   "}])),
            ("track title control C0", self._record("music", audioFile="01.mp3", tracks=[{"audioFile": "01.mp3", "title": "bad\ntrack"}])),
            ("track title control C1", self._record("music", audioFile="01.mp3", tracks=[{"audioFile": "01.mp3", "title": "bad\u009ftrack"}])),
            ("empty chapters", self._record("audiobook", chapters=[])),
            ("empty credits", self._record(credits={})),
            ("ISBN invalid length", self._record("audiobook", isbn="123456789")),
            ("relative track path too long", self._record("music", audioFile="a" * 256, tracks=[{"audioFile": "a" * 256, "title": "Track"}])),
            ("relative track path C1", self._record("music", audioFile="bad\u007f.mp3", tracks=[{"audioFile": "bad\u007f.mp3", "title": "Track"}])),
            ("duration negative", self._record(durationMinutes=-0.1)),
            ("duration bool", self._record(durationMinutes=True)),
            ("subtitle path too long", self._record(subtitles=[{"file": "s" * 256, "lang": "en", "label": "English"}])),
        ])
        for name, record in cases:
            with self.subTest(name=name):
                self._assert_both_reject(record)

    def test_schema_and_runtime_accept_exact_string_and_collection_boundaries(self):
        accepted = [
            self._record(title="t" * 300, originalTitle="o" * 300, overview="v" * 20000,
                         genres=[f"g{index:02d}" + "x" * 97 for index in range(30)],
                         cast=["c" * 200 for _ in range(50)]),
            self._record("episode", seriesTitle="s" * 300, seasonNumber=999, episodeNumber=9999),
            self._record("music", artist="a" * 300, album="b" * 300, audioFile="nested/track.mp3",
                         trackNumber=9999, discNumber=999,
                         tracks=[{"audioFile": "nested/track.mp3", "title": "Track", "trackNumber": 9999, "discNumber": 999}]),
            self._record("audiobook", author="a" * 300, narrator="n" * 300, language="l" * 35,
                         isbn="9780306406157", chapters=[{"title": "Chapter", "startSeconds": 0}]),
            self._record("comic", volumeNumber=1, pageCount=1),
            self._record("comic", volumeNumber=9999, pageCount=100000),
            self._record(durationMinutes=1.5, year=1800),
            self._record(year=2200),
            self._record(subtitles=[{"file": "subs/en.vtt", "lang": "en-US", "label": "L" * 100}]),
        ]
        for index, record in enumerate(accepted):
            with self.subTest(record=index):
                self._assert_both_accept(record)

    def test_json_schema_integer_semantics_are_canonicalized_before_write(self):
        records = [
            self._record(schemaVersion=1.0, year=2020.0, source={"provider": "TMDb", "id": 42.0}),
            self._record("episode", seasonNumber=1.0, episodeNumber=0.0),
            self._record("music", audioFile="01.mp3", trackNumber=1.0, discNumber=1.0,
                         tracks=[{"audioFile": "01.mp3", "title": "First", "trackNumber": 1.0, "discNumber": 1.0}]),
            self._record("comic", volumeNumber=1.0, pageCount=1.0),
        ]
        with tempfile.TemporaryDirectory() as temporary:
            for index, record in enumerate(records):
                with self.subTest(record=index):
                    normalized = self._assert_both_accept(record)
                    path = Path(temporary) / f"metadata-{index}.json"
                    ingest_media.write_json(path, record)
                    serialized = json.loads(path.read_text(encoding="utf-8"))
                    self.validator.validate(serialized)
                    self.assertEqual(normalized, serialized)
                    for field in ("schemaVersion", "year", "seasonNumber", "episodeNumber", "trackNumber",
                                  "discNumber", "volumeNumber", "pageCount"):
                        if field in serialized:
                            self.assertIs(type(serialized[field]), int, field)
                    if isinstance(serialized.get("source"), dict) and "id" in serialized["source"]:
                        self.assertIs(type(serialized["source"]["id"]), int)
                    for track in serialized.get("tracks", []):
                        for field in ("trackNumber", "discNumber"):
                            if field in track:
                                self.assertIs(type(track[field]), int)

    def test_relative_file_boundary_accepts_nested_path_and_255_characters(self):
        self._assert_both_accept(self._record(videoFile="a" * 255))
        self._assert_both_accept(self._record(videoFile="a" * 5 + "/" + "b" * 249))
        self._assert_both_accept(self._record("music", audioFile="disc 1/track.mp3",
                                              tracks=[{"audioFile": "disc 1/track.mp3", "title": "Track"}]))
        self._assert_both_accept(self._record(subtitles=[{"file": "sub/" + "a" * 249, "lang": "en", "label": "English"}]))

    def test_spaced_isbn_is_canonicalized_by_staging_before_sidecar_validation(self):
        from jsonschema import Draft202012Validator

        spaced_isbn = "978 0 306 40615 7"
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "book.m4b"
            source.write_bytes(b"tiny synthetic audiobook")
            output = root / "library"
            args = type("Args", (), {
                "input": str(source), "output_dir": str(output), "category": "audiobooks",
                "title": "Synthetic Book", "artist": None, "year": None, "overview": "",
                "extract_chapters": False, "author": "Synthetic Author", "narrator": None,
                "isbn": spaced_isbn,
            })()
            ingest_media.stage_command(args)
            path = output / "Podcasts" / "Synthetic Book" / "metadata.json"
            record = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual("9780306406157", record["isbn"])
            Draft202012Validator(self.schema).validate(record)
            self.assertEqual(b"tiny synthetic audiobook", source.read_bytes())

    def test_video_tmdb_overflow_is_rejected_before_transcode_or_publication(self):
        invalid_details = [
            ("title", {"title": "T" * 301}),
            ("originalTitle", {"original_title": "O" * 301}),
            ("overview", {"overview": "O" * 20001}),
            ("genre item", {"genres": [{"name": "G" * 101}]}),
            ("genre count", {"genres": [{"name": f"G{index}"} for index in range(31)]}),
            ("genre duplicate", {"genres": [{"name": "Drama"}, {"name": "Drama"}]}),
            ("cast item", {"credits": {"cast": [{"name": "C" * 201}]}}),
        ]
        for name, changes in invalid_details:
            with self.subTest(name=name), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "source.mkv"
                source.write_bytes(b"tiny synthetic movie source")
                output = root / "library"
                detail = {
                    "title": "Synthetic Film", "original_title": "Synthetic Film",
                    "release_date": "2024-01-02", "overview": "Synthetic overview",
                    "genres": [{"name": "Drama"}], "vote_average": 8.0, "runtime": 90,
                    "credits": {"cast": [{"name": "Synthetic Actor"}]},
                }
                detail.update(changes)

                def fake_tmdb_request(path, *_args, **_kwargs):
                    if path == "search/movie":
                        return {"results": [{"id": 7}]}
                    if path == "movie/7":
                        return detail
                    if path == "configuration":
                        return {"images": {"secure_base_url": "https://image.tmdb.org/",
                                            "poster_sizes": ["w500"], "backdrop_sizes": ["w1280"]}}
                    raise AssertionError(f"unexpected mocked TMDb endpoint: {path}")

                args = VideoCommandTests._args(source, output)
                args.no_tmdb = False
                transcode = mock.Mock()
                limits = {
                    "MEDIA_FFMPEG_THREADS": 1, "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
                    "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60, "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
                    "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
                    "MEDIA_MAX_INPUT_BYTES": 1024**2, "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
                }
                with contextlib.ExitStack() as stack:
                    stack.enter_context(mock.patch.dict(os.environ, {"TMDB_API_KEY": "synthetic-test-key"}))
                    stack.enter_context(mock.patch.object(ingest_media, "load_media_limits", return_value=limits))
                    for patcher in VideoCommandTests._patch_pipeline():
                        stack.enter_context(patcher)
                    stack.enter_context(mock.patch.object(ingest_media, "transcode_video", transcode))
                    stack.enter_context(mock.patch.object(ingest_media, "tmdb_request", side_effect=fake_tmdb_request))
                    with self.assertRaises(ingest_media.IngestError):
                        ingest_media.video_command(args)
                transcode.assert_not_called()
                self.assertEqual(b"tiny synthetic movie source", source.read_bytes())
                self.assertEqual([], list(output.rglob("*.mp4")) if output.exists() else [])
                self.assertEqual([], list(output.rglob("metadata.json")) if output.exists() else [])

    def test_video_tv_zero_episode_is_published_as_a_draft_valid_sidecar(self):
        from jsonschema import Draft202012Validator

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "episode-source.mkv"
            source.write_bytes(b"tiny synthetic episode source")
            output = root / "library"
            args = VideoCommandTests._args(source, output, "tv", 0, 0)
            limits = {
                "MEDIA_FFMPEG_THREADS": 1, "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
                "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60, "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
                "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
                "MEDIA_MAX_INPUT_BYTES": 1024**2, "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
            }
            with contextlib.ExitStack() as stack:
                stack.enter_context(mock.patch.object(ingest_media, "load_media_limits", return_value=limits))
                for patcher in VideoCommandTests._patch_pipeline():
                    stack.enter_context(patcher)
                ingest_media.video_command(args)
            episode_path = output / "Series" / "Example Series (2024)" / "Saison 00" / "S00E00 - Pilot" / "metadata.json"
            episode = json.loads(episode_path.read_text(encoding="utf-8"))
            self.assertEqual(0, episode["episodeNumber"])
            Draft202012Validator(self.schema).validate(episode)
            self.assertEqual(b"tiny synthetic episode source", source.read_bytes())

    def test_stage_rejects_long_audiobook_fields_before_copy_and_accepts_exact_limits(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "book.m4b"
            source.write_bytes(b"tiny synthetic audiobook")
            output = root / "library"
            args = type("Args", (), {
                "input": str(source), "output_dir": str(output), "category": "audiobooks",
                "title": "Synthetic Book", "artist": None, "year": None, "overview": "",
                "extract_chapters": False, "author": "A" * 301, "narrator": None,
                "language": None, "isbn": None,
            })()
            with self.assertRaises(ingest_media.IngestError):
                ingest_media.stage_command(args)
            self.assertEqual(b"tiny synthetic audiobook", source.read_bytes())
            self.assertFalse(output.exists())

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "book.m4b"
            source.write_bytes(b"tiny synthetic audiobook")
            output = root / "library"
            args = type("Args", (), {
                "input": str(source), "output_dir": str(output), "category": "audiobooks",
                "title": "Synthetic Book", "artist": None, "year": None, "overview": "",
                "extract_chapters": False, "author": "A" * 300, "narrator": "N" * 300,
                "language": "l" * 35, "isbn": "978 0 306 40615 7",
            })()
            ingest_media.stage_command(args)
            metadata = json.loads((output / "Podcasts" / "Synthetic Book" / "metadata.json").read_text(encoding="utf-8"))
            self.validator.validate(metadata)
            self.assertEqual("9780306406157", metadata["isbn"])
            self.assertEqual("A" * 300, metadata["author"])
            self.assertEqual("N" * 300, metadata["narrator"])
            self.assertEqual("l" * 35, metadata["language"])

    def test_stage_comic_artist_boundary_and_refusal_preserve_source(self):
        for artist, should_accept in (("A" * 300, True), ("A" * 301, False)):
            with self.subTest(length=len(artist)), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                source = root / "issue.cbz"
                source.write_bytes(b"tiny synthetic comic")
                output = root / "library"
                args = type("Args", (), {
                    "input": str(source), "output_dir": str(output), "category": "comics",
                    "title": "Synthetic Issue", "artist": artist, "year": None,
                    "overview": "Synthetic", "extract_chapters": False,
                })()
                if should_accept:
                    ingest_media.stage_command(args)
                    metadata = json.loads((output / "BD" / "Synthetic Issue" / "metadata.json").read_text(encoding="utf-8"))
                    self.validator.validate(metadata)
                    self.assertEqual(artist, metadata["artist"])
                else:
                    with self.assertRaises(ingest_media.IngestError):
                        ingest_media.stage_command(args)
                    self.assertFalse(output.exists())
                self.assertEqual(b"tiny synthetic comic", source.read_bytes())

    def test_integer_fields_reject_booleans_fractional_nonfinite_and_out_of_bounds(self):
        cases = [
            self._record(schemaVersion=True), self._record(schemaVersion=1.5),
            self._record(year=True), self._record(year=2020.5), self._record(year=math.inf),
            self._record("episode", seasonNumber=True), self._record("episode", seasonNumber=1.5),
            self._record("episode", seasonNumber=1000), self._record("episode", episodeNumber=True),
            self._record("episode", episodeNumber=10000),
            self._record("music", trackNumber=True), self._record("music", trackNumber=10000),
            self._record("music", discNumber=0),
            self._record("music", audioFile="01.mp3", tracks=[{"audioFile": "01.mp3", "title": "First", "trackNumber": 10000}]),
            self._record("comic", volumeNumber=0), self._record("comic", volumeNumber=10000),
            self._record("comic", pageCount=0), self._record("comic", pageCount=100001),
        ]
        for index, record in enumerate(cases):
            with self.subTest(record=index):
                self._assert_both_reject(record)
        # NaN/Inf are not JSON numbers, although Python's validator API can
        # receive them and Draft's number/minimum predicates accept them.
        # Runtime deliberately rejects these non-JSON values before serialization.
        for value in (math.inf, math.nan):
            record = self._record(durationMinutes=value)
            self.assertFalse(list(self.validator.iter_errors(record)))
            with self.assertRaises(ingest_media.IngestError):
                ingest_media._validated_metadata(record)


class MetadataTimestampCycle44Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from jsonschema import Draft202012Validator

        cls.schema = json.loads((PROJECT_ROOT / "ingest-metadata.schema.json").read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(cls.schema)
        cls.validator = Draft202012Validator(cls.schema)

    @staticmethod
    def _record(retrieved_at):
        return {
            "schemaVersion": 1,
            "type": "movie",
            "title": "Synthetic timestamp fixture",
            "videoFile": "synthetic.mp4",
            "source": {"provider": "manual", "retrievedAt": retrieved_at},
        }

    def _assert_both_accept(self, retrieved_at):
        record = self._record(retrieved_at)
        self.validator.validate(record)
        normalized = ingest_media._validated_metadata(record)
        self.assertEqual(retrieved_at, normalized["source"]["retrievedAt"])

    def test_rfc3339_timestamp_profile_accepts_z_and_numeric_offsets(self):
        for value in (
            "2026-12-13T04:00:00Z",
            "2026-12-13T04:00:00+05:30",
            "2026-12-13T04:00:00-04:00",
            "2026-12-13T04:00:00+23:59",
            "2026-12-13t04:00:00z",
            "2026-12-13T04:00:00.123456789+00:00",
        ):
            with self.subTest(value=value):
                self._assert_both_accept(value)

    def test_timestamp_without_offset_and_invalid_clock_offsets_are_rejected(self):
        from jsonschema import ValidationError

        rejected = (
            "2026-12-13T04:00:00",       # local naive timestamp
            "2026-12-13 04:00:00Z",      # RFC3339 requires T/t
            "2026-12-13T04:00:00Z\n",   # the full-value pattern rejects trailing text
            "2026-12-13T24:00:00Z",      # fromisoformat alone rolls this to tomorrow
            "2026-12-13T04:60:00Z",      # minute outside 00–59
            "2026-12-13T04:00:60Z",      # ordinary second outside 00–59
            "2026-12-13T04:00:00+24:00", # offset hour outside 00–23
            "2026-12-13T04:00:00+02:60", # offset minute outside 00–59
            "2026-13-13T04:00:00Z",      # invalid month
            "0000-01-01T00:00:00Z",      # unsupported year zero in Python datetime
        )
        for value in rejected:
            with self.subTest(value=value):
                record = self._record(value)
                with self.assertRaises(ValidationError):
                    self.validator.validate(record)
                with self.assertRaises(ingest_media.IngestError):
                    ingest_media._validated_metadata(record)

    def test_impossible_calendar_date_is_rejected_by_runtime_not_format_annotation(self):
        value = "2023-02-29T04:00:00Z"
        record = self._record(value)
        # The schema's lexical pattern cannot prove a real calendar date and
        # date-time remains an annotation unless a checker is installed.
        self.validator.validate(record)
        with self.assertRaises(ingest_media.IngestError):
            ingest_media._validated_metadata(record)

    def test_rfc3339_leap_second_is_excluded_as_an_intentional_stdlib_limit(self):
        from datetime import datetime
        from jsonschema import ValidationError

        # Python datetime cannot represent second=60; the runtime profile and
        # schema pattern deliberately reject leap seconds instead of
        # approximating them as :59 or rolling them into the next minute.
        for value in (
            "1990-12-31T23:59:60Z",  # explicit RFC 3339 §5.8 example
            "2016-12-31T23:59:60Z",  # leap second listed in Appendix D
        ):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    datetime.fromisoformat(value[:-1] + "+00:00")
                record = self._record(value)
                with self.assertRaises(ValidationError):
                    self.validator.validate(record)
                with self.assertRaises(ingest_media.IngestError):
                    ingest_media._validated_metadata(record)

    def test_mocked_tmdb_video_producer_writes_a_valid_timestamp_sidecar(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.mkv"
            source.write_bytes(b"tiny synthetic video source")
            output = root / "library"
            args = VideoCommandTests._args(source, output)
            args.title = "Synthetic Film"
            args.year = 2024
            args.no_tmdb = False
            limits = {
                "MEDIA_FFMPEG_THREADS": 1,
                "MEDIA_FFMPEG_CPU_QUOTA_PERCENT": 30,
                "MEDIA_FFMPEG_TIMEOUT_SECONDS": 60,
                "MEDIA_FFMPEG_MEMORY_LIMIT_BYTES": 256 * 1024**2,
                "MEDIA_FFMPEG_HOST_MIN_AVAILABLE_BYTES": 512 * 1024**2,
                "MEDIA_MAX_INPUT_BYTES": 1024**2,
                "MEDIA_MAX_OUTPUT_BYTES": 1024**2,
            }
            detail = {
                "id": 7,
                "title": "Synthetic Film",
                "original_title": "Synthetic Film",
                "release_date": "2024-01-02",
                "overview": "Synthetic overview",
                "genres": [{"name": "Drama"}],
                "vote_average": 8.0,
                "runtime": 90,
                "credits": {"cast": [{"name": "Synthetic Actor"}]},
            }

            def fake_tmdb_request(path, *_args, **_kwargs):
                if path == "search/movie":
                    return {"results": [{"id": 7}]}
                if path == "movie/7":
                    return detail
                if path == "configuration":
                    return {"images": {
                        "secure_base_url": "https://image.tmdb.org/",
                        "poster_sizes": [],
                        "backdrop_sizes": [],
                    }}
                raise AssertionError(f"unexpected mocked TMDb endpoint: {path}")

            with contextlib.ExitStack() as stack:
                stack.enter_context(mock.patch.dict(os.environ, {"TMDB_API_KEY": "synthetic-test-key"}))
                stack.enter_context(mock.patch.object(ingest_media, "load_media_limits", return_value=limits))
                for patcher in VideoCommandTests._patch_pipeline():
                    stack.enter_context(patcher)
                stack.enter_context(mock.patch.object(
                    ingest_media, "tmdb_request", side_effect=fake_tmdb_request,
                ))
                ingest_media.video_command(args)

            self.assertEqual(b"tiny synthetic video source", source.read_bytes())
            sidecar_path = output / "Films" / "Synthetic Film (2024)" / "metadata.json"
            record = json.loads(sidecar_path.read_text(encoding="utf-8"))
            self.assertEqual("TMDb", record["source"]["provider"])
            self.assertRegex(record["source"]["retrievedAt"], r"[Tt].*(?:[Zz]|[+-][0-9]{2}:[0-9]{2})$")
            self.validator.validate(record)
            ingest_media._validated_metadata(record)


if __name__ == "__main__":
    unittest.main()
