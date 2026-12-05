#!/usr/bin/env python3
"""Bounded deployment probes; never dump nginx configuration or response bodies."""
import json
from pathlib import Path
import re
import subprocess
import sys
import time

HOST = "cook.huckaby.family"
SITE = f"/etc/nginx/sites-available/{HOST}"
LINK = f"/etc/nginx/sites-enabled/{HOST}"


def verify_config(config: str) -> None:
    sections = re.split(r"(?m)^# configuration file (.+):\s*$", config)
    matching = {}
    for index in range(1, len(sections), 2):
        filename = sections[index]
        # Ignore comments; do not mistake include paths/comments for a server_name.
        contents = re.sub(r"(?m)#.*$", "", sections[index + 1])
        name_groups = re.findall(r"\bserver_name\s+([^;]+);", contents)
        if any(HOST in names.split() for names in name_groups):
            matching[filename] = contents
    if not matching:
        raise ValueError(f"nginx -T did not include a server_name for {HOST}; check sites-enabled inclusion.")
    if len(matching) != 1 or next(iter(matching)) not in {SITE, LINK}:
        raise ValueError("Unexpected/duplicate Cook virtual host in: " + ", ".join(matching))
    contents = next(iter(matching.values()))
    if not re.search(r"\blisten\s+(?:\[::\]:)?443\b", contents):
        raise ValueError("Cook virtual host has no HTTPS listener.")
    if not re.search(r"\bproxy_pass\s+http://127\.0\.0\.1:3104\s*;", contents):
        raise ValueError("Cook virtual host does not proxy to 127.0.0.1:3104.")


def probe(label, url, kind, resolve=None, *, attempts=20, runner=None, sleeper=None):
    runner = runner or subprocess.run
    sleeper = sleeper or time.sleep
    command = ["curl", "--silent", "--show-error", "--noproxy", "*",
               "--connect-timeout", "1", "--max-time", "3",
               "--write-out", "\n%{http_code}\n%{redirect_url}"]
    if resolve:
        command += ["--resolve", resolve]
    command += [url]
    for attempt in range(1, attempts + 1):
        detail = ""
        try:
            result = runner(command, capture_output=True, text=True, timeout=5)
            parts = result.stdout.rsplit("\n", 2)
            body, status, redirect = parts if len(parts) == 3 else ("", "unknown", "")
            valid = False
            if result.returncode:
                detail = f"curl exit {result.returncode}: {result.stderr.strip()[:200]}"
            else:
                detail = f"HTTP {status}; response did not match expected Cook {kind}"
                if kind == "health" and status == "200":
                    try:
                        payload = json.loads(body)
                        valid = isinstance(payload, dict) and payload.get("app") == "Cook" and payload.get("status") == "ok"
                    except ValueError:
                        pass
                elif kind == "page":
                    valid = status == "200" and "<title>Cook</title>" in body
                elif kind == "redirect":
                    valid = status == "301" and redirect == f"https://{HOST}/"
            if valid:
                print(f"{label}: passed (HTTP {status}, attempt {attempt}/{attempts})", flush=True)
                return True
        except subprocess.TimeoutExpired:
            detail = "curl exceeded its 5-second process timeout"
        print(f"{label}: attempt {attempt}/{attempts}: {detail}", file=sys.stderr, flush=True)
        if attempt < attempts:
            sleeper(1)
    print(f"FAILED: {label} at {url}. Check Cook nginx logs and the default vhost; "
          "a persistent 404 with empty Cook logs suggests another vhost answered.",
          file=sys.stderr, flush=True)
    return False


def main():
    if len(sys.argv) != 2 or sys.argv[1] not in {"config", "backend", "https"}:
        raise SystemExit("Usage: verify_proxy.py config|backend|https")
    if sys.argv[1] == "config":
        try:
            result = subprocess.run(["nginx", "-T"], capture_output=True, text=True, timeout=15)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise SystemExit("Could not finish inspecting nginx configuration; run nginx -t for diagnostics.") from error
        if result.returncode:
            raise SystemExit("Cannot inspect nginx configuration. Run nginx -t for diagnostics.")
        try:
            verify_config(result.stdout)
        except ValueError as error:
            raise SystemExit(str(error)) from error
        print("Cook virtual host is present in nginx's parsed configuration (disk configuration, not worker readiness).")
        return
    if sys.argv[1] == "backend":
        checks = [("Backend health", "http://127.0.0.1:3104/api/health", "health", None)]
    else:
        checks = [
            ("HTTPS health", f"https://{HOST}/api/health", "health", f"{HOST}:443:127.0.0.1"),
            ("HTTPS recipe page", f"https://{HOST}/recipes/R0001", "page", f"{HOST}:443:127.0.0.1"),
            ("HTTP redirect", f"http://{HOST}/", "redirect", f"{HOST}:80:127.0.0.1"),
        ]
    for check in checks:
        if not probe(*check):
            raise SystemExit(1)


if __name__ == "__main__":
    main()
