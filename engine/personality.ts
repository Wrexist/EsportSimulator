/**
 * Personalities and the dressing room (Phase 5.2).
 *
 * Every player has one archetype and 0–2 playstyle traits. Both are derived
 * deterministically: the archetype from mental stats, age and a hash of the
 * player id (youth prospects keep the archetype they rolled), the traits from
 * attributes and role. Archetypes change real numbers, all through the
 * helpers below so the UI copy (ARCHETYPE_INFO) and the engine read the same
 * PERSONALITY_TUNING values:
 *
 *  - morale: result swings, playing time (a regular starter left out of
 *    official matches), wage fairness, promises kept or broken;
 *  - contracts: wage asks, preferred length, renewal raise (manager and AI);
 *  - transfer requests (managed club, inbox decision with a deadline);
 *  - training gain (TrainingProcessor), a mentor's extra growth;
 *  - the captain softens defeats for the lineup he plays in.
 *
 * Engine safe: no store, no React. Deterministic: no RNG draws (hashes only).
 */

import type {
    GameSave,
    PersonalityArchetype,
    PlayerAppearances,
    PlayerPersonality,
    PlayerPromise,
    PlayerSaveData,
    PromiseKind,
    TeamSaveData,
} from "./save-types"
import { AI_SQUAD_TUNING, PERSONALITY_TUNING as T } from "@/lib/balance-tuning"
import { evaluatePlayer } from "./player-evaluation"
import { formatNumber, formatPercent, t } from "@/lib/i18n"

export type { PersonalityArchetype, PlayerPersonality, PlayerPromise, PromiseKind }

export const ARCHETYPES: readonly PersonalityArchetype[] = [
    "PROFESSIONAL", "AMBITIOUS", "LOYAL", "MERCENARY", "HOTHEAD", "LEADER", "SHOWMAN", "QUIET",
]

/** Playstyle traits the match engine reads (engine/match/round-sim/profile.ts). */
export const PLAYSTYLE_TRAITS = ["AGGRESSIVE", "PASSIVE", "CLUTCHER", "TRADE_FRAGGER"] as const
export type PlaystyleTrait = typeof PLAYSTYLE_TRAITS[number]

// ---------------------------------------------------------------- hashing

/** FNV-1a, 32 bit. */
function fnv(text: string): number {
    let h = 0x811c9dc5
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i)
        h = Math.imul(h, 0x01000193) >>> 0
    }
    return h >>> 0
}

/** Uniform [0, 1) from a string. */
export function hash01(text: string): number {
    // One extra avalanche round so ids that differ in the last character spread.
    let h = fnv(text)
    h = (h ^ (h >>> 16)) >>> 0
    h = Math.imul(h, 0x45d9f3b) >>> 0
    h = (h ^ (h >>> 16)) >>> 0
    return h / 4294967296
}

// ---------------------------------------------------------------- derivation

type StatSource = Partial<Pick<PlayerSaveData,
    "id" | "age" | "role" | "skill" | "potential" | "leader" | "teamwork" | "amicability" | "productivity"
    | "stressResistance" | "loyalty" | "creativity" | "clutch" | "reaction" | "awp">> & { entry?: number; trading?: number }

const n = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d)
const pos = (v: number): number => (v > 0 ? v : 0)

/**
 * Relative weights for each archetype from a player's stats. A weight of 0
 * rules an archetype out (a Leader needs a high leader stat, a Hothead low
 * stress resistance). Exported for the distribution test.
 */
