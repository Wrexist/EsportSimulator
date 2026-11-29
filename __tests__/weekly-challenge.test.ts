/**
 * Weekly Challenge: the week's challenge is the same for everyone (ISO week,
 * seeds, rule), every rule deals a pool a full draft fits in, and a run
 * through the store keeps its week and lands on the week's list.
 */
import { useGameStore } from "@/store/game-store"
import { buildDraftPool, compareIds, draftComplete, draftCupOutcome, pickCupField, DRAFT_ROLES, type DraftPick, type DraftPool } from "@/engine/draft-cup"
import {
    isoWeek, nextWeeklyChangeAt, ruleAllows, weeklyChallenge, weeklyChallengeForKey, weeklyChallengeOfRun, weeklyDeal, weeklyDealMatches, WEEKLY_RULES,
} from "@/engine/weekly-challenge"
import { checkWeeklySetup, type DraftCupSetup } from "@/engine/draft-cup-setup"
import { buildDraftCupWorld } from "@/lib/draft-cup-world"
import { loadWeeklyRuns, recordWeeklyRun, weeklyBest, weeklyRunsFor, type WeeklyRunRecord } from "@/lib/weekly-runs"
import { loadDraftCupRuns, recordDraftCupRun } from "@/lib/draft-cup-runs"
import { dealFitsWorld, loadDraftCupBoard, saveDraftCupBoard } from "@/lib/draft-cup-board"
import type { GameSave } from "@/engine/save-types"

jest.mock("@/data", () => {
    const actual = jest.requireActual("@/data")
    const { SnapshotLoader } = jest.requireActual("@/data/snapshot-loader")
    const nodePath = jest.requireActual("node:path")
    return { ...actual, snapshotLoader: new SnapshotLoader(nodePath.join(process.cwd(), "public/data/snapshot")) }
})
jest.mock("@/engine/worker/week-processor-bridge", () => {
    const { WeekProcessorBridge } = require("@/engine/worker/week-processor-client")
    return { weekProcessorBridge: new WeekProcessorBridge(() => { throw new Error("No browser worker in Node fixture") }) }
})
jest.mock("@/engine/manager-career-profile", () => ({ recordCareerProgress: jest.fn().mockResolvedValue(undefined), recordNewCampaign: jest.fn() }))

jest.setTimeout(600_000)

/**
 * Minimal localStorage for the device lists (node test environment). Set up
 * only once the game data is loaded: with a window the snapshot loader would fetch.
 */
const store = new Map<string, string>()
function deviceShim() {
    ;(globalThis as { window?: unknown }).window ??= globalThis
    ;(globalThis as { localStorage?: unknown }).localStorage ??= {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, String(v)) },
        removeItem: (k: string) => { store.delete(k) },
    }
}

/** Best affordable five: the priciest pick per role that still leaves the cheapest for the rest. */
function greedyDraft(pool: DraftPool, budget: number): DraftPick[] {
    const picks: DraftPick[] = []
    let left = budget
    DRAFT_ROLES.forEach((role, i) => {
        const reserve = DRAFT_ROLES.slice(i + 1).reduce((s, r) => s + Math.min(...pool[r].map(o => o.price)), 0)
        const option = pool[role].filter(o => o.price <= left - reserve).sort((a, b) => b.price - a.price)[0]
        picks.push({ playerId: option.playerId, role, price: option.price })
        left -= option.price
    })
    return picks
}

