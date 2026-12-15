#!/usr/bin/env python3
"""Wait for a configured IPv4 address before starting a service that binds it."""

import argparse
import errno
import ipaddress
import math
import socket
import time


def wait_for_address(address, timeout, *, bind=socket.socket, clock=time.monotonic, sleep=time.sleep):
    ip = str(ipaddress.IPv4Address(address))
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("Le délai doit être positif.")
    deadline = clock() + timeout
    while True:
        try:
            with bind(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.bind((ip, 0))
            return True
        except OSError as error:
            if error.errno != errno.EADDRNOTAVAIL:
                raise
        remaining = deadline - clock()
        if remaining <= 0:
            return False
        sleep(min(2, remaining))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--address", required=True)
    parser.add_argument("--timeout", type=float, default=120)
    args = parser.parse_args()
    try:
        if wait_for_address(args.address, args.timeout):
            return 0
    except (ValueError, OSError):
        print("Impossible de vérifier l’adresse réseau configurée.", flush=True)
        return 1
    print("Adresse réseau indisponible après le délai prévu.", flush=True)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