export function archetypeWeights(p: StatSource): Record<PersonalityArchetype, number> {
    const age = n(p.age, 22)
    const leader = n(p.leader, 50)
    const teamwork = n(p.teamwork, 50)
    const amicability = n(p.amicability, 60)
    const productivity = n(p.productivity, 60)
    const stress = n(p.stressResistance, 50)
    const loyalty = n(p.loyalty, 60)
    const creativity = n(p.creativity, 50)
    const skill = n(p.skill, 50)
    const headroom = pos(n(p.potential, skill) - skill)
    return {
        LEADER: leader >= 70 ? 1.5 + (leader - 70) / 20 + (age >= 24 ? 0.6 : 0) + (teamwork >= 60 ? 0.3 : 0) : 0,
        HOTHEAD: stress < 45 ? 0.4 + (45 - stress) / 25 + (age <= 21 ? 0.3 : 0) : 0,
        PROFESSIONAL: 0.45 + pos(productivity - 70) / 40 + (age >= 25 ? 0.4 : 0) + (stress >= 60 ? 0.3 : 0),
        AMBITIOUS: 0.3 + Math.min(1, headroom / 40) + (age <= 23 ? 0.3 : 0) + (skill >= 60 ? 0.3 : 0),
        LOYAL: 0.2 + pos(loyalty - 60) / 50 + (teamwork >= 70 ? 0.3 : 0) + (age >= 27 ? 0.3 : 0),
        MERCENARY: 0.55 + pos(65 - loyalty) / 30 + (teamwork < 45 ? 0.4 : 0) + (age >= 26 ? 0.3 : 0),
        SHOWMAN: 0.2 + pos(creativity - 55) / 25 + (amicability >= 65 ? 0.15 : 0),
        QUIET: 0.5 + (amicability < 55 ? 0.3 : 0) + (stress >= 55 ? 0.3 : 0) + (creativity < 45 ? 0.3 : 0),
    }
}

/** Deterministic archetype: a hash-weighted pick over archetypeWeights. */
export function deriveArchetype(p: StatSource): PersonalityArchetype {
    const weights = archetypeWeights(p)
    const total = ARCHETYPES.reduce((s, a) => s + weights[a], 0)
    let roll = hash01(`personality|${p.id ?? ""}`) * total
    for (const a of ARCHETYPES) {
        roll -= weights[a]
        if (roll < 0) return a
    }
    return "PROFESSIONAL"
}

/**
 * Youth prospects roll one of six types (engine/prospect-generator.ts) that
 * shape their starting stats; the type is kept as their archetype.
 */
export const PROSPECT_TYPE_ARCHETYPE: Record<string, PersonalityArchetype> = {
    PRODIGY: "AMBITIOUS",
    GRINDER: "PROFESSIONAL",
    NATURAL: "QUIET",
    CLUTCH_GENE: "SHOWMAN",
    TEAM_PLAYER: "LOYAL",
    LONE_WOLF: "MERCENARY",
}

/**
 * Playstyle traits from attributes and role (0–2). Entry fraggers with an
 * aggressive profile play AGGRESSIVE; AWPers and support anchors who hold
 * play PASSIVE; high clutch with high stress resistance is CLUTCHER; high
 * trading (or teamwork when trading is unknown) is TRADE_FRAGGER.
 */
export function deriveTraits(p: StatSource): PlaystyleTrait[] {
    const role = String(p.role ?? "").toUpperCase()
    const creativity = n(p.creativity, 50)
    const reaction = n(p.reaction, 50)
    const stress = n(p.stressResistance, 50)
    const clutch = n(p.clutch, 50)
    const teamwork = n(p.teamwork, 50)
    const aggression = typeof p.entry === "number" ? (p.entry + reaction) / 2 : (reaction + creativity) / 2
    const out: PlaystyleTrait[] = []
    if (role.includes("ENTRY") && aggression >= T.TRAIT_AGGRESSIVE_MIN) out.push("AGGRESSIVE")
    else if ((role.includes("AWP") && creativity < T.TRAIT_PASSIVE_AWP_MAX_CREATIVITY)
        || (role.includes("SUPPORT") && teamwork >= T.TRAIT_PASSIVE_ANCHOR_TEAMWORK && creativity < T.TRAIT_PASSIVE_ANCHOR_MAX_CREATIVITY)) out.push("PASSIVE")
    if (clutch >= T.TRAIT_CLUTCHER_MIN && stress >= T.TRAIT_CLUTCHER_MIN - 5) out.push("CLUTCHER")
    const trading = typeof p.trading === "number" ? p.trading : null
    const trades = trading !== null ? trading >= T.TRAIT_TRADER_MIN : (teamwork + reaction) / 2 >= T.TRAIT_TRADER_PROXY_MIN && !role.includes("AWP")
    if (trades && out.length < 2) out.push("TRADE_FRAGGER")
    return out.slice(0, 2)
}

