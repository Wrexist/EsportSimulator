/**
 * Smoke test fixes, 2026-11-28 (SMOKEB-01/02/03/05, SMOKEC-03/04/05/09).
 */
import { readFileSync } from "fs"
import path from "path"
import { registerLocale, setLocale, tRef } from "@/lib/i18n"
import { cupRunRef, newsText } from "@/lib/news-ref"
import { cupDisplayName } from "@/lib/weekly-text"
import { storedText } from "@/lib/stored-text"
import { competitionLabel } from "@/engine/ranking-report"
import { weekHeadline, type WeekReport } from "@/lib/week-report"
import type { ChangeEntry } from "@/lib/week-changes"
import { DECLINED_INVITE, entryPathText } from "@/engine/tournament/qualification-path"
import { getTournamentById, type TournamentDefinition } from "@/data/tournament-calendar"
import { paidPlacements, updateStandings } from "@/engine/processors/standings-processor"
import { talkOutcome } from "@/engine/player-talks"
import { instanceName } from "@/lib/tournament-instances"
import type { GameSave, PlayerSaveData, TournamentSaveData } from "@/engine/save-types"

jest.mock("@/engine/worker/week-processor-bridge", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { WeekProcessorBridge } = require("@/engine/worker/week-processor-client")
    return { weekProcessorBridge: new WeekProcessorBridge(() => { throw new Error("No browser worker in Node fixture") }) }
})

const load = (l: string) => registerLocale(l, JSON.parse(readFileSync(path.join(__dirname, "..", "public", "locales", `${l}.json`), "utf8")))

afterEach(() => setLocale("en"))

describe("SMOKEB-02: the store's start date before a career loads does not follow the clock", () => {
    test("two clocks give the same default date and the same event names", () => {
        const defaults: string[] = []
        for (const now of ["2026-11-21T12:00:00Z", "2026-12-10T12:00:00Z"]) {
            jest.useFakeTimers({ now: new Date(now) })
            jest.isolateModules(() => {
                // eslint-disable-next-line @typescript-eslint/no-require-imports
                const { useGameStore, DEFAULT_GAME_START_DATE } = require("@/store/game-store") as typeof import("@/store/game-store")
                expect(useGameStore.getState().gameStartDate).toBe(DEFAULT_GAME_START_DATE)
                defaults.push(useGameStore.getState().gameStartDate)
            })
            jest.useRealTimers()
        }
        expect(defaults[0]).toBe(defaults[1])
        const def = { name: "Fall Showdown 2025", startWeek: 40, duration: 2 }
        expect(instanceName(def, 1, defaults[0])).toBe(instanceName(def, 1, defaults[1]))
    })
})

describe("SMOKEB-01: a weekly run's cup is the Weekly Challenge on every screen", () => {
    test("the saved name reads in the reader's language; other events keep theirs", () => {
        expect(cupDisplayName("draft_cup_abc", "Weekly Challenge")).toBe("Weekly Challenge")
        expect(cupDisplayName("draft_cup_abc", "Draft Cup")).toBe("Draft Cup")
        expect(cupDisplayName("iem_katowice_s1", "Weekly Challenge")).toBe("Weekly Challenge")
        load("de"); setLocale("de")
        expect(cupDisplayName("draft_cup_abc", "Weekly Challenge")).toBe("Wochen-Challenge")
        expect(cupDisplayName(null, "Weekly Challenge")).toBe("Wochen-Challenge")
        expect(cupDisplayName("iem_katowice_s1", "Winter Open Katova 2027")).toBe("Winter Open Katova 2027")
        expect(cupDisplayName(null, "Europe Division 3")).toBe("Europe Division 3")
    })

    test("news and inbox lines name the cup by key, so they read in the reader's language", () => {
        expect(cupRunRef({ id: "iem_katowice_s1", name: "Winter Open Katova 2027" })).toBeUndefined()
        expect(cupRunRef(undefined)).toBeUndefined()
        const weekly = cupRunRef({ id: "draft_cup_x", name: "Weekly Challenge" })!
        const names = { winner: "Night Owls", loser: "NRGX", score: "2–0" }
        const news = newsText({ key: "nw.match.t", params: names }, { key: "nw.match.cIn", params: { ...names, event: weekly } })
        expect(news.content).toContain("Weekly Challenge")
        expect(tRef(cupRunRef({ id: "draft_cup_x", name: "Draft Cup" })!)).toBe("Draft Cup")
        load("de"); setLocale("de")
        expect(tRef(news.contentRef)).toContain("Wochen-Challenge")
        expect(tRef(news.contentRef)).not.toContain("Weekly Challenge")
    })

    test("the week report's cause names the mode and is translated", () => {
        const save = { tournaments: [{ id: "draft_cup_x", seriesId: "draft_cup", name: "Weekly Challenge", tier: "C_TIER" }] } as unknown as GameSave
        const where = competitionLabel(save, { tournamentId: "draft_cup_x", stage: "Quarter-final 4" })
        expect(where).toBe(" · Weekly Challenge")
        load("de"); setLocale("de")
        expect(storedText(`Beat NRGX 2–0${where}`)).toContain("Wochen-Challenge")
    })
})

