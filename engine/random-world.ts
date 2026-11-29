/**
 * G14: a randomised world for a new career. The clubs stay (names, cities,
 * reputation, money), but every player gets a new handle and face, his
 * ratings move a little, and the rosters are shuffled between clubs of the
 * same tier and region and of about the same strength, so last season's form
 * guide means nothing and the favourites have to be found again, while a club
 * near the bottom of the rankings still starts with a squad of its own level
 * (NEWPLAYER-02). Specialists keep the ratings their role needs (START-72).
 *
 * Runs on a freshly created career, before budgets, synergy and career
 * histories are set up (store initializeNewGame).
 */

import { SeededRNG, deriveSeed } from "./rng"
import type { GameSave, PlayerSaveData } from "./save-types"
import { stripForbidden } from "@/lib/safe-branding/name-transform"
import { meetsRoleCriteria } from "./role-reconciler"
import { evaluatePlayer } from "./player-evaluation"

export const RANDOM_WORLD_TUNING = {
    /** Each rating moves by up to this much either way. */
    STAT_JITTER: 5,
    /** Potential moves by up to this much, never below his skill. */
    POTENTIAL_JITTER: 6,
    /**
     * NEWPLAYER-02: rosters are only dealt between clubs whose starting fives
     * were at most this many OVR points apart before the shuffle (after the
     * rating jitter, SMOKEA-09), so rank and strength still agree. (The tier
     * pool alone spans world #52 to #198.)
     */
    SHUFFLE_OVR_BAND: 3,
} as const

/** The ratings each specialty's criteria read (engine/role-reconciler.ts). */
const ROLE_RATINGS: Record<string, readonly (typeof RATING_KEYS)[number][]> = {
    AWPER: ["awp", "skill", "rifle"],
    IGL: ["leader", "tactic"],
    ENTRY_FRAGGER: ["reaction", "rifle"],
    SUPPORT: ["grenades", "teamwork"],
}

const RATING_KEYS = [
    "skill", "awp", "rifle", "pistol", "grenades", "creativity", "clutch", "tactic",
    "leader", "teamwork", "amicability", "productivity", "stressResistance", "loyalty",
    "reaction", "eyesight", "health", "strength", "endurance",
] as const satisfies readonly (keyof PlayerSaveData)[]

const HEADS = ["ka", "zy", "vo", "ri", "mo", "fa", "le", "xa", "tu", "ne", "sy", "bra", "ko", "dri", "pa", "gle", "fro", "nu", "qi", "sta", "vi", "ju", "ro", "ze", "ha", "mi", "lo", "sku", "tre", "wo"]
const TAILS = ["x", "n", "ro", "ve", "k", "zo", "lt", "rn", "sh", "ki", "mz", "per", "on", "ix", "ard", "us", "ly", "nt", "ck", "za", "dy", "ss", "ra", "ko", "le"]
const LEET: Record<string, string> = { e: "3", o: "0", i: "1", a: "4", s: "5" }

function pick<T>(rng: SeededRNG, list: readonly T[]): T {
    return list[Math.floor(rng.next() * list.length)]
}

/** A new player handle: two or three syllables, sometimes a digit swapped in or a capital. */
export function randomHandle(rng: SeededRNG): string {
    let s = pick(rng, HEADS) + (rng.next() < 0.35 ? pick(rng, HEADS) : "") + pick(rng, TAILS)
    if (rng.next() < 0.3) {
        const i = [...s].findIndex(c => c in LEET)
        if (i >= 0) s = s.slice(0, i) + LEET[s[i]] + s.slice(i + 1)
    }
    if (rng.next() < 0.25) s = s[0].toUpperCase() + s.slice(1)
    return s
}

function shuffle<T>(rng: SeededRNG, list: T[]): T[] {
    for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1))
        ;[list[i], list[j]] = [list[j], list[i]]
    }
    return list
}

const clampRating = (v: number) => Math.max(1, Math.min(100, Math.round(v)))

/**
 * Each club's starting-five OVR before the shuffle, as lib/team-ovr.ts counts
 * it (first five on the roster, an empty slot is 0). Kept here so the engine
 * does not import the match builders.
 */