/**
 * Give a player a personality (and traits) if he has none. Idempotent: an
 * existing archetype is kept, and traits are only derived when unset (a mod
 * or legend may ship its own). `archetype` forces the archetype (youth).
 */
export function ensurePersonality(p: PlayerSaveData, archetype?: PersonalityArchetype): PlayerSaveData {
    if (!p.personality || !ARCHETYPES.includes(p.personality.archetype)) {
        p.personality = { ...(p.personality ?? {}), archetype: archetype ?? deriveArchetype(p as StatSource) }
    }
    if (!Array.isArray(p.traits)) p.traits = deriveTraits(p as StatSource)
    return p
}

/** Assign personalities to every player missing one. Returns how many were assigned. */
export function assignPersonalities(players: PlayerSaveData[]): number {
    let assigned = 0
    for (const p of players) {
        if (!p || typeof p.id !== "string") continue
        const had = !!p.personality && ARCHETYPES.includes(p.personality.archetype) && Array.isArray(p.traits)
        ensurePersonality(p)
        if (!had) assigned++
    }
    return assigned
}

// ---------------------------------------------------------------- amicability

/** The snapshot gives every player this amicability: a placeholder, not a trait. */
export const SNAPSHOT_AMICABILITY = 70

/**
 * Deterministic amicability (how easy-going he is): his archetype's base
 * plus a triangular id-hash spread (PERSONALITY_TUNING.AMICABILITY_*).
 * Leaders and Loyal players run warm, Hotheads and Mercenaries cold. Read by
 * pair synergy (two players under 40 clash, one under 20 sours every pair)
 * and the dressing-room rift (two starters under 35 after a bad run).
 */
export function deriveAmicability(p: Pick<PlayerSaveData, "id"> & Partial<PlayerSaveData>): number {
    const base = T.AMICABILITY_BASE[getArchetype(p)]
    const spread = (hash01(`amicability|${p.id}`) + hash01(`amicability-b|${p.id}`) - 1) * T.AMICABILITY_SPREAD
    return Math.max(T.AMICABILITY_MIN, Math.min(T.AMICABILITY_MAX, Math.round(base + spread)))
}

/**
 * Players still on the snapshot placeholder (legends keep their own values)
 * get a derived amicability. Run after personalities are assigned, so the
 * archetype it reads is the one he keeps. Idempotent. Returns how many changed.
 */
export function spreadPlaceholderAmicability(players: PlayerSaveData[]): number {
    let changed = 0
    for (const p of players) {
        if (!p || typeof p.id !== "string" || p.isLegendary) continue
        if (typeof p.amicability === "number" && p.amicability !== SNAPSHOT_AMICABILITY) continue
        const next = deriveAmicability(p)
        if (next !== p.amicability) changed++
        p.amicability = next
    }
    return changed
}

/** The player's archetype (derived on the fly for a record that predates v9). */
export function getArchetype(p: Pick<PlayerSaveData, "id"> & Partial<PlayerSaveData>): PersonalityArchetype {
    const a = p.personality?.archetype
    return a && ARCHETYPES.includes(a) ? a : deriveArchetype(p as StatSource)
}

// ---------------------------------------------------------------- effects (pure)

/** Morale result swing multiplier (win: delta > 0). */
export function resultMoraleFactor(archetype: PersonalityArchetype, delta: number): number {
    if (archetype === "HOTHEAD") return T.RESULT_HOTHEAD
    if (archetype === "QUIET") return T.RESULT_QUIET
    if (archetype === "SHOWMAN" && delta > 0) return T.RESULT_SHOWMAN_WIN
    if (archetype === "PROFESSIONAL" && delta < 0) return T.RESULT_PROFESSIONAL_LOSS
    return 1
}

