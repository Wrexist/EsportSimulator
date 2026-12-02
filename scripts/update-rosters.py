"""Bring stock club rosters up to a real-world ranking snapshot.

Reads a ranking file (rank|team|points|lineup|nationality prefixes, one club per
line, see raw-data/hltv-ranking-2026-11-30.txt) and rewrites the stock world for
NEW careers only. Saved careers keep their own world.

Rules (owner decisions, see project memory):
- Existing players keep their ID, stats, portrait and look-alike name; they only
  change club. A player is matched by handle AND nationality, so two different
  people with the same handle are never merged.
- A handle that is not in the world becomes a new player: the real handle goes to
  raw-data/snapshot, the look-alike (same bend as scripts/refresh-identities.py)
  goes to public/data/snapshot. Ratings come from the club's other players, so the
  newcomer fits the club's level. Portrait: the shared pooled face, like prospects.
- Clubs keep their stock identity (name, tag, logo). A club whose roster moved to a
  new organisation is matched by roster overlap and keeps the stock name.
- Players dropped from a lineup become free agents. Clubs left below five are
  topped up from free agents of the same region, closest to the club's old level.
- Ranked clubs swap reputation and tier slots among themselves in ranking order.

Usage: python3 scripts/update-rosters.py raw-data/hltv-ranking-2026-11-30.txt [--dry-run]
"""
from pathlib import Path
import hashlib, json, re, sys
from collections import Counter, defaultdict

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
DRY = "--dry-run" in sys.argv
RANKING = ROOT / (ARGS[0] if ARGS else "raw-data/hltv-ranking-2026-11-30.txt")


def read(p): return json.loads((ROOT / p).read_text(encoding="utf-8"))


def write(p, value):
    """Write JSON in the file's existing style (line endings, final newline)."""
    if DRY: return
    path = ROOT / p
    before = path.read_bytes() if path.exists() else b"\n"
    text = json.dumps(value, indent=2, ensure_ascii=False) + ("\n" if before.endswith(b"\n") else "")
    if b"\r\n" in before: text = text.replace("\n", "\r\n")
    path.write_bytes(text.encode("utf-8"))


raw_players = read("raw-data/snapshot/players.json")
players = read("public/data/snapshot/players.json")
raw_teams = read("raw-data/snapshot/teams.json")
teams = read("public/data/snapshot/teams.json")
identity = read("data/identity-refresh.json")
assert len(raw_players) == len(players), "raw/public player lists must correspond row by row"
for r, p in zip(raw_players, players):
    assert r["id"].split("_")[1] == p["id"].split("_")[1], (r["id"], p["id"])

pub = {p["id"]: p for p in players}
raw_of = {p["id"]: r for r, p in zip(raw_players, players)}
r2p = {r["id"]: p["id"] for r, p in zip(raw_players, players)}
team_by_id = {t["id"]: t for t in teams}
by_roster = {frozenset(t["rosterIds"]): t["id"] for t in teams}
raw_team_of = {}  # public team id -> raw team record
for rt in raw_teams:
    tid = by_roster.get(frozenset(r2p[i] for i in rt["rosterIds"]))
    if tid: raw_team_of[tid] = rt
assert len(raw_team_of) == len(teams), "every stock club needs its source record"

norm = lambda s: re.sub(r"[^a-z0-9]", "", s.lower())
handle = lambda r: r.get("nickname") or r["name"]

# --- look-alike names (same bend as scripts/refresh-identities.py) ---
src = (ROOT / "scripts/refresh-identities.py").read_text(encoding="utf-8")
ns = {}
exec(src[src.index("PLAYER_NAMES = {"):src.index("def team_variant")], ns)  # PLAYER_NAMES, TEAM_NAMES, gentle
PLAYER_NAMES, gentle = ns["PLAYER_NAMES"], ns["gentle"]
used_names = {n.casefold() for p in players for n in (p["name"], p["nickname"])}
used_names |= {n.casefold() for r in raw_players for n in (r["name"], handle(r))}


def look_alike(real):
    base = PLAYER_NAMES.get(real.lower(), gentle(real))
    # A taken look-alike bends once more (doubled last letter, then a trailing
    # letter) before it falls back to a number, so new names read like handles.
    tries = [base, base + base[-1], base + "e", base + "x", base + "z"]
    name = next((x for x in tries if x.casefold() not in used_names and x.casefold() != real.casefold()), None)
    n = 2
    while name is None or name.casefold() in used_names or name.casefold() == real.casefold():
        name = f"{base}{n}"; n += 1
    used_names.add(name.casefold())
    return name


