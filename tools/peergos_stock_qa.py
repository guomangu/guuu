#!/usr/bin/env python3
"""Run a fresh, resource-limited local Peergos 1.46 QA instance.

Requires Linux cgroup v2, a working user systemd manager, Java 17+, and iproute2.
The official JAR must already be cached. No production service is contacted.
Run one instance at a time unless the host has sufficient free memory.
"""
from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import os
from pathlib import Path, PurePosixPath
import secrets
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import zipfile

JAR_SHA256 = "35be6854eac1282b9e057967b45c6eff44ddeb1e1ec0cd508fc566e49efe5bb4"
DEFAULT_JAR = Path.home() / ".cache/guuu-stock-qa/Peergos-1.46.0.jar"
PORTS = {"a": 18991, "b": 18992}
MEMORY_MAX = 768 * 1024 * 1024
CPU_MAX = 0.75
MIN_AVAILABLE = MEMORY_MAX + 1024 * 1024 * 1024
MAX_WEBROOT_BYTES = 64 * 1024 * 1024
SOURCE_URL = "https://github.com/Peergos/web-ui/releases/tag/v1.46.0"


class QAError(RuntimeError):
    """A safe, user-facing refusal or startup failure."""


def verify_jar(path: Path) -> None:
    path = Path(path)
    if path.is_symlink() or not path.is_file():
        raise QAError("JAR absent ou lien symbolique.")
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != JAR_SHA256:
        raise QAError("Le JAR ne correspond pas au SHA-256 officiel Peergos 1.46.0.")


def extract_webroot(jar: Path, destination: Path) -> None:
    """Extract only the signed-by-digest release webroot into a new directory."""
    verify_jar(jar)
    destination = Path(destination)
    if destination.exists() or destination.is_symlink():
        raise QAError("Le répertoire webroot doit être inexistant.")
    with zipfile.ZipFile(jar) as archive:
        entries = [item for item in archive.infolist() if item.filename.startswith("webroot/") and not item.is_dir()]
        if not entries or len(entries) > 10000 or sum(item.file_size for item in entries) > MAX_WEBROOT_BYTES:
            raise QAError("Contenu webroot invalide ou trop volumineux.")
        names = set()
        for item in entries:
            relative = item.filename.removeprefix("webroot/")
            parts = PurePosixPath(relative).parts
            mode = item.external_attr >> 16
            if (not parts or relative.startswith("/") or "\\" in relative or
                any(part in (".", "..") for part in parts) or
                stat.S_ISLNK(mode) or relative in names):
                raise QAError("Entrée webroot non sûre.")
            names.add(relative)
        if not {"index.html", "init-sw.js"}.issubset(names):
            raise QAError("Le webroot officiel est incomplet.")
        destination.mkdir(mode=0o700)
        for item in entries:
            target = destination / item.filename.removeprefix("webroot/")
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with archive.open(item) as source, target.open("xb") as out:
                shutil.copyfileobj(source, out, length=64 * 1024)


def verify_cgroup(root: Path = Path("/sys/fs/cgroup"),
                  proc_cgroup: Path = Path("/proc/self/cgroup")) -> Path:
    """Check the effective cgroup v2 controls in the process about to exec Java."""
    try:
        lines = proc_cgroup.read_text(encoding="ascii").splitlines()
        paths = [line[3:] for line in lines if line.startswith("0::")]
        if len(paths) != 1 or not paths[0].startswith("/") or ".." in PurePosixPath(paths[0]).parts:
            raise ValueError()
        group = root / paths[0].lstrip("/")
        memory = int((group / "memory.max").read_text().strip())
        swap = int((group / "memory.swap.max").read_text().strip())
        quota, period = map(int, (group / "cpu.max").read_text().split())
        if not 0 < memory <= MEMORY_MAX or swap != 0 or period <= 0 or not 0 < quota / period <= CPU_MAX:
            raise ValueError()
        return group
    except (OSError, ValueError, ZeroDivisionError):
        raise QAError("Limites cgroup v2 mémoire, swap ou CPU absentes ou insuffisantes.") from None