/** Weekly bench morale loss multiplier. */
export function benchMoraleFactor(archetype: PersonalityArchetype): number {
    if (archetype === "AMBITIOUS" || archetype === "SHOWMAN") return T.BENCH_FACTOR_HIGH
    if (archetype === "LOYAL" || archetype === "QUIET") return T.BENCH_FACTOR_LOW
    return 1
}

/** Training gain multiplier (TrainingProcessor). */
export function trainingFactor(archetype: PersonalityArchetype): number {
    if (archetype === "PROFESSIONAL") return T.TRAINING_PROFESSIONAL
    if (archetype === "HOTHEAD" || archetype === "SHOWMAN") return T.TRAINING_DISTRACTED
    return 1
}

/** Archetypes that mind being paid below a lower-rated teammate. */
export function caresAboutWages(archetype: PersonalityArchetype): boolean {
    return archetype === "MERCENARY" || archetype === "AMBITIOUS"
}

/** Archetypes that ask to leave after weeks of low morale. */
export function mayRequestTransfer(archetype: PersonalityArchetype): boolean {
    return archetype === "AMBITIOUS" || archetype === "MERCENARY"
}

const TIER_LEVEL: Record<string, number> = { S_TIER: 3, A_TIER: 2, B_TIER: 1, C_TIER: 0 }

/** A player's level on the league-tier scale (0 = C .. 3 = S) from his overall rating. */
export function playerLevel(overallRating: number): number {
    if (overallRating >= T.LEVEL_S_OVR) return 3
    if (overallRating >= T.LEVEL_A_OVR) return 2
    if (overallRating >= T.LEVEL_B_OVR) return 1
    return 0
}

/** Tiers between the player's level and the buyer's league tier (positive = club below him). */
export function levelGap(overallRating: number, buyer?: Partial<Pick<TeamSaveData, "leagueTier">> | null): number {
    if (!buyer?.leagueTier || !(buyer.leagueTier in TIER_LEVEL)) return 0
    return playerLevel(overallRating) - TIER_LEVEL[buyer.leagueTier]
}

/**
 * Wage ask multiplier by archetype, for the manager's negotiation and every AI
 * signing (recruitmentSalary). Loyal asks less, Mercenary more, Ambitious a
 * premium to join a club AMBITIOUS_GAP or more tiers below his level.
 */
export function archetypeWageFactor(archetype: PersonalityArchetype, overallRating: number, buyer?: Partial<Pick<TeamSaveData, "leagueTier">> | null): number {
    if (archetype === "LOYAL") return T.WAGE_LOYAL
    if (archetype === "MERCENARY") return T.WAGE_MERCENARY
    if (archetype === "AMBITIOUS" && levelGap(overallRating, buyer) >= T.AMBITIOUS_GAP) return T.WAGE_AMBITIOUS_BELOW
    return 1
}

/** Preferred contract length multiplier (manager negotiation). */
export function contractLengthFactor(archetype: PersonalityArchetype): number {
    if (archetype === "LOYAL") return T.LENGTH_LOYAL
    if (archetype === "MERCENARY") return T.LENGTH_MERCENARY
    return 1
}

/** Renewal wage multiplier from the base one (1.1 → Loyal 1.05, Mercenary 1.2). */
export function renewalMultiplier(archetype: PersonalityArchetype, base: number): number {
    const raise = base - 1
    if (archetype === "LOYAL") return 1 + raise * T.RENEWAL_RAISE_LOYAL
    if (archetype === "MERCENARY") return 1 + raise * T.RENEWAL_RAISE_MERCENARY
    return base
}

/**
 * Renewed weekly wage, the same rule for the manager's Renew button and AI
 * renewals: the usual raise (AI_SQUAD_TUNING.RENEWAL_SALARY_MULTIPLIER) scaled
 * by his archetype, and at least a share of what the market pays a player of
 * his level (RENEWAL_MARKET_SHARE of the opening ask a new club would hear),
 * moving at most RENEWAL_MAX_STEP times his current wage per renewal. Before,
 * a player who grew into a star renewed for his old wage plus a tenth forever.
 */
