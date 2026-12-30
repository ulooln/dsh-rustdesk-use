"""Build the two local GitHub release assets and SHA256SUMS without npm."""
import argparse
import gzip
import hashlib
import io
import json
import re
import subprocess
import tarfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read_source(name):
    path = ROOT / name
    if (not re.fullmatch(r"[A-Za-z0-9_./-]+", name)
            or any(part in ("", ".", "..") for part in name.split("/"))
            or path.resolve() != path or not path.is_file()):
        raise ValueError(f"Invalid source path: {name}")
    return path.read_bytes()


def plugin_archive(files):
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", filename="", mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w", format=tarfile.USTAR_FORMAT) as archive:
            for name, data in files.items():
                entry = tarfile.TarInfo("package/" + name)
                entry.size = len(data)
                entry.mode = 0o644
                entry.mtime = 0
                archive.addfile(entry, io.BytesIO(data))
    buf.seek(0)
    with tarfile.open(fileobj=buf, mode="r:gz") as check:
        if check.getnames() != ["package/" + name for name in files]:
            raise ValueError("Unexpected plugin archive layout")
        for name, data in files.items():
            if check.extractfile("package/" + name).read() != data:
                raise ValueError(f"Plugin archive verification failed: {name}")
    return buf.getvalue()


def windows_archive(files, version):
    # Use exactly the same bundle as the Web panel. Verify it with a different ZIP implementation.
    data = subprocess.run(
        ["node", "--input-type=module", "-e",
         "import {desktopKit} from './desktop-kit.mjs'; process.stdout.write((await desktopKit()).bytes)"],
        cwd=ROOT, check=True, stdout=subprocess.PIPE).stdout
    with zipfile.ZipFile(io.BytesIO(data)) as check:
        manifest = json.loads(check.read("desktop-manifest.json"))
        expected = {*files, "package.json", "desktop-manifest.json"}
        if set(check.namelist()) != expected or len(check.namelist()) != len(expected):
            raise ValueError("Unexpected Windows archive layout")
        if any(check.read(k) != v for k, v in files.items()):
            raise ValueError("Windows archive verification failed")
        if (json.loads(check.read("package.json"))["version"] != version
                or manifest["version"] != version or manifest["hashes"] != {
                    k: hashlib.sha256(check.read(k)).hexdigest()
                    for k in expected if k != "desktop-manifest.json"}):
            raise ValueError("Windows helper manifest mismatch")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", nargs="?", type=Path, default=ROOT / "dist")
    output = parser.parse_args().output.resolve()
    manifest = json.loads(read_source("package.json"))
    version = manifest["version"]
    if (manifest["name"] != "dsh-rustdesk-use"
            or not re.fullmatch(r"\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?", version)):
        raise ValueError("Check package name and version")
    names = ["package.json", *manifest["files"]]
    if len(set(names)) != len(names):
        raise ValueError("Duplicate entry in files list")
    plugin = {name: read_source(name) for name in names}
    for entry in ("index.js", "client.js", "cordis.patch.yml", "icon.svg", "README.md",
                  "workspace.mjs", "text-tools.mjs", "transport.mjs", "managed.mjs", "deploy.mjs", "locale/zh.json", "locale/en.json",
                  "control-platform.mjs", "windows-login.mjs", "vendor/ssh2.cjs", "vendor/ssh2.NOTICES.txt"):
        if entry not in plugin:
            raise ValueError(f"Missing plugin file: {entry}")
    windows = {name: plugin[name] for name in (
        "runner.mjs", "wire.mjs", "sandbox.mjs", "desktop-channel.mjs", "desktop-helper.mjs",
        "desktop-setup.ps1", "Install-Desktop.cmd", "Remove-Desktop.cmd", "LICENSE")}
    for script in ("Install-Desktop.cmd", "Remove-Desktop.cmd"):
        windows[script] = windows[script].replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    marker = b"/*window-source*/null"
    if windows["desktop-helper.mjs"].count(marker) != 1:
        raise ValueError("Missing window adapter entry")
    source = json.dumps(plugin["desktop-window.cs"].decode(), ensure_ascii=False).encode()
    windows["desktop-helper.mjs"] = windows["desktop-helper.mjs"].replace(marker, source)
    acl = plugin["vendor/windows-acl.mjs"]
    windows["windows-acl-" + hashlib.sha256(acl).hexdigest()[:16] + ".mjs"] = acl
    windows["README.md"] = read_source("docs/windows.md")
    windows["THIRD_PARTY.md"] = plugin["THIRD_PARTY.md"]
    assets = {
        f"dsh-rustdesk-use-{version}.tgz": plugin_archive(plugin),
        f"dsh-rustdesk-use-windows-{version}.zip": windows_archive(windows, version),
    }
    output.mkdir(parents=True, exist_ok=True)
    sums = "".join(f"{hashlib.sha256(data).hexdigest()}  {name}\n" for name, data in assets.items())
    assets["SHA256SUMS"] = sums.encode("ascii")
    for name, data in assets.items():
        path = output / name
        if path.is_symlink():
            raise ValueError(f"Refusing to write through symlink: {name}")
        path.write_bytes(data)
        if path.read_bytes() != data:
            raise OSError(f"Output verification failed: {name}")
    print(sums, end="")


if __name__ == "__main__":
    main()