describe("the week's challenge", () => {
    test("ISO weeks: Monday to Sunday, week 1 holds the year's first Thursday", () => {
        expect(isoWeek(new Date("2026-12-07T10:00:00Z"))).toMatchObject({ year: 2026, week: 50 })
        expect(isoWeek(new Date("2026-12-13T23:59:00Z"))).toMatchObject({ year: 2026, week: 50 })
        expect(isoWeek(new Date("2026-12-14T00:00:00Z"))).toMatchObject({ year: 2026, week: 51 })
        // 1 Jan 2027 is a Friday: it belongs to 2026's last week.
        expect(isoWeek(new Date("2027-01-01T12:00:00Z"))).toMatchObject({ year: 2026, week: 53 })
        expect(isoWeek(new Date("2027-01-04T12:00:00Z"))).toMatchObject({ year: 2027, week: 1 })
    })

    test("every day of a week gives the same challenge; the next week another", () => {
        const mon = weeklyChallenge(new Date("2026-12-07T00:00:00Z"))
        const sun = weeklyChallenge(new Date("2026-12-13T22:00:00Z"))
        expect(sun).toEqual(mon)
        expect(mon.key).toBe("2026-W50")
        expect(mon.starts).toBe("2026-12-07")
        expect(mon.ends).toBe("2026-12-13")
        const next = weeklyChallenge(new Date("2026-12-14T00:00:00Z"))
        expect(next.key).toBe("2026-W51")
        expect(next.worldSeed).not.toBe(mon.worldSeed)
        expect(next.rule.id).not.toBe(mon.rule.id)
        expect(weeklyChallengeForKey("2026-W50")).toEqual(mon)
        expect(weeklyChallengeForKey("2026-W99")).toBeNull()
        expect(weeklyChallengeForKey("nope")).toBeNull()
    })

    test("the rules take turns: each one comes round within a cycle", () => {
        const seen = new Set<string>()
        for (let i = 0; i < WEEKLY_RULES.length; i++) seen.add(weeklyChallenge(new Date(Date.UTC(2026, 11, 7 + i * 7))).rule.id)
        expect(seen.size).toBe(WEEKLY_RULES.length)
    })

    test("age rules", () => {
        const youth = WEEKLY_RULES.find(r => r.id === "youth")!
        const veterans = WEEKLY_RULES.find(r => r.id === "veterans")!
        expect(ruleAllows(youth, { age: youth.maxAge })).toBe(true)
        expect(ruleAllows(youth, { age: youth.maxAge! + 1 })).toBe(false)
        expect(ruleAllows(veterans, { age: veterans.minAge! - 1 })).toBe(false)
        expect(ruleAllows(veterans, { age: undefined })).toBe(false)
    })
})

describe("every rule deals a pool a full draft fits in", () => {
    let world: GameSave
    beforeAll(async () => { world = await buildDraftCupWorld(weeklyChallenge(new Date("2026-12-07T00:00:00Z")).worldSeed) })

    test.each(WEEKLY_RULES.map(r => [r.id, r] as const))("%s", (_id, rule) => {
        const c = weeklyChallenge(new Date("2026-12-07T00:00:00Z"))
        const byId = new Map(world.players.map(p => [p.id, p]))
        const field = pickCupField(world.teams, byId as never, rule.difficulty, c.fieldSeed)
        expect(field).toHaveLength(7)
        const pool = buildDraftPool(world.players, world.teams, field, c.poolSeed, p => ruleAllows(rule, p))
        for (const role of DRAFT_ROLES) {
            expect(pool[role].length).toBeGreaterThanOrEqual(4)
            for (const o of pool[role]) expect(ruleAllows(rule, byId.get(o.playerId)!)).toBe(true)
        }
        expect(draftComplete(greedyDraft(pool, rule.budget), rule.budget)).toBe(true)
        // Same seeds, same deal.
        expect(buildDraftPool(world.players, world.teams, field, c.poolSeed, p => ruleAllows(rule, p))).toEqual(pool)
    })

    test("the same week's seed rebuilds the same world", async () => {
        const again = await buildDraftCupWorld(weeklyChallenge(new Date("2026-12-10T00:00:00Z")).worldSeed)
        expect(again.players.map(p => [p.id, p.age, p.role])).toEqual(world.players.map(p => [p.id, p.age, p.role]))
    })
})