# --- nationality prefixes from the ranking page ---
COUNTRIES = sorted({p["nationality"] for p in players} | {"Turkey", "Ireland", "Malaysia", "Tajikistan", "Iran", "Iraq"})
REGION_DEFAULT = {"NA": "United States", "EU": "United Kingdom"}
AMBIGUOUS = {"Uni": ("United States", "United Kingdom"), "Bel": ("Belarus", "Belgium"), "Slo": ("Slovakia", "Slovenia"),
             "Ira": ("Iran", "Iraq"), "Mon": ("Mongolia", "Montenegro"), "Sou": ("South Africa",), "Tür": ("Turkey",),
             "Ire": ("Ireland",), "Mal": ("Malaysia",), "Taj": ("Tajikistan",),
             "Nor": ("Norway",)}


def country_options(prefix):
    if prefix in AMBIGUOUS: return AMBIGUOUS[prefix]
    hits = tuple(c for c in COUNTRIES if c.startswith(prefix))
    return hits or (prefix,)


def resolve_country(prefix, club):
    opts = country_options(prefix)
    if len(opts) == 1: return opts[0]
    mates = Counter(pub[i]["nationality"] for i in club["rosterIds"] if i in pub)
    best = max(opts, key=lambda c: (mates[c], c == REGION_DEFAULT.get(club["region"]), c == opts[0]))
    return best


# --- read ranking ---
ranking = []
for line in RANKING.read_text(encoding="utf-8").splitlines():
    if not line.strip() or line.startswith("#"): continue
    rank, name, points, lineup, flags = line.split("|")
    lineup = [x.strip() for x in lineup.split(",") if x.strip()]
    flags = flags.split(",")
    ranking.append({"rank": int(rank), "name": name, "lineup": list(zip(lineup, flags + [""] * (len(lineup) - len(flags))))})

current_team = {i: t["id"] for t in teams for i in t["rosterIds"]}
by_handle = defaultdict(list)
for r, p in zip(raw_players, players):
    by_handle[norm(handle(r))].append(p["id"])

name_to_team = {norm(raw_team_of[t["id"]]["name"]): t["id"] for t in teams}


def candidates(real, prefix):
    opts = country_options(prefix) if prefix else None
    return [pid for pid in by_handle.get(norm(real), []) if not opts or pub[pid]["nationality"] in opts]


matched = {}  # public team id -> ranking entry
for entry in ranking:
    tid = name_to_team.get(norm(entry["name"]))
    how = "name"
    if not tid or tid in matched:
        tid, how, best = None, "roster", 0
        for t in teams:
            if t["id"] in matched: continue
            overlap = sum(1 for real, f in entry["lineup"] if any(current_team.get(c) == t["id"] for c in candidates(real, f)))
            if overlap >= 3 and overlap > best: tid, best = t["id"], overlap
    if tid:
        entry["teamId"], entry["how"] = tid, how
        matched[tid] = entry

# --- assign players ---
FLAG_COUNTRIES = {p["nationality"] for p in players}
nat_fixed = {}  # player id -> (old, new nationality)
claimed = {}  # player id -> team id
new_players = []  # (team id, real handle, country)
plan = {}  # team id -> list of player ids or ("new", idx)
old_rosters = {t["id"]: list(t["rosterIds"]) for t in teams}
for entry in sorted(matched.values(), key=lambda e: e["rank"]):
    tid = entry["teamId"]; slots = []
    for real, prefix in entry["lineup"]:
        cands = [c for c in candidates(real, prefix) if c not in claimed]
        if not cands:
            # same exact handle, nationality recorded differently (source data disagrees)
            cands = [c for c in by_handle.get(norm(real), []) if c not in claimed and handle(raw_of[c]) == real]
        # prefer someone already at this club, then a contracted player, then a free agent
        cands.sort(key=lambda c: (current_team.get(c) != tid, current_team.get(c) is None))
        if cands:
            claimed[cands[0]] = tid; slots.append(cands[0])
            # matched by handle alone: the ranking's flag wins when it names one
            # country the game already has a flag for
            opts = country_options(prefix) if prefix else ()
            if len(opts) == 1 and opts[0] in FLAG_COUNTRIES and pub[cands[0]]["nationality"] != opts[0]:
                nat_fixed[cands[0]] = (pub[cands[0]]["nationality"], opts[0])
        else:
            new_players.append({"teamId": tid, "real": real, "country": resolve_country(prefix, team_by_id[tid]), "rank": entry["rank"]})
            slots.append(("new", len(new_players) - 1))
    plan[tid] = slots

