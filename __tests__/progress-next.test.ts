/**
 * Progression B1: the Home "Up next" strip. Every branch of each cell's
 * priority rule, the modes, the guide, stability and the words.
 */
import { createLaunchFixture } from "@/scripts/launch/fixtures"
import type { BoardObjective, GameEventSaveData, GameSave, LeagueDivision, LeagueFixture, LeagueState } from "@/engine/save-types"
import { careerCell, guideStep, LEGACY_CLOSE, splitCell, upNext, upNextApplies, weekCell, type UpNextSource } from "@/lib/progress-next"
import { managerTotalXp, MANAGER_LEVEL_CAP } from "@/engine/manager-progression"
import { levelUnlocks, nextUnlockStep } from "@/engine/manager-unlocks"
import * as legacy from "@/engine/legacy-goals"
import { newFirstSession, reviewFirstSession } from "@/lib/first-session"
import { careerLine, splitLine, weekLine } from "@/components/dashboard/up-next-text"
import { unlockLabel } from "@/lib/level-unlock-text"
import { tableSituation } from "@/components/league/league-view"
import { registerLocale, setLocale } from "@/lib/i18n"
import { readFileSync } from "node:fs"
import { join } from "node:path"

function save(): GameSave {
    const s = createLaunchFixture("first-week", 7101)
    s.gameStartDate = "2025-01-06T00:00:00.000Z" // a Monday: day 0 is Mon
    return s
}
const src = (s: GameSave) => s as unknown as UpNextSource
const mine = (s: GameSave) => s.teams.find(t => t.id === s.playerTeamId)!

function jobOffer(id: string, week: number): GameEventSaveData {
    return { id, type: "JOB_OFFER", week, data: { title: "Offer", description: "x", offeringTeamName: "Big Club" }, acknowledged: false } as unknown as GameEventSaveData
}

/** A running division with the club and three others; `played` rounds have results (the club wins every one). */
function league(s: GameSave, played: number, rounds = 6, level = 8): LeagueState {
    const ids = [s.playerTeamId!, s.teams[1].id, s.teams[2].id, "x4"]
    const fixtures: LeagueFixture[] = []
    for (let r = 1; r <= rounds; r++) {
        const [a, b] = r % 2 ? [ids[0], ids[1]] : [ids[0], ids[2]]
        fixtures.push({ id: `f${r}a`, home: a, away: b, round: r, week: r + 1, ...(r <= played ? { result: { winnerId: a, homeMaps: 1, awayMaps: 0, homeRounds: 13, awayRounds: 5 } } : {}) })
        fixtures.push({ id: `f${r}b`, home: ids[3], away: r % 2 ? ids[2] : ids[1], round: r, week: r + 1, ...(r <= played ? { result: { winnerId: ids[3], homeMaps: 1, awayMaps: 0, homeRounds: 13, awayRounds: 7 } } : {}) })
    }
    const pts = (id: string) => (id === ids[0] || id === ids[3] ? played * 3 : 0)
    const division: LeagueDivision = {
        id: "league_s1_europe_d8", region: "EUROPE", level, name: `Europe Division ${level}`, format: "SINGLE", teamIds: ids, fixtures,
        standings: [ids[3], ids[0], ids[1], ids[2]].map(teamId => ({ teamId, played, wins: pts(teamId) / 3, losses: played - pts(teamId) / 3, points: pts(teamId), mapDiff: 0, roundDiff: 0 })),
    }
    return { version: 1, current: { id: "s1_1", season: 1, split: 1, firstWeek: 2, lastWeek: 24, divisions: [division] }, history: [] }
}

function board(s: GameSave, objectives: BoardObjective[]) {
    s.boardState = { teamId: s.playerTeamId, confidence: 60, seasonExpectation: "COMPETE", expectationSetSeason: 1, lastReviewedSeason: 0, onNotice: false, rankTarget: 100, warnings: 0, history: [], objectives, objectivesSeason: 1 } as unknown as GameSave["boardState"]
}