test("a run keeps its week and goes on the week's list", async () => {
    const c = weeklyChallenge(new Date("2026-12-07T00:00:00Z"))
    const world = await buildDraftCupWorld(c.worldSeed)
    const byId = new Map(world.players.map(p => [p.id, p]))
    const opponentIds = pickCupField(world.teams, byId as never, c.rule.difficulty, c.fieldSeed)
    const pool = buildDraftPool(world.players, world.teams, opponentIds, c.poolSeed, p => ruleAllows(c.rule, p))
    const picks = greedyDraft(pool, c.rule.budget)
    await useGameStore.getState().initializeNewGame("Weekly run", world.playerTeamId, undefined, {
        draftCup: {
            world: structuredClone(world),
            setup: {
                teamName: "Week Five", shortName: "WKF", primaryColor: "#3B82F6", secondaryColor: "#1E40AF",
                difficulty: c.rule.difficulty, budget: c.rule.budget, picks, opponentIds,
                weekly: { key: c.key, rule: c.rule.id },
            },
        },
    })
    let s = useGameStore.getState()
    expect(s.error ?? null).toBeNull()
    const cup = s.draftCup!
    expect(cup.weekly).toEqual({ key: c.key, rule: c.rule.id })
    // SMOKEB-01: the cup is named by its mode.
    expect(s.tournaments.find(t => t.id === cup.tournamentId)!.name).toBe("Weekly Challenge")

    for (let guard = 0; guard < 6 && !draftCupOutcome(useGameStore.getState() as never); guard++) {
        s = useGameStore.getState()
        const mine = s.scheduledMatches.find(m => m.week === s.currentWeek && (m.homeTeamId === cup.teamId || m.awayTeamId === cup.teamId))
        if (mine) {
            if (s.timeMode === "HYBRID_DAILY") useGameStore.setState({ currentDay: Math.max(s.currentDay, mine.day ?? 0) })
            expect(await useGameStore.getState().simulateInstantMatch(mine.id)).toBe(true)
            continue
        }
        await useGameStore.getState().advanceWeek()
    }
    deviceShim()
    expect(await useGameStore.getState().settleDraftCup()).toBe(true)
    const outcome = draftCupOutcome(useGameStore.getState() as never)!
    const runs = weeklyRunsFor(c.key)
    expect(runs.map(r => r.score)).toEqual([outcome.score])
    // MATCHENGINE-03: keyed by the cup, so a re-imported copy is the same run.
    expect(runs[0].runId).toBe(cup.tournamentId)
    expect(runs[0].modded).toBeUndefined()
    expect(weeklyBest(c.key)?.teamName).toBe("Week Five")
    // Not on the normal Draft Cup list.
    expect(JSON.parse(store.get("esim_draft_cup_runs_v1") ?? "[]")).toEqual([])
})

// ─── Audit 2026-11-28 (weekly logic and storage) ──────────────────────────

describe("week keys and the week change (CODE-09, nextWeeklyChangeAt)", () => {
    test("two years of weeks: every key round-trips, and no two weeks in a row share a rule", () => {
        let prev = weeklyChallenge(new Date(Date.UTC(2025, 11, 29)))
        for (let i = 1; i < 104; i++) {
            const c = weeklyChallenge(new Date(Date.UTC(2025, 11, 29 + i * 7, 12)))
            expect(weeklyChallengeForKey(c.key)).toEqual(c)
            expect(c.key).not.toBe(prev.key)
            expect(c.rule.id).not.toBe(prev.rule.id)
            prev = c
        }
    })

    test("the next change is the next Monday 00:00 UTC, the first instant of the next week", () => {
        const sunday = new Date("2026-12-13T23:59:59.999Z")
        const at = nextWeeklyChangeAt(sunday)
        expect(at.toISOString()).toBe("2026-12-14T00:00:00.000Z")
        expect(nextWeeklyChangeAt(new Date("2026-12-07T00:00:00Z")).toISOString()).toBe("2026-12-14T00:00:00.000Z")
        expect(weeklyChallenge(new Date(at.getTime() - 1)).key).toBe("2026-W50")
        expect(weeklyChallenge(at).key).toBe("2026-W51")
        // From a challenge: the Monday after its week, also across the year end (2026-W53).
        expect(nextWeeklyChangeAt(weeklyChallengeForKey("2026-W53")!).toISOString()).toBe("2027-01-04T00:00:00.000Z")
    })
})

describe("a run names the rule it was played under (CODE-04, WEEKLY-09)", () => {
    test("the stored rule, not today's rotation; dates from the key", () => {
        const c = weeklyChallengeForKey("2026-W50")!
        const other = WEEKLY_RULES.find(r => r.id !== c.rule.id)!
        const run = weeklyChallengeOfRun({ key: c.key, rule: other.id }, new Date("2026-12-09T12:00:00Z"))!
        expect(run.rule).toEqual(other)
        expect(run.starts).toBe(c.starts)
        expect(run.current).toBe(true)
        // A rule id this build does not know falls back to the week's rotation.
        expect(weeklyChallengeOfRun({ key: c.key, rule: "gone" })!.rule).toEqual(c.rule)
        expect(weeklyChallengeOfRun({ key: "bad", rule: c.rule.id })).toBeNull()
    })

    test("a run that ends after its week is over is not this week's", () => {
        const run = weeklyChallengeOfRun({ key: "2026-W50", rule: "standard" }, new Date("2026-12-15T09:00:00Z"))!
        expect(run.current).toBe(false)
        expect(weeklyChallengeOfRun({ key: "2026-W50", rule: "standard" }, new Date("2026-12-13T23:00:00Z"))!.current).toBe(true)
    })
})

