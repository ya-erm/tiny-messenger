"""Keep the live and previous Tiny Messenger deployments on vm-2."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import urllib.request


UNIT = "tiny-messenger-vm2.service"
RELEASE = re.compile(r"/opt/tiny-messenger-vm2-[0-9a-f]{40}")
FILES = {".next", "docker-entrypoint.sh", "next.config.ts", "node_modules",
         "package.json", "prisma", "prisma.config.ts", "public", "scripts", "src"}


def history(config):
    # systemctl cat emits the drop-ins in application order. A rollback may
    # reference a release more than once. Never scan /opt for candidates.
    paths = re.findall(r"^WorkingDirectory=(.+)$", config, re.M)
    return list(dict.fromkeys(Path(p) for p in reversed(paths) if RELEASE.fullmatch(p)))


def systemctl(*args):
    return subprocess.check_output(["systemctl", *args, UNIT], text=True).strip()


def check_live(current):
    pid = systemctl("show", "--value", "-p", "MainPID")
    if (not pid.isdigit() or pid == "0" or systemctl("is-active") != "active"
            or systemctl("show", "--value", "-p", "WorkingDirectory") != str(current)
            or Path(f"/proc/{pid}/cwd").resolve(strict=True) != current):
        raise RuntimeError("Deployment changed or service inactive")
    return pid


def api(route):
    with urllib.request.urlopen("http://127.0.0.1:3138/api/" + route, timeout=5) as response:
        return json.load(response)["data"]


def validate(path):
    if path.is_symlink() or not path.is_dir() or path.stat().st_uid != 0:
        raise RuntimeError(f"Unexpected directory: {path}")
    if {p.name for p in path.iterdir()} != FILES or not (path / ".next/BUILD_ID").is_file():
        raise RuntimeError(f"Unexpected release layout: {path}")
    package = json.loads((path / "package.json").read_text())
    if package["name"] != "esp32-messenger":
        raise RuntimeError(f"Unexpected package: {path}")
    return package["version"]


def prune(apply):
    releases = history(systemctl("cat"))
    if len(releases) < 2:
        raise RuntimeError("Cannot identify rollback release")
    current, previous, *older = releases
    pid = check_live(current)
    version = validate(current)
    validate(previous)
    if api("health")["status"] != "healthy" or api("version")["version"] != version:
        raise RuntimeError("Unhealthy or mismatched release")
    print("Keep", current, previous)
    protected = [(p / "node_modules").resolve(strict=True) for p in (current, previous)]
    for cwd in Path("/proc").glob("[0-9]*/cwd"):
        try:
            protected.append(Path(os.readlink(cwd)))
        except (FileNotFoundError, ProcessLookupError):
            pass
    mounts = [Path(line.split()[4]) for line in Path("/proc/self/mountinfo").read_text().splitlines()]
    for path in older:
        if not path.exists():
            continue
        validate(path)
        if any(p.is_relative_to(path) for p in protected + mounts):
            print("In use", path)
            continue
        if apply:
            if check_live(current) != pid or history(systemctl("cat")) != releases:
                raise RuntimeError("Service restarted or deployment changed")
            shutil.rmtree(path)
        print("Removed" if apply else "Would remove", path, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with open("/run/retain-tiny-messenger-vm2.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        prune(args.apply)