describe("where the strip shows", () => {
    test("a normal career and a sandbox save show it", () => {
        const s = save()
        expect(upNext(src(s))).not.toBeNull()
        s.sandbox = { enabledWeek: 1, edits: [] } as unknown as GameSave["sandbox"]
        expect(upNext(src(s))).not.toBeNull()
    })
    test("hidden in a Draft Cup or Weekly Challenge run", () => {
        const s = save()
        s.draftCup = { teamId: s.playerTeamId, tournamentId: "dc" } as unknown as GameSave["draftCup"]
        expect(upNextApplies(src(s))).toBe(false)
        expect(upNext(src(s))).toBeNull()
    })
    test("hidden in an active pro career, shown again after he retires", () => {
        const s = save()
        s.proCareer = { playerId: s.players[0].id, startWeek: 1, clubs: [] }
        expect(upNext(src(s))).toBeNull()
        s.proCareer.retiredWeek = 30
        expect(upNext(src(s))).not.toBeNull()
    })
    test("hidden between clubs", () => {
        const s = save()
        s.gameOverReason = "SACKED"
        expect(upNext(src(s))).toBeNull()
        const t = save()
        t.playerTeamId = "gone"
        expect(upNext(src(t))).toBeNull()
    })
    test("pure: reading it changes nothing", () => {
        const s = save()
        s.league = league(s, 2)
        const before = JSON.stringify(s)
        upNext(src(s))
        expect(JSON.stringify(s)).toBe(before)
    })
})

describe("this week", () => {
    test("1. decisions waiting come first, counted like the Decisions panel", () => {
        const s = save()
        s.eventsLog = [jobOffer("o1", 1), jobOffer("o2", 1)]
        expect(weekCell(src(s))).toEqual({ kind: "decisions", count: 2, href: "?inbox=decisions" })
        expect(weekLine(weekCell(src(s)), s.teams).text).toBe("2 decisions waiting")
        // An answered one no longer counts.
        s.eventsLog[1].selectedChoiceId = "accept"
        expect(weekLine(weekCell(src(s)), s.teams).text).toBe("1 decision waiting")
    })
    test("2. the next match: playable now in the weekly calendar", () => {
        const s = save()
        const cell = weekCell(src(s))
        expect(cell).toMatchObject({ kind: "match", when: "now", weeksAway: 0, href: `/match/${s.scheduledMatches[0].id}/tactics` })
        expect(weekLine(cell, s.teams).text).toBe(`Match vs ${s.teams[1].name} · ready to play`)
    })
    test("2. later this week in the daily calendar, named by its weekday", () => {
        const s = save()
        s.timeMode = "HYBRID_DAILY"
        s.currentDay = 0
        s.scheduledMatches[0].day = 2
        const cell = weekCell(src(s))
        expect(cell).toMatchObject({ kind: "match", when: "week", href: "/schedule" })
        expect(weekLine(cell, s.teams, s.gameStartDate).text).toBe(`Match vs ${s.teams[1].name} on Wed`)
        s.currentDay = 2
        expect(weekCell(src(s))).toMatchObject({ when: "now" })
    })
    test("2. a later week; a scrim says so", () => {
        const s = save()
        s.scheduledMatches[0].week = 3
        s.scheduledMatches[0].isScrim = true
        const cell = weekCell(src(s))
        expect(cell).toMatchObject({ kind: "match", when: "later", weeksAway: 2, isScrim: true })
        expect(weekLine(cell, s.teams).text).toBe(`Scrim vs ${s.teams[1].name} in 2 weeks`)
    })
    test("2. a due match the club cannot field links to Transfers", () => {
        const s = save()
        mine(s).rosterIds = mine(s).rosterIds.slice(0, 4)
        expect(weekCell(src(s))).toMatchObject({ kind: "match", when: "now", href: "/transfers" })
    })
    test("3. no match: unused training sessions", () => {
        const s = save()
        s.scheduledMatches = []
        mine(s).trainingSlotsUsed = 7
        expect(weekCell(src(s))).toEqual({ kind: "training", free: 3, href: "/training" })
        expect(weekLine(weekCell(src(s)), s.teams).text).toBe("3 training sessions unused")
    })
    test("4. nothing left: advance the week", () => {
        const s = save()
        s.scheduledMatches = []
        mine(s).trainingSlotsUsed = 10
        expect(weekCell(src(s))).toEqual({ kind: "advance", href: "/week" })
        expect(weekLine(weekCell(src(s)), s.teams).text).toBe("Advance the week")
    })
    test("the guide: never 'Advance the week' while the guide asks for an earlier step", () => {
        const s = save()
        s.scheduledMatches = []
        mine(s).trainingSlotsUsed = 10
        s.firstSession = newFirstSession()
        expect(guideStep(src(s))).toBe("squad")
        expect(weekCell(src(s))).toEqual({ kind: "noMatch", href: "/schedule" })
        let g = s.firstSession
        for (const step of ["squad", "budget", "decision", "match"] as const) g = reviewFirstSession(g, step)
        s.firstSession = g
        expect(guideStep(src(s))).toBe("week")
        expect(weekCell(src(s))).toMatchObject({ kind: "advance" })
        // A finished or skipped guide is not running.
        s.firstSession = reviewFirstSession(g, "week")
        expect(guideStep(src(s))).toBeNull()
    })
    test("the guide on its match step: the strip names the same match", () => {
        const s = save()
        let g = newFirstSession()
        for (const step of ["squad", "budget", "decision"] as const) g = reviewFirstSession(g, step)
        s.firstSession = g
        expect(guideStep(src(s))).toBe("match")
        expect(weekCell(src(s))).toMatchObject({ kind: "match", matchId: s.scheduledMatches[0].id })
    })
})