for pid, (old, new) in nat_fixed.items():
    pub[pid]["nationality"] = new; raw_of[pid]["nationality"] = new

# --- create new players ---
STATS = ["skill", "awp", "rifle", "pistol", "grenades", "creativity", "clutch", "tactic", "leader", "teamwork",
         "stressResistance", "reaction", "potential"]


def seeded(seed):
    h = int(hashlib.sha256(seed.encode()).hexdigest()[:12], 16)
    def nxt():
        nonlocal h
        h = (h * 1103515245 + 12345) & 0x7FFFFFFF
        return h / 0x7FFFFFFF
    return nxt


def slugify(s): return re.sub(r"[^a-z0-9]", "", s.lower()) or "x"


ids = set(pub)
new_ids = []
team_roles = defaultdict(set)
for n in new_players:
    tid = n["teamId"]; club = team_by_id[tid]
    kept = [pid for pid in plan[tid] if isinstance(pid, str)]
    base_ids = kept if len(kept) >= 2 else old_rosters[tid]
    base = [pub[i] for i in base_ids]
    rnd = seeded(tid + n["real"])
    template = base[0]
    lookalike = look_alike(n["real"])
    num = tid.split("_")[1]; tslug = "_".join(tid.split("_")[2:])
    pid = f"player_{num}_{tslug}_{slugify(lookalike)}"
    k = 2
    while pid in ids: pid = f"player_{num}_{tslug}_{slugify(lookalike)}{k}"; k += 1
    ids.add(pid)
    rec = dict(template)
    for s in STATS:
        avg = sum(p[s] for p in base) / len(base)
        rec[s] = int(max(10, min(95, round(avg + (rnd() - 0.5) * 8))))
    rec["potential"] = max(rec["potential"], rec["skill"] + 4)
    rec.update({
        "id": pid, "name": lookalike, "nickname": lookalike, "nationality": n["country"],
        "age": 19 + int(rnd() * 6), "role": "RIFLER",
        "tier": Counter(p["tier"] for p in base).most_common(1)[0][0],
        "defaultSalary": int(round(sum(p["defaultSalary"] for p in base) / len(base) / 100) * 100),
        "defaultContractYears": 2, "hltvHistory": [], "matchesPlayed": int(sum(p["matchesPlayed"] for p in base) / len(base) * 0.6),
        "majorWins": 0, "totalMVPs": 0,
    })
    # Take a role the lineup is missing; the stats must clear that role's bar
    # (IGL needs leader > 75, everyone else stays at or below it).
    present = {pub[i]["role"] for i in kept} | team_roles[tid]
    missing = [r for r in ("IGL", "AWPER", "ENTRY_FRAGGER", "SUPPORT") if r not in present]
    role = missing[0] if missing else "RIFLER"
    rec["role"] = role
    peers = [p for p in pub.values() if p["role"] == role and p["tier"] == rec["tier"]] or base
    if role == "IGL":
        rec["leader"] = max(80, round(sum(p["leader"] for p in peers) / len(peers)))
        rec["tactic"] = max(rec["tactic"], round(sum(p["tactic"] for p in peers) / len(peers)))
    else:
        rec["leader"] = min(rec["leader"], 75)
    if role == "AWPER":
        rec["awp"] = max(rec["awp"], round(sum(p["awp"] for p in peers) / len(peers)))
    team_roles[tid].add(role)
    rec["portraitPath"] = None  # filled below with the pooled face
    raw = dict(rec); raw.update({"name": n["real"], "nickname": n["real"]})
    n["id"] = pid; n["public"] = rec; n["raw"] = raw; n["lookalike"] = lookalike
    new_ids.append(pid)

# pooled portrait, same rule as lib/safe-branding/portrait-pool.ts (fnv1a over the ID)
pool = list(read("data/portrait-asset-aliases.json").values())


def fnv1a(s):
    h = 0x811C9DC5
    for ch in s:
        h ^= ord(ch); h = (h * 0x01000193) & 0xFFFFFFFF
    return h