export function renewalSalary(p: Pick<PlayerSaveData, "id"> & Partial<PlayerSaveData>, currentSalary: number, currentWeek?: number): number {
    const archetype = getArchetype(p)
    const raised = currentSalary * renewalMultiplier(archetype, AI_SQUAD_TUNING.RENEWAL_SALARY_MULTIPLIER)
    if (typeof p.skill !== "number") return Math.round(raised)
    const evaluation = evaluatePlayer(p as PlayerSaveData, undefined, undefined, currentWeek)
    const market = evaluation.transferValue / 100 * archetypeWageFactor(archetype, evaluation.overallRating) * AI_SQUAD_TUNING.RENEWAL_MARKET_SHARE
    const capped = Math.min(market, Math.max(raised, currentSalary * AI_SQUAD_TUNING.RENEWAL_MAX_STEP))
    return Math.round(Math.max(raised, capped))
}

// ---------------------------------------------------------------- captain & mentor

type Roster = Pick<TeamSaveData, "id" | "rosterIds"> & { dressingRoom?: TeamSaveData["dressingRoom"] }
type PlayerLookup = (id: string) => PlayerSaveData | undefined

/**
 * Highest leader stat among the fit starters (the first five; roster order
 * breaks ties). Audit 17 MODES-14: the captain's shield only counts when he
 * plays, so a benched or injured leader is the pick only when no starter can be.
 */
export function defaultCaptainId(team: Roster, lookup: PlayerLookup): string | null {
    const best = (ids: readonly string[], fitOnly: boolean): PlayerSaveData | undefined => {
        let top: PlayerSaveData | undefined
        for (const id of ids) {
            const p = lookup(id)
            if (!p || p.isRetired || (fitOnly && p.injury && p.injury.weeksRemaining > 0)) continue
            if (!top || n(p.leader, 50) > n(top.leader, 50)) top = p
        }
        return top
    }
    return (best(team.rosterIds.slice(0, 5), true) ?? best(team.rosterIds, true) ?? best(team.rosterIds, false))?.id ?? null
}

/** The club's captain: the manager's pick while he is on the roster, else the default. */
export function captainId(team: Roster, lookup: PlayerLookup): string | null {
    const picked = team.dressingRoom?.captainId
    if (picked && team.rosterIds.includes(picked) && !lookup(picked)?.isRetired) return picked
    return defaultCaptainId(team, lookup)
}

/** Share of defeat morale the captain spares the lineup he plays in. */
export function captainDefeatShield(captain: Pick<PlayerSaveData, "leader"> & Partial<PlayerSaveData>): number {
    const base = n(captain.leader, 50) / T.CAPTAIN_LEADER_DIVISOR / 100
    const leader = getArchetype(captain as PlayerSaveData) === "LEADER" ? T.CAPTAIN_LEADER_BONUS : 0
    return Math.max(0, Math.min(T.CAPTAIN_MAX_SHIELD, base + leader))
}

/** Defeat shield for a lineup: the captain's when he is in it, else 0. */
export function lineupDefeatShield(team: Roster, lineupIds: readonly string[], lookup: PlayerLookup): number {
    const id = captainId(team, lookup)
    if (!id || !lineupIds.includes(id)) return 0
    const p = lookup(id)
    return p ? captainDefeatShield(p) : 0
}

/**
 * Morale delta for one player after a result: the tier/derby/psychologist
 * delta scaled by his archetype, defeats softened by the captain's shield.
 */
export function playerResultMorale(p: Pick<PlayerSaveData, "id"> & Partial<PlayerSaveData>, delta: number, shield = 0): number {
    let d = delta * resultMoraleFactor(getArchetype(p), delta)
    if (d < 0 && shield > 0) d *= 1 - shield
    return d
}

export function canMentor(p: Partial<PlayerSaveData> & Pick<PlayerSaveData, "id">): boolean {
    const a = getArchetype(p)
    return n(p.age, 0) >= T.MENTOR_MIN_AGE && (a === "LEADER" || a === "PROFESSIONAL") && !p.isRetired
}

export function canBeMentored(p: Partial<PlayerSaveData>): boolean {
    return n(p.age, 99) <= T.MENTEE_MAX_AGE && !p.isRetired
}