describe("this split", () => {
    test("1. the race while the split runs: the league card's situation and rounds left", () => {
        const s = save()
        s.league = league(s, 2)
        const cell = splitCell(src(s))!
        expect(cell).toMatchObject({ kind: "race", level: 8, played: 2, total: 6, roundsLeft: 4, pct: 33, href: "/league" })
        if (cell.kind !== "race") throw new Error("race")
        expect(tableSituation(cell.rows, cell.teamId, cell.level)?.text).toBe("In the promotion places")
        expect(splitLine(cell).text).toBe("In the promotion places")
        expect(splitLine(cell).title).toBe("Europe Division 8 · In the promotion places · 4 rounds left")
    })
    test("1. before the first round, and the last round", () => {
        const s = save()
        s.league = league(s, 0)
        expect(splitLine(splitCell(src(s))!)).toMatchObject({ text: "6 rounds to play", title: "Europe Division 8 · 6 rounds left" })
        s.league = league(s, 5)
        expect(splitLine(splitCell(src(s))!).title).toBe("Europe Division 8 · In the promotion places · 1 round left")
    })
    test("1. this week's played league match counts before the tick reads it", () => {
        const s = save()
        s.league = league(s, 2)
        s.completedMatches = [{ id: "f3a", homeTeamId: s.playerTeamId!, awayTeamId: s.teams[1].id, tournamentId: "league_s1_europe_d8", stage: "R", week: 4, format: "BO1", seed: 1, result: { winnerId: s.playerTeamId!, homeScore: 1, awayScore: 0, maps: [{ homeScore: 13, awayScore: 3 }] } } as never]
        expect(splitCell(src(s))).toMatchObject({ kind: "race", roundsLeft: 4 })
    })
    test("2. no running split: the first board objective at risk, in board order", () => {
        const s = save()
        mine(s).worldRanking = 150
        mine(s).budget = 10_000
        board(s, [
            { id: "finance", label: "Keep $50,000", target: 50_000 },
            { id: "ranking", label: "Reach the world top 100", target: 100 },
        ])
        const cell = splitCell(src(s))!
        expect(cell).toMatchObject({ kind: "board", href: "/career/board" })
        if (cell.kind !== "board") throw new Error("board")
        expect(cell.objective.id).toBe("ranking")
        expect(splitLine(cell).text).toMatch(/^Board: .+ · now #150$/)
        // Both met: nothing slips, the board says nothing.
        mine(s).worldRanking = 50
        mine(s).budget = 90_000
        expect(splitCell(src(s))).toBeNull()
    })
    test("2. a running split wins over a slipping objective", () => {
        const s = save()
        s.league = league(s, 2)
        mine(s).worldRanking = 150
        board(s, [{ id: "ranking", label: "x", target: 100 }])
        expect(splitCell(src(s))).toMatchObject({ kind: "race" })
    })
    test("3. outside a split: when the next one is drawn", () => {
        const s = save()
        s.league = league(s, 6)
        s.league.current!.completed = true
        const cell = splitCell(src(s))!
        expect(cell).toEqual({ kind: "between", split: { split: 1, season: 1 }, href: "/league" })
        expect(splitLine(cell)).toMatchObject({ label: "Next split", text: "Split 2 is drawn in week 26" })
        s.league.current!.split = 2
        expect(splitLine(splitCell(src(s))!).text).toBe("Season 2 split 1 is drawn in week 1")
    })
    test("4. no league and no board: the cell is left out", () => {
        expect(splitCell(src(save()))).toBeNull()
    })
})

describe("career", () => {
    const xpTo = (level: number) => managerTotalXp({ level, xp: 0 })

    test("2. the level target: XP to the next level that opens something", () => {
        const s = save()
        s.managerDetails.level = 1
        s.managerDetails.xp = 0
        const step = nextUnlockStep(1)!
        const cell = careerCell(src(s))!
        expect(cell).toMatchObject({ kind: "level", level: 1, targetLevel: step.level, unlocks: step.unlocks, xpToTarget: xpTo(step.level), pct: 0, href: "/career" })
        // SMOKEC-05: training slots take the short line; the tooltip keeps the full sentence.
        expect(step.unlocks[0]).toEqual({ kind: "trainingSlots", slots: 11 })
        expect(careerLine(cell).text).toBe(`Level ${step.level} opens 11 slots a week`)
        expect(careerLine(cell).title).toBe(`Level 1 now · level ${step.level} opens ${step.unlocks.map(u => unlockLabel(u)).join(" · ")} · ${xpTo(step.level).toLocaleString("en")} XP to go`)
    })
    test("SMOKEC-05: an unlock other than training slots keeps its name; the short slots line in every language", () => {
        const scouting = { kind: "level" as const, level: 4, targetLevel: 5, unlocks: [{ kind: "scouting" as const, tier: "REGIONAL" as const }], xpToTarget: 900, pct: 10, href: "/career" }
        expect(careerLine(scouting as never).text).toBe(`${unlockLabel(scouting.unlocks[0] as never)} at level 5`)
        const slots = { kind: "level" as const, level: 1, targetLevel: 3, unlocks: [{ kind: "trainingSlots" as const, slots: 11 }], xpToTarget: 500, pct: 0, href: "/career" }
        const want: Record<string, string> = {
            // PLAY-01 (smoke 2026-11-30): the line says the level opens them (it read like the current level).
            de: "Stufe 3 öffnet 11 Slots/Woche", es: "El nivel 3 abre 11 sesiones/semana", fr: "Le niveau 3 ouvre 11 créneaux/sem.",
            pl: "Poziom 3 odblokowuje 11 slotów/tydz.", "pt-BR": "O nível 3 libera 11 horários/sem.", ru: "Уровень 3 откроет 11 слотов/нед.",
        }
        try {
            for (const [lang, text] of Object.entries(want)) {
                registerLocale(lang, JSON.parse(readFileSync(join(process.cwd(), "public", "locales", `${lang}.json`), "utf8")))
                setLocale(lang)
                const line = careerLine(slots as never)
                expect(line.text).toBe(text)
                // The full sentence (every unlock, XP to go) stays in the tooltip.
                expect(line.title.length).toBeGreaterThan(line.text.length)
                expect(line.title).toContain("500")
            }
        } finally { setLocale("en") }
    })
    test("2. the meter runs from the last level that opened something to the target", () => {
        const s = save()
        const first = nextUnlockStep(1)!.level
        const second = nextUnlockStep(first)!.level
        s.managerDetails.level = first
        s.managerDetails.xp = 0
        const cell = careerCell(src(s))!
        expect(cell).toMatchObject({ kind: "level", targetLevel: second, pct: 0, xpToTarget: xpTo(second) - xpTo(first) })
        if (second - first > 1) {
            s.managerDetails.level = first + 1
            const mid = careerCell(src(s))
            expect(mid).toMatchObject({ kind: "level", targetLevel: second })
            expect((mid as { pct: number }).pct).toBe(Math.round(((xpTo(first + 1) - xpTo(first)) / (xpTo(second) - xpTo(first))) * 100))
        }
    })
    test("2. nothing left to open: XP to the next level", () => {
        const s = save()
        let level = MANAGER_LEVEL_CAP - 1
        while (level > 1 && nextUnlockStep(level)) level++
        if (level >= MANAGER_LEVEL_CAP) return // every level up to the cap opens something: no such case with this table
        s.managerDetails.level = level
        s.managerDetails.xp = 0
        const cell = careerCell(src(s))!
        expect(cell).toMatchObject({ kind: "level", targetLevel: level + 1, unlocks: [] })
        expect(careerLine(cell).text).toMatch(new RegExp(`^[\\d,]+ XP to level ${level + 1}$`))
    })
    test("1. a growing legacy goal nearly reached takes the cell; the level wins back once it is further along", () => {
        const s = save()
        s.managerDetails.level = 1
        s.managerDetails.xp = 0
        s.managerDetails.tenureStartWeek = 1
        // Silverware: bronze (1) held, silver needs 10; 8 of 10 is past LEGACY_CLOSE.
        mine(s).trophies = Array.from({ length: 8 }, (_, i) => ({ tournamentId: `t${i}`, tournamentName: `Cup ${i}`, tier: "C_TIER", week: 1 + i, season: 1 })) as never
        expect(0.8).toBeGreaterThanOrEqual(LEGACY_CLOSE)
        const cell = careerCell(src(s))!
        expect(cell).toMatchObject({ kind: "legacy", goalId: "silverware", target: 10, value: 8, pct: 80 })
        expect(careerLine(cell).text).toBe("Legacy: Win 10 trophies as a manager · 8 of 10")
        // XP past 80 % of the way to the unlock: the level target is the nearer one again.
        const target = nextUnlockStep(1)!.level
        s.managerDetails.level = target - 1
        s.managerDetails.xp = Math.ceil((xpTo(target) - xpTo(target - 1)) * 0.95)
        expect(careerCell(src(s))).toMatchObject({ kind: "level", targetLevel: target })
    })
    test("1. below LEGACY_CLOSE the level target stays", () => {
        const s = save()
        mine(s).trophies = Array.from({ length: 6 }, (_, i) => ({ tournamentId: `t${i}`, tournamentName: `Cup ${i}`, tier: "C_TIER", week: 1 + i, season: 1 })) as never
        expect(careerCell(src(s))).toMatchObject({ kind: "level" })
    })
    test("1. a goal whose value can fall (world rank) never takes the cell from the level", () => {
        const s = save()
        mine(s).worldRanking = 11 // summit: (30 - 11) / 20 = 95 % to the top 10
        s.managerDetails.stints = [{ teamId: s.playerTeamId!, teamName: "x", fromWeek: 1, matches: 3 }] as never
        expect(careerCell(src(s))).toMatchObject({ kind: "level" })
    })
    test("stable: over a run of XP gains the cell switches only where one measure passes the other", () => {
        const s = save()
        s.managerDetails.level = 1
        s.managerDetails.xp = 0
        mine(s).trophies = Array.from({ length: 8 }, (_, i) => ({ tournamentId: `t${i}`, tournamentName: `Cup ${i}`, tier: "C_TIER", week: 1 + i, season: 1 })) as never
        const kinds: string[] = []
        for (let i = 0; i < 60; i++) {
            const md = s.managerDetails
            md.xp += 25
            while (md.level < MANAGER_LEVEL_CAP && md.xp >= xpTo(md.level + 1) - xpTo(md.level)) { md.xp -= xpTo(md.level + 1) - xpTo(md.level); md.level++ }
            kinds.push(careerCell(src(s))!.kind)
        }
        // legacy → level when XP passes 80 % of the way, back to legacy once that unlock is reached
        // (the meter restarts). Never back and forth from one week to the next.
        expect(kinds).toContain("legacy")
        expect(kinds).toContain("level")
        for (let i = 2; i < kinds.length; i++) expect(kinds[i] === kinds[i - 1] || kinds[i - 1] === kinds[i - 2]).toBe(true)
    })
    test("3. at the level cap: the club goal when its card is not on screen", () => {
        const s = save()
        s.managerDetails.level = MANAGER_LEVEL_CAP
        const cell = careerCell(src(s))!
        expect(cell).toMatchObject({ kind: "clubGoal" })
        expect(careerLine(cell).text).toMatch(/^Club goal: /)
    })
    test("3. at the level cap with the Club goals card beside it: the nearest legacy goal, never the same goal twice", () => {
        const s = save()
        s.managerDetails.level = MANAGER_LEVEL_CAP
        expect(careerCell(src(s), { clubGoalsShown: true })).toMatchObject({ kind: "legacy" })
        expect(upNext(src(s), { clubGoalsShown: true })!.career!.kind).not.toBe("clubGoal")
    })
    test("3. everything done at the cap: the top level, the one reached (gold) state", () => {
        const s = save()
        s.managerDetails.level = MANAGER_LEVEL_CAP
        const spy = jest.spyOn(legacy, "legacyProgress").mockReturnValue([])
        try {
            const cell = careerCell(src(s), { clubGoalsShown: true })!
            expect(cell).toEqual({ kind: "top", level: MANAGER_LEVEL_CAP, href: "/career" })
            expect(careerLine(cell)).toMatchObject({ text: `Level ${MANAGER_LEVEL_CAP} · top level reached`, reached: true })
        } finally { spy.mockRestore() }
    })
    test("only the top level is a reached (gold) line", () => {
        const s = save()
        s.league = league(s, 2)
        const view = upNext(src(s))!
        expect(weekLine(view.week, s.teams).reached).toBeFalsy()
        expect(splitLine(view.split!).reached).toBeFalsy()
        expect(careerLine(view.career!).reached).toBeFalsy()
    })
    test("SMOKED-03: a sandbox career earns no manager XP: no level target, the club goal or a legacy goal instead", () => {
        const s = save()
        s.sandbox = { enabledWeek: 1, edits: [] } as unknown as GameSave["sandbox"]
        s.managerDetails.level = 1
        s.managerDetails.xp = 0
        expect(careerCell(src(s))).toMatchObject({ kind: "clubGoal" })
        expect(careerCell(src(s), { clubGoalsShown: true })).toMatchObject({ kind: "legacy" })
        // Nothing open below the cap: the cell is left out, never "top level reached".
        const spy = jest.spyOn(legacy, "legacyProgress").mockReturnValue([])
        try {
            expect(careerCell(src(s), { clubGoalsShown: true })).toBeNull()
            expect(upNext(src(s), { clubGoalsShown: true })!.career).toBeNull()
            s.managerDetails.level = MANAGER_LEVEL_CAP
            expect(careerCell(src(s), { clubGoalsShown: true })).toEqual({ kind: "top", level: MANAGER_LEVEL_CAP, href: "/career" })
        } finally { spy.mockRestore() }
    })
    test("unlock names come from the one unlock list", () => {
        for (let l = 2; l <= MANAGER_LEVEL_CAP; l++) for (const u of levelUnlocks(l)) expect(unlockLabel(u)).not.toMatch(/^lvu\./)
    })
})