for n in new_players:
    face = pool[fnv1a(n["id"]) % len(pool)]
    n["public"]["portraitPath"] = face; n["raw"]["portraitPath"] = face

for tid, slots in plan.items():
    plan[tid] = [s if isinstance(s, str) else new_players[s[1]]["id"] for s in slots]

for n in new_players:
    pub[n["id"]] = n["public"]

# --- rebuild rosters ---
for t in teams:
    if t["id"] in plan:
        t["rosterIds"] = list(plan[t["id"]])
    else:
        t["rosterIds"] = [i for i in t["rosterIds"] if i not in claimed]
on_team = {i for t in teams for i in t["rosterIds"]}


# The source lists some people twice (one record per club they appeared for).
# Keep one record per real person (handle + nationality): the one at a ranked
# club, else the one at the bigger club, else any. The other copies leave the
# stock world, and a club that loses one is topped up again.
real_handle = {n["id"]: n["real"] for n in new_players}
key_of = lambda i: (norm(real_handle.get(i) or handle(raw_of[i])), pub[i]["nationality"])
removed = set()


def dedupe():
    club_of = {i: t for t in teams for i in t["rosterIds"]}
    groups = defaultdict(list)
    for i in pub: groups[key_of(i)].append(i)
    for ids_ in groups.values():
        if len(ids_) < 2: continue
        keep = max(ids_, key=lambda i: (club_of.get(i, {}).get("id") in matched,
                                        i in club_of, club_of.get(i, {}).get("reputation", 0), i in claimed, i))
        for i in ids_:
            if i == keep or i in new_ids: continue
            if i in club_of: club_of[i]["rosterIds"].remove(i)
            del pub[i]; removed.add(i)


# Real handles listed in a ranking lineup: such a player belongs to that club, so
# a top-up never places him elsewhere when someone else is free.
in_lineups = {norm(real) for e in ranking for real, _ in e["lineup"]}
region_of_player = {}
for t in teams:
    for i in old_rosters[t["id"]]: region_of_player[i] = t["region"]
topped = defaultdict(list)


def top_up():
    on_team = {i for t in teams for i in t["rosterIds"]}
    taken = {key_of(i) for i in on_team}
    for t in sorted(teams, key=lambda t: -t["reputation"]):
        while len(t["rosterIds"]) < 5:
            free = [p for p in pub if p not in on_team and key_of(p) not in taken]
            own = [i for i in old_rosters[t["id"]] if i in free and not (norm(handle(raw_of[i])) in in_lineups and t["id"] in matched)]
            if own:
                pick = max(own, key=lambda i: pub[i]["skill"])
            else:
                target = avg_skill(old_rosters[t["id"]])
                region = [p for p in free if region_of_player.get(p, t["region"]) == t["region"]] or free
                unlisted = [p for p in region if norm(real_handle.get(p) or handle(raw_of[p])) not in in_lineups] or region
                pick = min(unlisted, key=lambda i: (abs(pub[i]["skill"] - target), i))
            t["rosterIds"].append(pick); on_team.add(pick); taken.add(key_of(pick)); topped[t["id"]].append(pick)


def avg_skill(ids_):
    ids_ = [i for i in ids_ if i in pub]
    return sum(pub[i]["skill"] for i in ids_) / max(1, len(ids_))


for _ in range(5):
    before = len(removed)
    dedupe(); top_up()
    if len(removed) == before: break
for t in teams:
    topped[t["id"]] = [i for i in topped[t["id"]] if i in t["rosterIds"]]
on_team = {i for t in teams for i in t["rosterIds"]}
duplicates = removed
players[:] = [p for p in players if p["id"] not in removed]
raw_players[:] = [r for r in raw_players if r2p[r["id"]] not in removed]


def both(pid):
    """The public record and its raw twin (stats and roles stay identical)."""
    return [pub[pid]] + ([raw_of[pid]] if pid in raw_of else [n["raw"] for n in new_players if n["id"] == pid])