/** Training gain multiplier from a valid mentorship on this club. */
export function mentorTrainingFactor(team: Roster, playerId: string, lookup: PlayerLookup): number {
    const pair = team.dressingRoom?.mentorships?.find(m => m.menteeId === playerId)
    if (!pair || !team.rosterIds.includes(pair.mentorId) || !team.rosterIds.includes(playerId)) return 1
    const mentor = lookup(pair.mentorId), mentee = lookup(playerId)
    return mentor && mentee && canMentor(mentor) && canBeMentored(mentee) ? T.MENTOR_TRAINING : 1
}

/** Drop mentorships whose mentor left, retired or no longer qualifies, or whose mentee aged out. */
export function pruneMentorships(team: Roster & TeamSaveData, lookup: PlayerLookup): void {
    const pairs = team.dressingRoom?.mentorships
    if (!pairs?.length) return
    team.dressingRoom!.mentorships = pairs.filter(m => {
        const mentor = lookup(m.mentorId), mentee = lookup(m.menteeId)
        return !!mentor && !!mentee && team.rosterIds.includes(m.mentorId) && team.rosterIds.includes(m.menteeId)
            && canMentor(mentor) && canBeMentored(mentee)
    })
}

// ---------------------------------------------------------------- appearances

/** Official = a tournament or league match, not a scrim or friendly. */
export function isOfficialMatch(m: { tournamentId?: string | null; isScrim?: boolean }): boolean {
    return !!m.tournamentId && m.tournamentId !== "SCRIM" && !m.isScrim
}

function appsFor(p: PlayerSaveData, teamId: string): PlayerAppearances {
    const personality = ensurePersonality(p).personality!
    if (!personality.apps || personality.apps.teamId !== teamId) personality.apps = { teamId, starts: 0, benched: 0, regular: false }
    return personality.apps
}

/**
 * After an official match: the lineup started, every other fit roster player
 * sat it out. A player who starts REGULAR_STARTS in a row becomes a regular
 * starter; sitting out resets the start run and counts towards the bench
 * complaint and a "you'll start" promise.
 */
export function recordAppearances(team: Pick<TeamSaveData, "id" | "rosterIds">, lineupIds: readonly string[], lookup: PlayerLookup): void {
    const lineup = new Set(lineupIds)
    for (const id of team.rosterIds) {
        const p = lookup(id)
        if (!p || p.isRetired) continue
        const apps = appsFor(p, team.id)
        const promise = p.personality!.promise
        if (lineup.has(id)) {
            apps.starts++
            apps.benched = 0
            if (apps.starts >= T.REGULAR_STARTS) apps.regular = true
            if (promise?.kind === "START") {
                promise.benchedRun = 0
                promise.starts = (promise.starts ?? 0) + 1
            }
        } else if (!p.injury) {
            apps.benched++
            apps.starts = 0
            if (promise?.kind === "START") promise.benchedRun = (promise.benchedRun ?? 0) + 1
        }
    }
}

// ---------------------------------------------------------------- promises

/** Weeks a promise of this kind runs. */
export function promiseWindow(kind: PromiseKind): number {
    return kind === "START" ? T.PROMISE_START_WEEKS : T.PROMISE_COMPETE_WEEKS
}

/**
 * Record a promise to a player (the manager's word, e.g. from a transfer
 * request). Replaces an open one. COMPETE remembers the club's world rank.
 */
export function recordPromise(save: Pick<GameSave, "currentWeek" | "teams">, player: PlayerSaveData, kind: PromiseKind, teamId?: string): PlayerPromise {
    ensurePersonality(player)
    const team = save.teams.find(t => t.id === teamId) ?? save.teams.find(t => t.rosterIds.includes(player.id))
    const promise: PlayerPromise = {
        kind,
        teamId: team?.id ?? "",
        madeWeek: save.currentWeek,
        deadlineWeek: save.currentWeek + promiseWindow(kind),
        ...(kind === "COMPETE" ? { baselineRank: team?.worldRanking ?? 999 } : { benchedRun: 0, starts: 0 }),
    }
    player.personality!.promise = promise
    return promise
}