describe("SMOKEC-03: \"nothing changed\" only when nothing did", () => {
    const report = (over: Partial<WeekReport> = {}): WeekReport => ({
        v: 1, week: 1, teamId: "t", headline: "", names: {}, matches: [], warnings: [], changes: [],
        kpis: { budget: [110_000, 110_000], rank: [10, 10], elo: [0, 0], board: [50, 50], chemistry: [0, 0], morale: [50, 50], reputation: [0, 0] },
        ...over,
    } as WeekReport)
    const settle = { kind: "money", subjectId: "t", label: "Weekly settlement", delta: -114, cause: { type: "finance", label: "Weekly settlement" } } as ChangeEntry
    const scrim = { id: "s", opponentId: "o", opponentName: "Opp", won: true, score: "13–9", competition: "Scrim" }
    test("money moved or a scrim was played: a training week", () => {
        expect(weekHeadline(report())).toBe("A quiet week: nothing on your club changed.")
        expect(weekHeadline(report({ changes: [settle] }))).toBe("Training week")
        expect(weekHeadline(report({ matches: [scrim] }))).toBe("Training week")
    })
})

const def = (id: string) => getTournamentById(id) as TournamentDefinition
function world(myRank: number, rows: GameSave["tournamentQualifications"] = []): GameSave {
    const teams = Array.from({ length: 40 }, (_, i) => ({ id: `c${String(i + 1).padStart(2, "0")}`, name: `Club ${i + 1}`, region: "EU", worldRanking: i + 1, rosterIds: [], elo: 1500 }))
    teams[myRank - 1] = { ...teams[myRank - 1], id: "me", name: "Mine" }
    return { currentWeek: 1, teams, tournaments: [], tournamentQualifications: rows } as unknown as GameSave
}

describe("SMOKEC-04 / SMOKEC-09: entry path text", () => {
    test("an invite the club turned down says so", () => {
        const declined = [{ teamId: "me", tournamentId: "blast_spring_showdown_s1", instanceId: "blast_spring_showdown_s1", status: "ELIMINATED", qualifiedVia: DECLINED_INVITE }] as unknown as GameSave["tournamentQualifications"]
        const s = world(7, declined)
        expect(entryPathText(s, s.teams[6], def("blast_spring_showdown"), 1, 2, d => d.name)).toEqual({ key: "tm.block.declined", params: { event: def("blast_spring_showdown").name } })
    })
    test("an invite that is already due arrives with the next week, never 'this week'", () => {
        const s = world(5)
        for (const week of [1, 2]) {
            const path = entryPathText(s, s.teams[4], def("blast_spring_showdown"), 1, week, d => d.name)
            expect(path?.key).toBe("tm.path.invite")
            expect(path?.params.week).toBe(week + 1)
        }
    })
})