function startingFiveStrength(save: GameSave): Map<string, number> {
    const byId = new Map(save.players.map(p => [p.id, p]))
    const out = new Map<string, number>()
    for (const t of save.teams) {
        const five = [...new Set(t.rosterIds)].slice(0, 5).map(id => byId.get(id)).filter(p => p && !p.isRetired) as PlayerSaveData[]
        out.set(t.id, five.reduce((sum, p) => sum + evaluatePlayer(p).overallRating, 0) / 5)
    }
    return out
}

/**
 * Randomise a new career's world in place, seeded by the save id (so it is the
 * same on every load of it) or by `seed` (START-77: the club picker's world
 * seed, so a reload of the picker deals the same world).
 */
export function randomizeWorld(save: GameSave, seed: number = deriveSeed(save.saveId, "random-world")): void {
    const rng = new SeededRNG(seed)
    const T = RANDOM_WORLD_TUNING

    // New identities: a handle nobody had before, a face from someone else.
    const taken = new Set(save.players.map(p => p.nickname.toLowerCase()))
    const portraits = shuffle(rng, save.players.map(p => p.portraitPath).filter(Boolean))
    let face = 0
    for (const p of save.players) {
        if (p.isRetired) continue
        // NEWPLAYER-09: never a handle that spells a real team or brand ("fa"+"ze"+"ro").
        const unusable = (h: string) => taken.has(h.toLowerCase()) || stripForbidden(h.toLowerCase()) !== h.toLowerCase()
        let handle = randomHandle(rng)
        for (let tries = 0; unusable(handle); tries++) handle = randomHandle(rng) + (tries > 20 ? String(tries) : "")
        taken.add(handle.toLowerCase())
        p.nickname = handle
        p.name = handle
        if (p.portraitPath && face < portraits.length) p.portraitPath = portraits[face++]
        p.careerTeams = []
        p.proHistory = []
        const before = { ...p }
        const qualified = meetsRoleCriteria(p)
        for (const key of RATING_KEYS) p[key] = clampRating(p[key] + (rng.next() * 2 - 1) * T.STAT_JITTER)
        // START-72: the jitter must not cost a specialist his role (a third of
        // the clubs started with no IGL): his role's ratings stay as they were.
        if (qualified && !meetsRoleCriteria(p)) for (const key of ROLE_RATINGS[p.role] ?? []) p[key] = before[key]
        p.potential = Math.max(p.skill, clampRating(p.potential + (rng.next() * 2 - 1) * T.POTENTIAL_JITTER))
    }

    // Shuffle the rosters between clubs of the same tier and region (so a
    // club's players still come from its scene) and of about the same
    // strength (NEWPLAYER-02); contracts go with the players. SMOKEA-09: the
    // strength is measured after the rating jitter, so the five a club is
    // dealt is within the band of the five it had, as the picker shows it.
    const strength = startingFiveStrength(save)
    const byTier = new Map<string, GameSave["teams"]>()
    for (const t of save.teams) {
        const key = `${t.leagueTier || t.tier}|${t.region ?? ""}`
        byTier.set(key, [...(byTier.get(key) ?? []), t])
    }
    const bands: GameSave["teams"][] = []
    for (const teams of byTier.values()) {
        const sorted = teams.map(t => ({ t, ovr: strength.get(t.id) ?? 0 })).sort((a, b) => a.ovr - b.ovr || a.t.id.localeCompare(b.t.id))
        let band: typeof sorted = []
        for (const entry of sorted) {
            if (band.length && entry.ovr - band[0].ovr > T.SHUFFLE_OVR_BAND) { bands.push(band.map(e => e.t)); band = [] }
            band.push(entry)
        }
        if (band.length) bands.push(band.map(e => e.t))
    }
    const newTeamOf = new Map<string, string>()
    for (const teams of bands) {
        if (teams.length < 2) continue
        const rosters = shuffle(rng, teams.map(t => t.rosterIds))
        teams.forEach((t, i) => {
            t.rosterIds = rosters[i]
            for (const id of t.rosterIds) newTeamOf.set(id, t.id)
        })
    }
    for (const c of save.contracts) {
        const to = newTeamOf.get(c.playerId)
        if (to) c.teamId = to
    }
    save.randomWorld = true
}
