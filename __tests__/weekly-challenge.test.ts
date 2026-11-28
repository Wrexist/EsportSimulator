/**
 * Weekly Challenge: the week's challenge is the same for everyone (ISO week,
 * seeds, rule), every rule deals a pool a full draft fits in, and a run
 * through the store keeps its week and lands on the week's list.
 */
import { useGameStore } from "@/store/game-store"
import { buildDraftPool, draftComplete, draftCupOutcome, pickCupField, DRAFT_ROLES, type DraftPick, type DraftPool } from "@/engine/draft-cup"
import { isoWeek, ruleAllows, weeklyChallenge, weeklyChallengeForKey, WEEKLY_RULES } from "@/engine/weekly-challenge"
import { buildDraftCupWorld } from "@/lib/draft-cup-world"
import { weeklyBest, weeklyRunsFor } from "@/lib/weekly-runs"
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
    expect(weeklyBest(c.key)?.teamName).toBe("Week Five")
    // Not on the normal Draft Cup list.
    expect(JSON.parse(store.get("esim_draft_cup_runs_v1") ?? "[]")).toEqual([])
})
