"""Publish available bytes on a self-hosted RSVP storage filesystem."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import tempfile


def write_capacity(filesystem, output):
    stats = os.statvfs(filesystem)
    capacity = {
        "availableBytes": stats.f_bavail * stats.f_frsize,
        "measuredAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
    }
    with tempfile.NamedTemporaryFile(mode="w", dir=output.parent, delete=False) as stream:
        pending = Path(stream.name)
        try:
            json.dump(capacity, stream)
            stream.write("\n")
            stream.close()
            pending.replace(output)
        finally:
            pending.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("filesystem", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    write_capacity(args.filesystem, args.output)