describe("the deal does not depend on the system language (MATCHENGINE-02)", () => {
    let world: GameSave
    beforeAll(async () => { world = await buildDraftCupWorld(weeklyChallengeForKey("2026-W51")!.worldSeed) })

    test("code-point order, not localeCompare", () => {
        expect(compareIds("B", "a")).toBeLessThan(0) // localeCompare in English says the opposite
        expect(compareIds("team_y", "team_z")).toBeLessThan(0)
        expect(compareIds("x", "x")).toBe(0)
        expect(["b", "_a", "A", "a1", "a"].sort(compareIds)).toEqual(["A", "_a", "a", "a1", "b"])
    })

    test("a locale that sorts differently deals the same field and pool", () => {
        const c = weeklyChallengeForKey("2026-W51")!
        const byId = new Map(world.players.map(p => [p.id, p]))
        const diffs = ["open", "pro", "elite"] as const
        const before = { deal: weeklyDeal(world, c), fields: diffs.map(d => pickCupField(world.teams, byId as never, d, 7)) }
        // A locale's tailoring (Lithuanian "y" = "i", Danish "aa" last) at most reorders
        // localeCompare; reversing it is the strongest such change.
        jest.spyOn(String.prototype, "localeCompare").mockImplementation(function (this: string, other: string) {
            return this < other ? 1 : this > other ? -1 : 0
        })
        try {
            expect(weeklyDeal(world, c)).toEqual(before.deal)
            expect(diffs.map(d => pickCupField(world.teams, byId as never, d, 7))).toEqual(before.fields)
        } finally {
            jest.restoreAllMocks()
        }
    })
})

/** Six weeks in a row (one of each rule), each on its own world. */
const SIX_WEEKS = Array.from({ length: 6 }, (_, i) => weeklyChallenge(new Date(Date.UTC(2026, 11, 7 + i * 7, 12))))