# --- one in-game leader per club ---
# Each stock club had a player who clears the IGL bar (leader and tactic > 75).
# A club whose leader left promotes its best caller to the usual stock IGL level;
# a club that gained a second leader keeps the stronger caller, and the other one
# plays as a rifler (leader at the non-IGL cap of 75, SQUAD-10).
promoted, demoted = {}, {}
for t in teams:
    roster = [pub[i] for i in t["rosterIds"]]
    igls = [p for p in roster if p["role"] == "IGL" and p["leader"] > 75 and p["tactic"] > 75]
    if not igls:
        qualified = [p for p in roster if p["leader"] > 75 and p["tactic"] > 75 and p["role"] != "AWPER"]
        callers = qualified or [p for p in roster if p["role"] != "AWPER"] or roster
        caller = max(callers, key=lambda p: (p["leader"] + p["tactic"], p["id"]))
        for target in both(caller["id"]):
            target["leader"] = max(target["leader"], 78); target["tactic"] = max(target["tactic"], 78)
            target["role"] = "IGL"
        promoted[t["id"]] = caller["id"]
        igls = [caller]
    keep = max(igls, key=lambda p: (p["leader"] + p["tactic"], p["id"]))
    for p in roster:
        if p is keep: continue
        if p["role"] == "IGL" or p["leader"] > 75:
            for target in both(p["id"]):
                if target["role"] == "IGL": target["role"] = "RIFLER"
                target["leader"] = min(target["leader"], 75)
            demoted.setdefault(t["id"], []).append(p["id"])

# --- one AWPer per club ---
# The engine's AWPer bar: awp > 70 and above the player's rifle firepower. A club
# with two keeps the better one; a club with none gives the role to its best
# non-IGL with the rifle, raising his AWP to the bar only when that is a small step.
awp_fix = {}
firepower = lambda p: (p["skill"] + p["rifle"]) / 2
for t in teams:
    roster = [pub[i] for i in t["rosterIds"]]
    awpers = [p for p in roster if p["role"] == "AWPER"]
    if len(awpers) > 1:
        keep = max(awpers, key=lambda p: (p["awp"], p["id"]))
        for p in awpers:
            if p is keep: continue
            for target in both(p["id"]): target["role"] = "RIFLER"
            awp_fix.setdefault(t["id"], []).append((p["id"], "to rifler"))
    elif not awpers:
        cands = [p for p in roster if p["role"] != "IGL"]
        if not cands: continue
        best = max(cands, key=lambda p: (p["awp"] - firepower(p), p["awp"], p["id"]))
        need = max(71, int(firepower(best)) + 1)
        if need - best["awp"] <= 8:
            for target in both(best["id"]):
                target["awp"] = max(target["awp"], need); target["role"] = "AWPER"
            awp_fix.setdefault(t["id"], []).append((best["id"], "to AWPer"))

# --- reputation and tier slots follow the ranking ---
# Ranked clubs first in ranking order, then unranked clubs (inactive or below the
# ranking) in their old order. Every club takes the next stock reputation/tier slot.
ranked = sorted(matched.values(), key=lambda e: e["rank"])
tier_order = {"ELITE": 0, "PRO": 1, "SEMI_PRO": 2, "ACADEMY": 3}
before_rep = {t["id"]: (t["reputation"], t["tier"]) for t in teams}
order = [team_by_id[e["teamId"]] for e in ranked]
order += sorted((t for t in teams if t["id"] not in matched), key=lambda t: -t["reputation"])
reps = sorted((t["reputation"] for t in teams), reverse=True)
tiers = sorted((t["tier"] for t in teams), key=lambda x: tier_order[x])
for t, rep, tier in zip(order, reps, tiers):
    t["reputation"] = rep; t["tier"] = tier

# --- write raw + public in the same row order ---
for n in new_players:
    raw_players.append(n["raw"]); players.append(n["public"])
    identity["players"][n["id"]] = {"before": [], "name": n["lookalike"]}
raw_by_pid = {r2p[r["id"]]: r for r in raw_players if r["id"] in r2p}
for n in new_players: raw_by_pid[n["id"]] = n["raw"]; r2p[n["raw"]["id"]] = n["id"]
p2r = {v: k for k, v in r2p.items()}
for t in teams:
    rt = raw_team_of[t["id"]]
    rt["rosterIds"] = [p2r[i] for i in t["rosterIds"]]
    rt["reputation"], rt["tier"] = t["reputation"], t["tier"]