def build_java_command(jar: Path, state_dir: Path, port: int, proxy_port: int | None = None) -> list[str]:
    if port not in PORTS.values():
        raise QAError("Port HTTP de recette invalide.")
    proxy_port = proxy_port if proxy_port is not None else port + 1000
    if not 1024 <= proxy_port <= 65535 or proxy_port in PORTS.values():
        raise QAError("Port interne de recette invalide.")
    return [
        shutil.which("java") or "java", "-Xmx512m", "-XX:ActiveProcessorCount=1",
        "-Djava.io.tmpdir=" + str(state_dir / "tmp"),
        "-Duser.home=" + str(state_dir / "home"), "-jar", str(jar), "pki-init",
        "-listen-host", "127.0.0.1", "-port", str(port),
        "-proxy-target", "/ip4/127.0.0.1/tcp/" + str(proxy_port),
        # Peergos PathUtil.get strips a leading slash. The process runs with
        # cwd=state_dir, so use the relative path to the extracted webroot.
        "-useIPFS", "false", "-webroot", "webroot",
        "-enable-gc", "false", "-handler-threads", "32", "-max-daily-signups", "20",
    ]


def build_scope_command(script: Path, instance: str, state_dir: Path, jar: Path, unit: str) -> list[str]:
    return [
        "systemd-run", "--user", "--scope", "--quiet", "--unit=" + unit,
        "--property=MemoryMax=768M", "--property=MemorySwapMax=0",
        "--property=CPUQuota=75%", "--property=TasksMax=256",
        "--property=IPAddressDeny=any", "--property=IPAddressAllow=localhost",
        "--property=RuntimeMaxSec=4h", "--",
        sys.executable, "-B", str(script), "_inside", "--instance", instance,
        "--state-dir", str(state_dir), "--jar", str(jar), "--unit", unit,
    ]


def verify_network_filter(unit: str) -> None:
    """Require the declared filter and test it using only a local interface."""
    try:
        result = subprocess.run(
            ["systemctl", "--user", "show", unit, "-p", "IPAddressAllow", "-p", "IPAddressDeny"],
            capture_output=True, text=True, timeout=5, check=True,
        )
        props = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
        if not all(token in props.get("IPAddressAllow", "") for token in ("127.0.0.0/8", "::1/128")):
            raise ValueError()
        if not all(token in props.get("IPAddressDeny", "") for token in ("0.0.0.0/0", "::/0")):
            raise ValueError()
        result = subprocess.run(["ip", "-j", "address", "show"], capture_output=True,
                                text=True, timeout=5, check=True)
        interfaces = json.loads(result.stdout)
        addresses = [
            entry["local"] for interface in interfaces if interface.get("ifname") != "lo"
            for entry in interface.get("addr_info", [])
            if entry.get("family") == "inet" and entry.get("scope") == "global"
        ]
        if not addresses:
            raise ValueError()
        # A bound, non-listening socket reserves a port on this host. A refused
        # connection indicates the filter is ineffective. No remote host is used.
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reserved:
            reserved.bind((addresses[0], 0))
            target = reserved.getsockname()
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.settimeout(0.6)
                try:
                    probe.connect(target)
                except (TimeoutError, PermissionError):
                    return
                except OSError:
                    raise ValueError() from None
        raise ValueError()
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        raise QAError("Filtrage réseau local non confirmé. Aucune JVM démarrée.") from None


def available_memory() -> int:
    try:
        for line in Path("/proc/meminfo").read_text().splitlines():
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) * 1024
    except (OSError, ValueError, IndexError):
        pass
    raise QAError("Mémoire disponible impossible à vérifier.")


def free_port(port: int | None = None) -> int:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            # Permit a recently closed listener's TIME_WAIT sockets. An
            # existing listening socket still prevents this bind on Linux.
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("127.0.0.1", port or 0))
            return sock.getsockname()[1]
    except OSError:
        raise QAError("Port local occupé ou indisponible.") from None


def bootstrapped(log_path: Path) -> bool:
    with log_path.open("rb") as stream:
        stream.seek(0, os.SEEK_END)
        stream.seek(max(0, stream.tell() - 2 * 1024 * 1024))
        tail = stream.read(2 * 1024 * 1024)
    if b'Exception in thread "main"' in tail:
        raise QAError("Initialisation PKI interrompue. Consultez le journal privé de recette.")
    return b"Peergos user identity hash:" in tail