describe("six consecutive weeks: every rule deals a draftable pool, and only the week's deal starts (CODE-01, CODE-09)", () => {
    test("one week of each rule", () => {
        expect(new Set(SIX_WEEKS.map(c => c.rule.id)).size).toBe(WEEKLY_RULES.length)
    })

    test.each(SIX_WEEKS.map(c => [c.key, c] as const))("%s", async (_key, c) => {
        const world = await buildDraftCupWorld(c.worldSeed)
        const byId = new Map(world.players.map(p => [p.id, p]))
        const deal = weeklyDeal(world, c)
        expect(deal.opponentIds).toHaveLength(7)
        for (const role of DRAFT_ROLES) {
            expect(deal.pool[role].length).toBeGreaterThanOrEqual(4)
            for (const o of deal.pool[role]) expect(ruleAllows(c.rule, byId.get(o.playerId)!)).toBe(true)
        }
        const picks = greedyDraft(deal.pool, c.rule.budget)
        expect(draftComplete(picks, c.rule.budget)).toBe(true)
        expect(weeklyDealMatches(world, c, deal)).toBe(true)

        const setup: DraftCupSetup = {
            teamName: "T", shortName: "TT", primaryColor: "#000", secondaryColor: "#fff",
            difficulty: c.rule.difficulty, budget: c.rule.budget, picks, opponentIds: [...deal.opponentIds].reverse(),
            weekly: { key: c.key, rule: c.rule.id },
        }
        expect(checkWeeklySetup(world, setup)).toEqual({ key: c.key, rule: c.rule.id })
        expect(checkWeeklySetup(world, setup, "Snapshot + Community Import")).toEqual({ key: c.key, rule: c.rule.id, modded: true })
        // The client cannot mark or unmark a run itself.
        expect(checkWeeklySetup(world, { ...setup, weekly: { key: c.key, rule: c.rule.id, modded: true } }, "Snapshot")).toEqual({ key: c.key, rule: c.rule.id })

        // Forged in device storage: a cheaper price, another rule, budget or field, a player from outside the pool.
        const cheap = { ...setup, picks: picks.map((p, i) => i === 0 ? { ...p, price: 1 } : p) }
        expect(() => checkWeeklySetup(world, cheap)).toThrow(/Not this week's challenge/)
        const otherRule = WEEKLY_RULES.find(r => r.id !== c.rule.id)!
        expect(() => checkWeeklySetup(world, { ...setup, weekly: { key: c.key, rule: otherRule.id } })).toThrow()
        expect(() => checkWeeklySetup(world, { ...setup, budget: c.rule.budget + 30 })).toThrow()
        expect(() => checkWeeklySetup(world, { ...setup, difficulty: c.rule.difficulty === "open" ? "elite" : "open" })).toThrow()
        const outsider = world.teams.find(t => !deal.opponentIds.includes(t.id))!.id
        expect(() => checkWeeklySetup(world, { ...setup, opponentIds: [...deal.opponentIds.slice(1), outsider] })).toThrow()
        const notInPool = world.players.find(p => p.role === picks[0].role && !deal.pool[picks[0].role].some(o => o.playerId === p.id))!
        expect(() => checkWeeklySetup(world, { ...setup, picks: [{ ...picks[0], playerId: notInPool.id }, ...picks.slice(1)] })).toThrow()
        expect(() => checkWeeklySetup(world, { ...setup, weekly: { key: "2026-W99", rule: c.rule.id } })).toThrow()

        // The restored board's deal: an edited price no longer fits, so the screen deals the week's pool again.
        const ids = new Set(world.players.map(p => p.id)), teams = new Set(world.teams.map(t => t.id))
        const stored = { difficulty: c.rule.difficulty, opponentIds: deal.opponentIds, pool: deal.pool, picks: {} }
        expect(dealFitsWorld(stored, ids, teams, { world, challenge: c })).toBe(true)
        const forged = { ...stored, pool: { ...deal.pool, AWPER: deal.pool.AWPER.map(o => ({ ...o, price: 1 })) } }
        expect(dealFitsWorld(forged, ids, teams)).toBe(true) // ids only: the old check let it through
        expect(dealFitsWorld(forged, ids, teams, { world, challenge: c })).toBe(false)
    })

    test("the store refuses a forged weekly start and keeps no run", async () => {
        const c = SIX_WEEKS[0]
        const world = await buildDraftCupWorld(c.worldSeed)
        const deal = weeklyDeal(world, c)
        const picks = greedyDraft(deal.pool, c.rule.budget).map(p => ({ ...p, price: 1 }))
        useGameStore.setState({ draftCup: null, error: null })
        await useGameStore.getState().initializeNewGame("Forged run", world.playerTeamId, undefined, {
            draftCup: {
                world: structuredClone(world),
                setup: {
                    teamName: "Forged", shortName: "FRG", primaryColor: "#3B82F6", secondaryColor: "#1E40AF",
                    difficulty: c.rule.difficulty, budget: c.rule.budget, picks, opponentIds: deal.opponentIds,
                    weekly: { key: c.key, rule: c.rule.id },
                },
            },
        })
        const s = useGameStore.getState()
        expect(s.error).toMatch(/Not this week's challenge/)
        expect(s.draftCup).toBeNull()
    })
})

describe("device lists and the weekly board (CODE-02, CODE-03, WEEKLY-04, MATCHENGINE-03, WEEKLY-10)", () => {
    const run = (over: Partial<WeeklyRunRecord>): WeeklyRunRecord => ({
        week: "2026-W50", saveId: "s1", teamName: "A", finish: "semi", score: 300, at: "2026-12-08T10:00:00.000Z", ...over,
    })
    beforeEach(() => { deviceShim(); store.clear() })

    test("a damaged record is left out and never crashes the list", () => {
        store.set("esim_weekly_runs_v1", JSON.stringify([
            run({ saveId: "ok", score: 500 }),
            { ...run({ saveId: "no-at", score: 500 }), at: undefined },
            { ...run({ saveId: "no-at-2", score: 500 }), at: undefined },
            run({ saveId: "bad-finish", finish: "xyz" as never }),
            { ...run({}), saveId: 7 },
            run({ saveId: "str-score", score: "900" as never }),
            run({ saveId: "bad-flag", sandbox: "yes" as never }),
            null, 3, "x", [],
        ]))
        expect(loadWeeklyRuns().map(r => r.saveId)).toEqual(["ok"])
        expect(() => weeklyRunsFor("2026-W50")).not.toThrow()
        expect(weeklyBest("2026-W50")?.saveId).toBe("ok")
        // Called with unchecked records (no `at`), the sort still holds.
        expect(() => weeklyRunsFor("2026-W50", [{ ...run({}), at: undefined } as never, { ...run({}), at: undefined } as never])).not.toThrow()

        store.set("esim_draft_cup_runs_v1", JSON.stringify([
            { saveId: "ok", teamName: "A", difficulty: "pro", finish: "final", score: 700, at: "2026-12-01" },
            { saveId: "d", teamName: "A", difficulty: "legend", finish: "final", score: 700, at: "2026-12-01" },
            { saveId: "f", teamName: "A", difficulty: "pro", finish: "won", score: 700, at: "2026-12-01" },
            { saveId: "a", teamName: "A", difficulty: "pro", finish: "final", score: 700 },
        ]))
        expect(loadDraftCupRuns().map(r => r.saveId)).toEqual(["ok"])
    })

    test("sandbox runs and runs on community data do not count as the week's best", () => {
        recordWeeklyRun(run({ saveId: "mod", runId: "c1", score: 2000, modded: true }))
        recordWeeklyRun(run({ saveId: "sb", runId: "c2", score: 1500, sandbox: true }))
        recordWeeklyRun(run({ saveId: "real", runId: "c3", score: 400 }))
        expect(weeklyRunsFor("2026-W50").map(r => r.saveId)).toEqual(["mod", "sb", "real"])
        expect(loadWeeklyRuns().find(r => r.saveId === "mod")?.modded).toBe(true)
        expect(weeklyBest("2026-W50")?.saveId).toBe("real")
    })

    test("a re-imported copy of a run (new saveId, same cup) keeps the first result", () => {
        recordWeeklyRun(run({ saveId: "orig", runId: "draft_cup_save_1", score: 200, finish: "quarter" }))
        recordWeeklyRun(run({ saveId: "imported-copy", runId: "draft_cup_save_1", score: 1800, finish: "champion" }))
        recordWeeklyRun(run({ saveId: "orig", runId: "draft_cup_save_1", score: 900 }))
        expect(loadWeeklyRuns().map(r => [r.saveId, r.score])).toEqual([["orig", 200]])
        // An older record without a run id is still matched by its save.
        store.set("esim_weekly_runs_v1", JSON.stringify([run({ saveId: "old", score: 100 })]))
        recordWeeklyRun(run({ saveId: "old", runId: "draft_cup_old", score: 999 }))
        recordWeeklyRun(run({ saveId: "new", runId: "draft_cup_new", score: 50 }))
        expect(loadWeeklyRuns().map(r => [r.saveId, r.score])).toEqual([["old", 100], ["new", 50]])

        // Two runs without a save id ("" in the slice) but with their own cups are two runs.
        recordWeeklyRun(run({ saveId: "", runId: "draft_cup_x", score: 10 }))
        recordWeeklyRun(run({ saveId: "", runId: "draft_cup_y", score: 20 }))
        expect(loadWeeklyRuns().filter(r => r.saveId === "").map(r => r.runId)).toEqual(["draft_cup_y", "draft_cup_x"])

        recordDraftCupRun({ saveId: "a", runId: "draft_cup_a", teamName: "A", difficulty: "pro", finish: "semi", score: 300, at: "2026-12-01" })
        recordDraftCupRun({ saveId: "a-copy", runId: "draft_cup_a", teamName: "A", difficulty: "pro", finish: "champion", score: 1500, at: "2026-12-02" })
        expect(loadDraftCupRuns().map(r => [r.saveId, r.score])).toEqual([["a", 300]])
    })

    test("a half-done board from an earlier week loses its deal once; this week's board is kept", () => {
        const now = weeklyChallenge()
        const last = weeklyChallenge(new Date(Date.now() - 7 * 86_400_000))
        const pool = Object.fromEntries(DRAFT_ROLES.map(r => [r, []])) as unknown as DraftPool
        const board = (worldSeed: number) => ({
            version: 1 as const, step: "draft" as const, worldSeed, managerName: "M", teamName: "Night Owls", shortName: "NO", swatch: 2,
            difficulty: "pro" as const, rerolls: 0, deal: { difficulty: "pro" as const, opponentIds: ["t1"], pool, picks: {} },
        })
        saveDraftCupBoard(board(last.worldSeed), true)
        const loaded = loadDraftCupBoard(true)!
        expect(loaded.deal).toBeDefined() // the screen still sees it was a board of another week
        const kept = JSON.parse(store.get("esim_weekly_board_v1")!)
        expect(kept.deal).toBeUndefined()
        expect(kept.step).toBe("setup")
        expect(kept.teamName).toBe("Night Owls")
        expect(loadDraftCupBoard(true)!.deal).toBeUndefined()

        saveDraftCupBoard(board(now.worldSeed), true)
        expect(loadDraftCupBoard(true)!.deal).toBeDefined()
        expect(JSON.parse(store.get("esim_weekly_board_v1")!).deal).toBeDefined()
    })
})