# Source records follow the player rows: drop the removed copies, add the newcomers.
STAMP = "2026-12-01T00:00:00.000Z"
for prefix, entry in (("raw-data", {"source": "HLTV.org", "license": "Public Data",
                                    "modifications": ["Lineup from the world ranking", "Ratings from club-mates"]}),
                      ("public/data", {"source": "Procedural (sanitized)", "license": "Generated",
                                       "modifications": ["Sanitized identifiers", "Ratings from club-mates", "Pooled portrait"]})):
    srcs = read(f"{prefix}/snapshot/sources.json")
    keep_ids = {p["id"] for p in players} if prefix == "public/data" else {r["id"] for r in raw_players}
    srcs = [x for x in srcs if x["playerId"] in keep_ids]
    for n in new_players:
        srcs.append({"playerId": n["id"], "retrievedAt": STAMP, **entry})
    write(f"{prefix}/snapshot/sources.json", srcs)

write("raw-data/snapshot/players.json", raw_players)
write("public/data/snapshot/players.json", players)
write("raw-data/snapshot/teams.json", raw_teams)
write("public/data/snapshot/teams.json", teams)
write("data/identity-refresh.json", identity)

# --- report (real handles, kept out of the shipped build) ---
real = lambda pid: handle(raw_by_pid[pid]) if pid in raw_by_pid else pid
lines = [f"# Roster update from {RANKING.name}", "",
         f"Ranked clubs matched: {len(matched)} of {len(ranking)}. New players: {len(new_players)}. "
         f"Players moved: {sum(1 for p, t in claimed.items() if current_team.get(p) not in (None, t))}. "
         f"Signed from free agency: {sum(1 for p, t in claimed.items() if current_team.get(p) is None)}.", ""]
for e in ranked:
    t = team_by_id[e["teamId"]]; old = set(old_rosters[t["id"]])
    parts = []
    for pid in t["rosterIds"]:
        tag = "" if pid in old else (" (new)" if pid in new_ids else (" (topped up)" if pid in topped[t["id"]] else
               f" (from {raw_team_of[current_team[pid]]['name']})" if current_team.get(pid) else " (free agent)"))
        parts.append(f"{real(pid)} = {pub[pid]['nickname']}{tag}")
    left = [real(i) for i in old_rosters[t["id"]] if i not in t["rosterIds"]]
    rep0 = before_rep[t["id"]]
    lines.append(f"- #{e['rank']} {e['name']} -> {t['name']} [{e['how']}], rep {rep0[0]}->{t['reputation']} {rep0[1]}->{t['tier']}: "
                 + ", ".join(parts) + (f". Left: {', '.join(left)}" if left else ""))
lines += ["", "## Unranked clubs topped up from free agency", ""]
for tid, picks in topped.items():
    if tid in matched: continue
    lines.append(f"- {team_by_id[tid]['name']} ({raw_team_of[tid]['name']}): " + ", ".join(f"{real(i)} = {pub[i]['nickname']}" for i in picks))
lines += ["", "## New in-game leader (old one left)", ""]
lines += [f"- {team_by_id[t]['name']}: {real(i)} = {pub[i]['nickname']}" for t, i in promoted.items()]
real_now = lambda pid: real_handle.get(pid) or (handle(raw_of[pid]) if pid in raw_of else pid)
lines += ["", "## Second leader now plays as a rifler", ""]
lines += [f"- {team_by_id[t]['name']}: " + ", ".join(f"{real_now(i)} = {pub[i]['nickname']}" for i in ids_) for t, ids_ in demoted.items()]
lines += ["", "## AWPer fixes", ""]
lines += [f"- {team_by_id[t]['name']}: " + ", ".join(f"{real_now(i)} = {pub[i]['nickname']} {what}" for i, what in fx) for t, fx in awp_fix.items()]
lines += ["", "## Nationality from the ranking", ""]
lines += [f"- {real_now(i)} = {pub[i]['nickname']}: {a} -> {b}" for i, (a, b) in nat_fixed.items()]
lines += ["", "## Same person listed twice: copy removed", ""]
lines += [f"- {i}" for i in sorted(removed)]
lines += ["", "## Ranked clubs with no stock club (not added)", ""]
lines += [f"- #{e['rank']} {e['name']}: {', '.join(x for x, _ in e['lineup'])}" for e in ranking if "teamId" not in e]
report = "\n".join(lines) + "\n"
out = ROOT / "tmp/roster-update-report.md"
out.parent.mkdir(exist_ok=True)
out.write_text(report, encoding="utf-8")
print(report[:600])
print(f"... full report: {out}")
print("new players:", len(new_players), "| top-ups:", sum(len(v) for v in topped.values()),
      "| players:", len(players), "| on rosters:", len({i for t in teams for i in t['rosterIds']}))
