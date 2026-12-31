"""Check the unsigned HAP produced by DevEco before publishing it."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import zipfile


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "entry/build/default/outputs/default/entry-default-unsigned.hap"
HOST_PATH = re.compile(rb"(?:/(?:Users|home|Applications|private/var/folders)/|[A-Za-z]:[\\/]Users[\\/])")


def check(hap):
    expected = json.loads((ROOT / "AppScope/app.json5").read_text(encoding="utf-8"))["app"]
    issues = []
    with zipfile.ZipFile(hap) as package:
        app = json.loads(package.read("module.json"))["app"]
        for key in ("bundleName", "versionCode", "versionName"):
            if app.get(key) != expected[key]:
                issues.append(f"unexpected {key}")
        if app.get("buildMode") != "release" or app.get("debug", False):
            issues.append("expected a non-debug release build")

        # Hvigor's unsigned output ends its last local entry immediately before
        # the central directory. A HAP signature block occupies this gap.
        last = max(package.infolist(), key=lambda entry: entry.header_offset)
        with hap.open("rb") as binary:
            binary.seek(last.header_offset + 26)
            name_len, extra_len = struct.unpack("<HH", binary.read(4))
            end = last.header_offset + 30 + name_len + extra_len + last.compress_size
        if end != package.start_dir:
            issues.append("possible signature or additional data before ZIP directory")

        for entry in package.infolist():
            name = entry.filename
            data = package.read(entry)
            if name.endswith(".map") or "/ohosTest/" in name or "/src/test/" in name:
                issues.append(f"debug or test file in {name}")
            if HOST_PATH.search(data):
                issues.append(f"local build path in {name}")
            if name == "ets/modules.abc" and any(marker in data for marker in
                    (b"@ohos/hypium", b"@ohos/hamock", b"FineTranslationOnDevice", b"testTag")):
                issues.append("test references in application bytecode")
        for required in ("ets/modules.abc", "libs/arm64-v8a/libmangamt.so", "resources/base/media/eh_logo.png"):
            if required not in package.namelist():
                issues.append(f"missing {required}")
    if issues:
        raise SystemExit("\n".join(issues))
    print(f"{app['bundleName']} {app['versionName']} ({app['versionCode']}) release, unsigned")
    print(f"{hashlib.sha256(hap.read_bytes()).hexdigest()}  {hap.name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hap", type=Path, nargs="?", default=OUTPUT)
    check(parser.parse_args().hap)
