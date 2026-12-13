"""Store the Trybit keys in the payment settings without printing them, then recreate only the payment service.

Input: one JSON object on stdin with apiKey, shopId and secretKey. Trybit is never switched on here:
TRYBIT_ENABLED is added as false when missing, and an existing value is kept.
"""
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time

SETTINGS = Path("/opt/royal-payment-secrets/provider.env")
BACKUPS = Path("/opt/royal-private-config-backups")
CONTAINER = "royal-payments-1"
KEY = re.compile(r"[A-Za-z0-9._:/+=-]{16,512}")
SHOP = re.compile(r"[A-Za-z0-9_-]{1,128}")
NAMES = ("TRYBIT_API_KEY", "TRYBIT_SHOP_ID", "TRYBIT_SECRET_KEY")


def read_input():
    raw = sys.stdin.buffer.read(4097)
    if len(raw) > 4096:
        raise ValueError("Input too large")
    data = json.loads(raw.decode("ascii"))
    if not isinstance(data, dict) or set(data) != {"apiKey", "shopId", "secretKey"}:
        raise ValueError("Unexpected input")
    if not KEY.fullmatch(data["apiKey"]) or not KEY.fullmatch(data["secretKey"]) or not SHOP.fullmatch(data["shopId"]):
        raise ValueError("Invalid key format")
    return {"TRYBIT_API_KEY": data["apiKey"], "TRYBIT_SHOP_ID": data["shopId"], "TRYBIT_SECRET_KEY": data["secretKey"]}


def updated(original, values):
    pattern = re.compile(r"^[ \t]*(?:export[ \t]+)?(?:" + "|".join(NAMES) + r")(?:_FILE)?[ \t]*=")
    kept = "".join(line for line in original.splitlines(keepends=True) if not pattern.match(line))
    text = kept.rstrip("\r\n") + "\n" + "".join(name + "=" + values[name] + "\n" for name in NAMES)
    if not re.search(r"(?m)^[ \t]*(?:export[ \t]+)?TRYBIT_ENABLED[ \t]*=", text):
        text += "TRYBIT_ENABLED=false\n"
    return text


def write_atomic(path, data, owner):
    fd, temporary = tempfile.mkstemp(prefix=".trybit-env-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(data); file.flush(); os.fsync(file.fileno())
            os.fchown(file.fileno(), owner.st_uid, owner.st_gid)
            os.fchmod(file.fileno(), stat.S_IMODE(owner.st_mode))
        os.replace(temporary, path); temporary = None
        directory = os.open(path.parent, os.O_RDONLY)
        try: os.fsync(directory)
        finally: os.close(directory)
    finally:
        if temporary is not None: os.unlink(temporary)


def run(args, **options):
    return subprocess.run(args, check=True, capture_output=True, text=True, timeout=180, **options).stdout


def recreate():
    labels = json.loads(run(["docker", "inspect", CONTAINER]))[0]["Config"]["Labels"]
    files = labels["com.docker.compose.project.config_files"].split(",")
    workdir = labels["com.docker.compose.project.working_dir"]
    run(["docker", "compose", *[v for name in files for v in ["-f", name]], "up", "-d", "--no-deps", "--force-recreate", "--no-build", "payments"], cwd=workdir)
    deadline = time.time() + 120
    while time.time() < deadline:
        state = json.loads(run(["docker", "inspect", CONTAINER]))[0]["State"]
        health = state.get("Health", {}).get("Status")
        if health == "healthy":
            return True
        if not state.get("Running") or health == "unhealthy":
            return False
        time.sleep(3)
    return False


def running_matches(values):
    environment = json.loads(run(["docker", "inspect", CONTAINER]))[0]["Config"]["Env"]
    actual = dict(entry.split("=", 1) for entry in environment)
    return all(hashlib.sha256(actual.get(n, "").encode()).digest() == hashlib.sha256(values[n].encode()).digest() for n in NAMES)


def main():
    if os.geteuid() != 0:
        raise ValueError("Run as root")
    values = read_input()
    lock = os.open(SETTINGS.with_name(".trybit-config.lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        source = SETTINGS.lstat()
        if not stat.S_ISREG(source.st_mode) or source.st_size > 1048576 or stat.S_IMODE(source.st_mode) & 0o077:
            raise ValueError("Invalid settings file")
        original = SETTINGS.read_bytes()
        BACKUPS.mkdir(mode=0o700, parents=True, exist_ok=True)
        folder = BACKUPS.lstat()
        if not stat.S_ISDIR(folder.st_mode) or folder.st_mode & 0o077 or folder.st_uid != os.geteuid():
            raise ValueError("Invalid private backup directory")
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        backup_fd, _ = tempfile.mkstemp(prefix="trybit-" + stamp + "-", suffix=".env", dir=BACKUPS)
        with os.fdopen(backup_fd, "wb") as file:
            file.write(original); file.flush(); os.fsync(file.fileno())
        write_atomic(SETTINGS, updated(original.decode("utf8"), values).encode("utf8"), source)
        if recreate() and running_matches(values):
            print("Ключи Trybit сохранены, платёжный сервис перезапущен и работает. Trybit остаётся выключенным для игроков.")
            return
        # The service did not start with the new keys: put the previous settings back and start it again.
        write_atomic(SETTINGS, original, source)
        restored = recreate()
        print("Платёжный сервис не принял ключи. Прежние настройки возвращены" + ("." if restored else ", но сервис не поднялся: нужна проверка на сервере."), file=sys.stderr)
        sys.exit(1)
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as error:
        print("Ключи не сохранены: " + type(error).__name__ + ". Проверь ввод и состояние сервера.", file=sys.stderr)
        sys.exit(1)