def is_loopback_listener(host: str) -> bool:
    """Accept the requested IPv4 address, IPv6 loopback, and its mapped form."""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return str(address) in ("127.0.0.1", "::1")


def owns_listener(unit: str, port: int) -> bool:
    """Confirm the HTTP listener belongs to this scope before probing it."""
    try:
        result = subprocess.run(
            ["systemctl", "--user", "show", unit, "-p", "ControlGroup", "--value"],
            capture_output=True, text=True, timeout=5, check=True,
        )
        group = result.stdout.strip()
        if not group.startswith("/") or ".." in PurePosixPath(group).parts or PurePosixPath(group).name != unit:
            return False
        listeners = []
        for family, table in ((socket.AF_INET, "/proc/net/tcp"), (socket.AF_INET6, "/proc/net/tcp6")):
            for line in Path(table).read_text().splitlines()[1:]:
                fields = line.split()
                address, hex_port = fields[1].split(":")
                if fields[3] != "0A" or int(hex_port, 16) != port:
                    continue
                words = [int(address[i:i + 8], 16) for i in range(0, len(address), 8)]
                packed = b"".join(struct.pack("=I", word) for word in words)
                host = socket.inet_ntop(family, packed)
                if not is_loopback_listener(host):
                    raise QAError("Adresse d’écoute HTTP non autorisée pour la recette.")
                listeners.append(fields[9])
        if not listeners:
            return False
        # A listener can appear between reading the process list and the
        # socket table. Refresh the scope's descriptors once before refusing.
        for attempt in range(2):
            pids = (Path("/sys/fs/cgroup") / group.lstrip("/") / "cgroup.procs").read_text().split()
            inodes = set()
            for pid in pids:
                try:
                    for fd in (Path("/proc") / pid / "fd").iterdir():
                        try:
                            target = os.readlink(fd)
                            if target.startswith("socket:[") and target.endswith("]"):
                                inodes.add(target[8:-1])
                        except OSError:
                            pass
                except OSError:
                    pass
            if all(inode in inodes for inode in listeners):
                return True
            if attempt == 0:
                time.sleep(0.1)
        raise QAError("Socket HTTP présent, mais inode non détenu par le scope de recette.")
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return False


def inside(args: argparse.Namespace) -> int:
    group = verify_cgroup()
    if group.name != args.unit or not args.unit.startswith("guuu-stock-qa-") or not args.unit.endswith(".scope"):
        raise QAError("Le processus n’est pas dans le scope de recette attendu.")
    verify_network_filter(args.unit)
    if available_memory() < MIN_AVAILABLE:
        raise QAError("Mémoire disponible insuffisante pour la recette.")
    verify_jar(args.jar)
    config = json.loads((args.state_dir / "runtime.json").read_text(encoding="utf-8"))
    port = PORTS[args.instance]
    if config.get("port") != port or not isinstance(config.get("proxyPort"), int):
        raise QAError("Configuration de recette invalide.")
    command = build_java_command(args.jar, args.state_dir, port, config["proxyPort"])
    os.execvpe(command[0], command, os.environ)
    return 1


def stop_scope(unit: str, process: subprocess.Popen | None) -> None:
    # Stop only the uniquely named scope created by this invocation.
    if not unit.startswith("guuu-stock-qa-") or not unit.endswith(".scope"):
        raise QAError("Nom de scope de recette invalide.")
    try:
        stopped = subprocess.run(["systemctl", "--user", "stop", unit], capture_output=True,
                                 timeout=20, check=False).returncode == 0
        if not stopped:
            subprocess.run(["systemctl", "--user", "kill", "--kill-whom=all", "--signal=KILL", unit],
                           capture_output=True, timeout=10, check=False)
            subprocess.run(["systemctl", "--user", "stop", unit], capture_output=True, timeout=10, check=False)
    except (OSError, subprocess.TimeoutExpired):
        pass  # The process group is also terminated below if still running.
    if process is not None:
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=5)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()


