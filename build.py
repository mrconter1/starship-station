"""Build dist/station.html: one self-contained page (three.js, station data and
viewer code inlined) that opens straight from disk, no server needed.

Also checks the station against the Starship V3 limits in station/station.json
and refuses to build if it would not fit.

    python build.py
"""
import base64
import json
import math
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def check(station: dict) -> list[str]:
    h, lim = station["hull"], station["limits"]
    length = h["barrel_length_m"] + 2 * h["dome_depth_m"] + 2 * h["docking_port_length_m"]
    diameter = 2 * h["outer_radius_m"]
    mass = sum(t for _, t in station["mass_budget_t"])
    errors = []
    if length > lim["max_length_m"] + 1e-9:
        errors.append(f"length {length:.2f} m > {lim['max_length_m']} m")
    if diameter > lim["max_diameter_m"] + 1e-9:
        errors.append(f"diameter {diameter:.2f} m > {lim['max_diameter_m']} m")
    if mass > lim["max_launch_mass_t"]:
        errors.append(f"mass {mass:.1f} t > {lim['max_launch_mass_t']} t")
    if h["expanding_parts"] != 0:
        errors.append("station must not have expanding parts")
    print(f"length {length:.2f} m, diameter {diameter:.2f} m, dry mass {mass:.1f} t")
    return errors


def three_as_global(src: str) -> str:
    """Turn the ES module build into `const THREE = (() => {...; return {...}})()`
    so it runs as a classic script from file:// (module imports are blocked there)."""
    i = src.rfind("export{")
    if i < 0:
        sys.exit("three.js build has no trailing export list")
    body, tail = src[:i], src[i + len("export{"):]
    tail = tail[: tail.rindex("}")]
    pairs = []
    for item in tail.split(","):
        m = re.fullmatch(r"\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*", item)
        if not m:
            sys.exit(f"cannot parse export item: {item!r}")
        local, name = m.group(1), m.group(2) or m.group(1)
        pairs.append(f"{name}:{local}")
    return "const THREE=(()=>{" + body + "\nreturn{" + ",".join(pairs) + "};})();"


def textures() -> dict[str, str]:
    """Every vendor/textures/*.jpg (CC0 photo maps, see the README there) as a data URI: TEX.<name>_<map>."""
    return {f.stem: "data:image/jpeg;base64," + base64.b64encode(f.read_bytes()).decode("ascii")
            for f in sorted((ROOT / "vendor/textures").glob("*.jpg"))}


def main() -> None:
    station = json.loads((ROOT / "station/station.json").read_text(encoding="utf-8"))
    errors = check(station)
    ring = json.loads((ROOT / "station/ring.json").read_text(encoding="utf-8"))
    bay = station["launch_vehicle"]
    if 2 * ring["node_radius_m"] > station["limits"]["max_diameter_m"]:
        errors.append("ring corner node wider than the bay")
    if ring["spoke_segment_length_m"] > bay["envelope_cylinder_length_m"]:
        errors.append("spoke segment longer than the bay")
    if ring["node_mass_t"] * ring["nodes_per_launch"] > station["limits"]["max_launch_mass_t"]:
        errors.append("a launch of corner nodes is too heavy")
    if ring["spoke_segment_mass_t"] * ring["spoke_segments_per_launch"] > station["limits"]["max_launch_mass_t"]:
        errors.append("a launch of spoke segments is too heavy")
    if errors:
        sys.exit("does not fit Starship V3: " + "; ".join(errors))
    page = (ROOT / "src/viewer.html").read_text(encoding="utf-8")
    three = three_as_global((ROOT / "vendor/three/three.module.min.js").read_text(encoding="utf-8"))
    app = (ROOT / "src/app.js").read_text(encoding="utf-8")
    for key, value in {
        "/*STATION_JSON*/": "const STATION = " + json.dumps(station) + ";\nconst RING = " + json.dumps(ring)
        + ";\nconst DRUM = " + json.dumps(json.loads((ROOT / "station/drum.json").read_text(encoding="utf-8")))
        + ";\nconst COSTS = " + json.dumps(json.loads((ROOT / "station/costs.json").read_text(encoding="utf-8")))
        + ";\nconst LAUNCH = " + json.dumps(json.loads((ROOT / "station/launch.json").read_text(encoding="utf-8")))
        + ";\nconst CITY = " + json.dumps(json.loads((ROOT / "station/city.json").read_text(encoding="utf-8")), separators=(",", ":"))
        + ";\nconst DRUM5 = " + json.dumps(json.loads((ROOT / "station/drum5.json").read_text(encoding="utf-8")))
        + ";\nconst CITY5 = " + json.dumps(json.loads((ROOT / "station/city5.json").read_text(encoding="utf-8")), separators=(",", ":"))
        + ";\nconst DRUM6 = " + json.dumps(json.loads((ROOT / "station/drum6.json").read_text(encoding="utf-8")))
        + ";\nconst CITY6 = " + json.dumps(json.loads((ROOT / "station/city6.json").read_text(encoding="utf-8")), separators=(",", ":"))
        + ";\nconst JOINTS = " + json.dumps({"catalogue": json.loads((ROOT / "station/joints.json").read_text(encoding="utf-8"))["catalogue"]}, separators=(",", ":"))
        + ";\nconst TEX = " + json.dumps(textures(), separators=(",", ":")) + ";",
        "/*THREE_JS*/": three.replace("</script", "<\\/script"),
        "/*APP_JS*/": app,
    }.items():
        if key not in page:
            sys.exit(f"placeholder {key} missing from viewer.html")
        page = page.replace(key, value)
    out = ROOT / "dist/station.html"
    out.parent.mkdir(exist_ok=True)
    out.write_text(page, encoding="utf-8", newline="\n")
    print(f"wrote {out} ({out.stat().st_size / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
