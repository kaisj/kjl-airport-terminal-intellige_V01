#!/usr/bin/env python3
"""Creates a clean portable ZIP archive of the KJL Airport Terminal Intelligence v2.0 project."""
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "kjl-airport-terminal-intelligence-v2.zip"

EXCLUDE_DIRS = {
    "node_modules",
    "dist",
    ".git",
    ".cache",
    ".npm",
    ".local",
    ".arena",
    ".playwright-cli",
    ".vite",
    "__pycache__",
    ".next",
    "build",
    "coverage",
    "Unselected files",
}
EXCLUDE_FILES = {OUT.name}


def main() -> None:
    count = 0
    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for dirpath, dirnames, filenames in os.walk(ROOT):
            dirnames[:] = [d for d in sorted(dirnames) if d not in EXCLUDE_DIRS]
            for fn in sorted(filenames):
                if fn in EXCLUDE_FILES or fn.endswith(".zip"):
                    continue
                full = Path(dirpath) / fn
                rel = full.relative_to(ROOT)
                zf.write(full, arcname=str(Path("kjl-airport-terminal-intelligence-v2") / rel))
                count += 1
    size_kb = OUT.stat().st_size / 1024
    print(f"Created {OUT.name}: {count} files ({size_kb:.1f} KB)")


if __name__ == "__main__":
    main()