describe("SMOKEC-05: an older event's prizes are each club's own ledger amount", () => {
    const TID = "cup16_s1"
    const TEAMS = Array.from({ length: 16 }, (_, i) => `t${String(i + 1).padStart(2, "0")}`)
    const bm = (id: string, stage: string, home: string, away: string) =>
        ({ id: `${TID}_${id}`, tournamentId: TID, stage, homeTeamId: home, awayTeamId: away, isCompleted: true, winnerId: home, loserId: away, week: 5, sourceMatchIds: [] })
    function sixteen(): GameSave {
        const bracket = [
            ...Array.from({ length: 8 }, (_, i) => bm(`r16_${i + 1}`, `Round of 16 Match ${i + 1}`, TEAMS[i], TEAMS[15 - i])),
            ...Array.from({ length: 4 }, (_, i) => bm(`qf_${i + 1}`, `Quarter-final ${i + 1}`, TEAMS[i], TEAMS[7 - i])),
            bm("sf_1", "Semi-final 1", TEAMS[0], TEAMS[3]), bm("sf_2", "Semi-final 2", TEAMS[1], TEAMS[2]),
            bm("grand_final", "Grand Final", TEAMS[0], TEAMS[1]),
        ]
        const completed = bracket.map(b => ({ id: b.id, homeTeamId: b.homeTeamId, awayTeamId: b.awayTeamId, tournamentId: TID, stage: b.stage, week: 5, day: 5,
            result: { homeScore: 2, awayScore: 0, winnerId: b.homeTeamId, maps: [] } }))
        return {
            currentWeek: 6, gameStartDate: "2026-11-02T00:00:00.000Z", playerTeamId: "t16", lastRngSeed: 1,
            teams: TEAMS.map((id, i) => ({ id, name: id, rosterIds: [], reputation: 50, trophies: [], followers: 0, budget: 0, elo: 1600 - i * 10 })),
            players: [], contracts: [], staff: [], scheduledMatches: [], completedMatches: completed, financeLedger: [], eventsLog: [],
            tournamentQualifications: [], circuitPoints: [],
            tournaments: [{ id: TID, name: "Cup 2027", shortName: "Cup", tier: "B_TIER", region: "EU", teamIds: TEAMS, format: "bracket", currentStage: "Grand Final",
                standings: [], prizePool: 250_000, startWeek: 5, duration: 1, endWeek: 6, playoffBracket: bracket }],
        } as unknown as GameSave
    }

    test("after the Elo order flips, every club still shows what it was paid", () => {
        const s = sixteen()
        updateStandings(s)
        const cup = { ...s.tournaments[0], finalPlacements: undefined } as TournamentSaveData
        const paidTo = (teamId: string) => s.financeLedger.filter(e => e.teamId === teamId && e.category === "PRIZE").reduce((n, e) => n + e.amount, 0)
        for (const team of s.teams) team.elo = 1000 + Number(team.id.slice(1)) * 10
        for (const p of paidPlacements(s, cup)) expect([p.teamId, p.prize]).toEqual([p.teamId, paidTo(p.teamId)])
        // Without the ledger rows the recount (today's Elo order) is all there is, and it differs.
        expect(paidPlacements({ teams: s.teams }, cup).some(p => p.prize !== paidTo(p.teamId))).toBe(true)
    })
})

describe("SMOKEB-03: \"too high to lift further\" only near the top", () => {
    const player = (morale: number, talks: unknown[] = []) =>
        ({ id: "p", nickname: "Tester", morale, form: 50, loyalty: 60, personality: { archetype: "LOYAL", talks } }) as unknown as PlayerSaveData
    test("a small lift rounded away at morale 77 or 88 is no change, not a cap", () => {
        const repeat = talkOutcome(player(77, [{ kind: "CHECK_IN", week: 8, reaction: "GOOD" }]), "CHECK_IN", "own", 10)
        expect(repeat.moraleChange).toBe(0)
        expect(repeat.moraleCapped).toBeUndefined()
        const first = talkOutcome(player(88), "CHECK_IN", "own", 10)
        expect(first.moraleChange).toBe(0)
        expect(first.moraleCapped).toBeUndefined()
        expect(talkOutcome(player(97), "CHECK_IN", "own", 10)).toMatchObject({ moraleChange: 0, moraleCapped: true })
    })
})
