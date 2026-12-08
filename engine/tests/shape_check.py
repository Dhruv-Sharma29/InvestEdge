"""Fails when the engine's output structure changes without a contract version bump.

Usage: python3 shape_check.py <engine-output.json> <output_shape.txt>
The shape file's first line is the contract version; the rest are key paths, with [] for array
items. To change the output on purpose: edit CONTRACT_VERSION in src/engine.hpp (minor for added
fields, major for removed, renamed or redefined ones), then regenerate the file with --write.
"""
import json
import sys


def paths(value, prefix=""):
    if isinstance(value, dict):
        for k, v in value.items():
            yield f"{prefix}.{k}" if prefix else k
            yield from paths(v, f"{prefix}.{k}" if prefix else k)
    elif isinstance(value, list):
        for item in value:
            yield from paths(item, f"{prefix}[]")


def main(out_path, shape_path, write=False):
    report = json.load(open(out_path, encoding="utf-8"))
    current = [report["contract"]] + sorted(set(paths(report)))
    if write:
        open(shape_path, "w", encoding="utf-8").write("\n".join(current) + "\n")
        print(f"wrote {shape_path}")
        return 0
    pinned = open(shape_path, encoding="utf-8").read().split("\n")[:-1]
    if current == pinned:
        print(f"output shape matches contract {current[0]} ({len(current) - 1} paths)")
        return 0
    added = sorted(set(current[1:]) - set(pinned[1:]))
    removed = sorted(set(pinned[1:]) - set(current[1:]))
    print(f"output shape or version changed (pinned {pinned[0]}, engine says {current[0]})")
    for p in added:
        print(f"  + {p}")
    for p in removed:
        print(f"  - {p}")
    print("Bump CONTRACT_VERSION in src/engine.hpp, then rerun with --write.")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2], "--write" in sys.argv))
