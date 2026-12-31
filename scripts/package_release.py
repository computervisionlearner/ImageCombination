"""Prepare dated GitHub assets from the tagged source and local desktop builds."""
import argparse
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
from shutil import copyfile
import subprocess
from zipfile import ZipFile, ZIP_DEFLATED


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", type=date.fromisoformat, default=date.today())
    options = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    version = "v" + json.loads((root / "package.json").read_text())["version"]
    build = root / "dist" / version
    release = build.parent / f"release-{version}-{options.date}"
    release.mkdir(exist_ok=True)
    name = f"ImageCombination-{version}-{options.date}"
    windows = release / f"{name}-Windows-x64.exe"
    mac = release / f"{name}-macOS-universal.zip"
    full = release / f"{name}.zip"
    sums = release / f"SHA256SUMS-{version}-{options.date}.txt"
    source = subprocess.check_output(
        ["git", "archive", "--format=zip", f"--prefix=ImageCombination-{version}/",
         version], cwd=root,
    )
    copyfile(build / "ImageCombination.exe", windows)
    for archive in (mac, full):
        with ZipFile(archive, "w", ZIP_DEFLATED) as z:
            for f in ("ImageCombination-macOS-universal", "RELEASE.md", "LICENSE"):
                z.write(build / f, f)
            if archive == full:
                z.write(windows, "ImageCombination.exe")
                z.writestr("ImageCombination-source.zip", source)
        with ZipFile(archive) as z:
            mode = z.getinfo("ImageCombination-macOS-universal").external_attr >> 16
            if z.testzip() or not (mode & 0o111):
                raise RuntimeError(f"Invalid archive or missing executable bit: {archive}")
    sums.write_text("".join(
        f"{sha256(f.read_bytes()).hexdigest()}  {f.name}\n" for f in (windows, mac, full)
    ))
    print(release)


if __name__ == "__main__":
    main()