def run(args: argparse.Namespace) -> int:
    jar = args.jar.absolute()
    state = args.state_dir.absolute()
    if state.exists() or state.is_symlink() or state.resolve() != state or not state.parent.is_dir():
        raise QAError("Choisissez un nouveau répertoire de recette sans lien symbolique.")
    if not all(shutil.which(name) for name in ("java", "systemd-run", "systemctl", "ip")):
        raise QAError("Java, systemd et iproute2 sont requis.")
    if available_memory() < MIN_AVAILABLE:
        raise QAError("Mémoire disponible insuffisante pour la recette.")
    verify_jar(jar)
    port = PORTS[args.instance]
    free_port(port)
    proxy_port = free_port()
    while proxy_port in PORTS.values():
        proxy_port = free_port()
    os.umask(0o077)
    state.mkdir(mode=0o700)
    for name in ("data", "home", "tmp"):
        (state / name).mkdir(mode=0o700)
    local_jar = state / "Peergos.jar"
    with jar.open("rb") as source, local_jar.open("xb") as target:
        shutil.copyfileobj(source, target, length=1024 * 1024)
    verify_jar(local_jar)
    extract_webroot(local_jar, state / "webroot")
    (state / "runtime.json").write_text(json.dumps({"port": port, "proxyPort": proxy_port}), encoding="utf-8")
    unit = "guuu-stock-qa-" + uuid.uuid4().hex + ".scope"
    env = {"PATH": os.environ.get("PATH", os.defpath), "LANG": "C.UTF-8",
           "HOME": str(state / "home"), "TMPDIR": str(state / "tmp"),
           "PEERGOS_PATH": str(state / "data"),
           "peergos.password": secrets.token_urlsafe(32),
           "pki.keygen.password": secrets.token_urlsafe(32),
           "pki.keyfile.password": secrets.token_urlsafe(32)}
    for name in ("XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"):
        if name in os.environ:
            env[name] = os.environ[name]
    command = build_scope_command(Path(__file__).resolve(), args.instance, state, local_jar, unit)
    process = None
    def interrupt(_signum, _frame):
        raise KeyboardInterrupt
    previous = {sig: signal.signal(sig, interrupt) for sig in (signal.SIGINT, signal.SIGTERM)}
    try:
        with (state / "start.log").open("xb") as log:
            process = subprocess.Popen(command, cwd=state, env=env, stdout=log,
                                       stderr=subprocess.STDOUT, start_new_session=True)
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            deadline = time.monotonic() + 180
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise QAError("Démarrage interrompu. Consultez le journal privé de recette.")
                try:
                    if owns_listener(unit, port):
                        # Stock Peergos routes its web UI by the localhost host name.
                        with opener.open(f"http://localhost:{port}/init-sw.js", timeout=2) as response:
                            if response.status == 200 and bootstrapped(state / "start.log"):
                                break
                except (OSError, urllib.error.URLError):
                    pass
                time.sleep(1)
            else:
                raise QAError("Délai de démarrage dépassé. Consultez le journal privé de recette.")
            print(f"Recette {args.instance} disponible sur http://localhost:{port}/", flush=True)
            print("Ctrl+C pour arrêter. Les données privées restent dans le répertoire choisi.", flush=True)
            while process.poll() is None:
                time.sleep(1)
            raise QAError("Le serveur de recette s’est arrêté. Consultez son journal privé.")
    except KeyboardInterrupt:
        return 0
    finally:
        for sig in previous:
            signal.signal(sig, signal.SIG_IGN)
        try:
            stop_scope(unit, process)
        finally:
            for sig, handler in previous.items():
                signal.signal(sig, handler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, epilog="Source officielle : " + SOURCE_URL)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("run", "_inside"):
        sub = commands.add_parser(name, help="Démarrer une instance neuve" if name == "run" else "Interne, réservé au scope")
        sub.add_argument("--instance", choices=tuple(PORTS), required=True)
        sub.add_argument("--state-dir", type=Path, required=True, help="nouveau répertoire privé")
        sub.add_argument("--jar", type=Path, default=DEFAULT_JAR)
        if name == "_inside":
            sub.add_argument("--unit", required=True)
    args = parser.parse_args(argv)
    try:
        return inside(args) if args.command == "_inside" else run(args)
    except (QAError, OSError, ValueError, zipfile.BadZipFile) as exc:
        print("Recette refusée : " + str(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