/** The player's open promise, if any. */
export function activePromise(p: Partial<PlayerSaveData>): PlayerPromise | null {
    return p.personality?.promise ?? null
}

export type PromiseVerdict = "KEPT" | "BROKEN" | "OPEN" | "LAPSED"

/**
 * Where a promise stands this week. START is broken once he sits out
 * PROMISE_START_BENCH_LIMIT official matches in a row while fit; at the
 * deadline it is kept if he started at least one official match since it was
 * made, and lapses without effect if he never did (injured throughout, or no
 * official matches). A START promise from before `starts` was counted keeps
 * the old rule (kept at the deadline). COMPETE is kept by a trophy or a climb
 * of PROMISE_COMPETE_RANK_GAIN world-ranking places, broken at the deadline.
 */
export function promiseVerdict(promise: PlayerPromise, team: Pick<TeamSaveData, "worldRanking" | "trophies"> | undefined, week: number): PromiseVerdict {
    if (promise.kind === "START") {
        if ((promise.benchedRun ?? 0) >= T.PROMISE_START_BENCH_LIMIT) return "BROKEN"
        if (week < promise.deadlineWeek) return "OPEN"
        return promise.starts === 0 ? "LAPSED" : "KEPT"
    }
    const trophy = (team?.trophies ?? []).some(t => t.week >= promise.madeWeek)
    // An unranked club (no baseline) can only keep it with a trophy.
    const baseline = promise.baselineRank ?? 999
    const climbed = baseline < 999 && (team?.worldRanking ?? 999) <= baseline - T.PROMISE_COMPETE_RANK_GAIN
    if (trophy || climbed) return "KEPT"
    return week >= promise.deadlineWeek ? "BROKEN" : "OPEN"
}

const PROMISE_KINDS: readonly PromiseKind[] = ["START", "COMPETE"]

/** Promise wording, translated when read (getters run at render time). */
export const PROMISE_LABEL = Object.fromEntries(PROMISE_KINDS.map(kind => [kind, {
    get promise() { return t(`promise.${kind}.promise`) },
    get kept() { return t(`promise.${kind}.kept`) },
    get broken() { return t(`promise.${kind}.broken`) },
}])) as Record<PromiseKind, { readonly promise: string; readonly kept: string; readonly broken: string }>

// ---------------------------------------------------------------- UI copy

export interface ArchetypeInfo {
    readonly label: string
    /** One line: who he is. */
    readonly short: string
    /** Every effect the engine applies, one line each. */
    readonly effects: string[]
}

// In the active language's style ("−10 %", "0,5×"; I18N-05), so only called when the text is read.
const pct = (x: number) => formatPercent(Math.round(Math.abs(x) * 100))
const plusPct = (factor: number) => `${factor >= 1 ? "+" : "−"}${pct(factor - 1)}`
const times = (factor: number) => formatNumber(factor, 2)

/** Lines shared by every archetype (shown once on the player page). */
export function dressingRoomRules(): string[] {
    return [
        t("personality.rules.bench", { starts: T.REGULAR_STARTS, matches: T.BENCH_MATCHES, perWeek: T.BENCH_MORALE_PER_WEEK, floor: T.BENCH_MORALE_FLOOR }),
        t("personality.rules.results"),
    ]
}

type Line = readonly [key: string, params?: Record<string, string | number>]
const MENTOR: Line = ["mentor", { maxAge: T.MENTEE_MAX_AGE, minAge: T.MENTOR_MIN_AGE }]
const wageUnhappy = (): Line => ["wageUnhappy", { perWeek: T.WAGE_MORALE_PER_WEEK, floor: T.WAGE_MORALE_FLOOR, share: pct(T.WAGE_FAIRNESS_SHARE), gap: T.WAGE_FAIRNESS_MIN_GAP }]
const REQUEST: Line = ["request", { weeks: T.REQUEST_AFTER_WEEKS, morale: T.UNHAPPY_MORALE }]
const distracted = (): Line => ["training", { gain: plusPct(T.TRAINING_DISTRACTED) }]

