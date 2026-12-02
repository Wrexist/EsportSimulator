"""Lift ranked clubs that play far below their neighbours in the ranking.

Stock ratings came from older data, so a club that climbed the ranking can sit
well under the clubs around it. Run after scripts/update-rosters.py:

    python3 scripts/lift-ranked-clubs.py [--top 60] [--gap 7]

Each pass measures team OVR with the game's own code (scripts/club-strength.ts).
A club in the top N whose OVR is at least `gap` under the median of the five
clubs above and below it gains the shortfall, less a margin, on every playing
stat of its players (cap 95), in raw-data and public alike. Passes repeat until
no club is that far behind. Nobody changes club; leader stays as it was, so the
one-IGL rule holds.
"""
from pathlib import Path
import json, subprocess, sys

ROOT = Path(__file__).resolve().parents[1]
arg = lambda name, default: int(sys.argv[sys.argv.index(name) + 1]) if name in sys.argv else default
TOP, GAP, MARGIN = arg("--top", 60), arg("--gap", 7), 3
PLAY = ["skill", "awp", "rifle", "pistol", "grenades", "creativity", "clutch", "tactic", "teamwork",
        "stressResistance", "reaction"]
MEASURE = ROOT / "tmp/club-strength.json"


def read(p): return json.loads((ROOT / p).read_text(encoding="utf-8"))


def write(p, value):
    path = ROOT / p
    before = path.read_bytes()
    text = json.dumps(value, indent=2, ensure_ascii=False) + ("\n" if before.endswith(b"\n") else "")
    if b"\r\n" in before: text = text.replace("\n", "\r\n")
    path.write_bytes(text.encode("utf-8"))


def measure():
    subprocess.run(["npx", "tsx", "scripts/club-strength.ts", str(MEASURE)], cwd=ROOT, check=True,
                   stdout=subprocess.DEVNULL)
    return json.loads(MEASURE.read_text(encoding="utf-8"))


log = []
for _ in range(4):
    rows = measure()
    ovr = [r["ovr"] for r in rows]
    behind = {}
    for k, r in enumerate(rows[:TOP]):
        near = sorted(ovr[max(0, k - 5):k] + ovr[k + 1:k + 6])
        gap = near[len(near) // 2] - r["ovr"]
        if gap >= GAP: behind[r["id"]] = (r["name"], r["ovr"], near[len(near) // 2], gap - MARGIN)
    if not behind: break
    teams = {t["id"]: t for t in read("public/data/snapshot/teams.json")}
    pub, raw = read("public/data/snapshot/players.json"), read("raw-data/snapshot/players.json")
    for tid, (name, have, want, lift) in behind.items():
        ids = set(teams[tid]["rosterIds"])
        for p, r in zip(pub, raw):
            if p["id"] not in ids: continue
            for rec in (p, r):
                for st in PLAY: rec[st] = min(95, rec[st] + lift)
                rec["potential"] = max(rec["potential"], rec["skill"] + 2)
        log.append(f"- {name}: OVR {have}, neighbours {want}, stats +{lift}")
    write("public/data/snapshot/players.json", pub)
    write("raw-data/snapshot/players.json", raw)

rows = measure()
report = ROOT / "tmp/roster-update-report.md"
text = report.read_text(encoding="utf-8") if report.exists() else ""
text += "\n## Ranked clubs lifted to their neighbours' level\n\n" + ("\n".join(log) or "- none") + "\n"
report.write_text(text, encoding="utf-8")
print("\n".join(log) or "no club lifted")
print("top 25 OVR:", [r["ovr"] for r in rows[:25]])