/** Every effect the engine applies per archetype, as translation keys under personality.effect.* (built when read: the numbers follow the language). */
const archetypeEffects = (): Record<PersonalityArchetype, Line[]> => ({
    PROFESSIONAL: [["training", { gain: plusPct(T.TRAINING_PROFESSIONAL) }], ["professionalLoss", { pct: pct(1 - T.RESULT_PROFESSIONAL_LOSS) }], MENTOR],
    AMBITIOUS: [["benchFast", { factor: times(T.BENCH_FACTOR_HIGH) }], wageUnhappy(), ["ambitiousWage", { wage: plusPct(T.WAGE_AMBITIOUS_BELOW), gap: T.AMBITIOUS_GAP }], REQUEST],
    LOYAL: [["loyalWage", { wage: plusPct(T.WAGE_LOYAL), length: plusPct(T.LENGTH_LOYAL) }], ["loyalRaise", { pct: pct(T.RENEWAL_RAISE_LOYAL) }], ["loyalBench", { factor: times(T.BENCH_FACTOR_LOW) }]],
    MERCENARY: [["mercWage", { wage: plusPct(T.WAGE_MERCENARY), length: pct(1 - T.LENGTH_MERCENARY) }], ["mercRaise", { factor: times(T.RENEWAL_RAISE_MERCENARY) }], wageUnhappy(), ["mercBid", { n: Math.abs(T.MERCENARY_BID_REJECT_MORALE) }], REQUEST],
    HOTHEAD: [["hothead", { factor: times(T.RESULT_HOTHEAD) }], distracted()],
    LEADER: [["leaderCaptain", { pct: pct(T.CAPTAIN_LEADER_BONUS) }], MENTOR],
    SHOWMAN: [["showmanWin", { pct: plusPct(T.RESULT_SHOWMAN_WIN) }], ["benchFast", { factor: times(T.BENCH_FACTOR_HIGH) }], distracted()],
    QUIET: [["quiet", { pct: pct(1 - T.RESULT_QUIET) }], ["benchFast", { factor: times(T.BENCH_FACTOR_LOW) }]],
})

/** Label, one-liner and effects per archetype, translated when read. */
export const ARCHETYPE_INFO = Object.fromEntries(ARCHETYPES.map(a => [a, {
    get label() { return t(`arch.${a}.label`) },
    get short() { return t(`arch.${a}.short`) },
    get effects() { return archetypeEffects()[a].map(([key, params]) => t(`personality.effect.${key}`, params)) },
}])) as Record<PersonalityArchetype, ArchetypeInfo>



/** Duel-rating effects as the script-v1 round engine applies them (round-sim/simulate.ts); 1 point ≈ 3.5 aim. */
export const TRAIT_INFO = Object.fromEntries(PLAYSTYLE_TRAITS.map(trait => [trait, {
    get label() { return t(`trait.${trait}.label`) },
    get effect() { return t(`trait.${trait}.effect`) },
}])) as Record<PlaystyleTrait, { readonly label: string; readonly effect: string }>

/** Contract-demand lines for the negotiation screen (only those that apply). They sit next to the archetype chip, so they don't name it again (MARKET-04, 2026-11-17). */
export function contractDemandLines(archetype: PersonalityArchetype, overallRating: number, buyer?: Partial<Pick<TeamSaveData, "leagueTier">> | null): string[] {
    const included = t("demand.included")
    switch (archetype) {
        case "LOYAL": return [t("demand.loyal", { wage: plusPct(T.WAGE_LOYAL), length: plusPct(T.LENGTH_LOYAL) }), included]
        case "MERCENARY": return [t("demand.mercenary", { wage: plusPct(T.WAGE_MERCENARY), length: pct(1 - T.LENGTH_MERCENARY) }), included]
        case "AMBITIOUS": return levelGap(overallRating, buyer) >= T.AMBITIOUS_GAP
            ? [t("demand.ambitiousBelow", { gap: T.AMBITIOUS_GAP, wage: plusPct(T.WAGE_AMBITIOUS_BELOW) }), included]
            : [t("demand.ambitiousClose")]
        default: return [t("demand.none")]
    }
}
