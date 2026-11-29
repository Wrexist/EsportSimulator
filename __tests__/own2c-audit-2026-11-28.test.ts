/**
 * Audit 2026-11-28, round 3 (own2c): calendar and stored names.
 * - COMP-05: a one-week knockout plays its rounds on their own days and ends
 *   on the Sunday of its week; a bracket drawn by an older build (no
 *   `knockoutDays`) finishes on its old days.
 * - SMOKED-04: a club that plays an event as big in its RMR's weeks keeps
 *   its ranked place in the RMR.
 * - Owner decision B10: titles, ledger lines and messages saved under the old
 *   Elite Circuit names show the new names.
 * - I18N-14 / I18N-15: stored English with "roster" / "organization" shows the
 *   new wording, in English and in every language.
 */
import { getTournamentById, type TournamentDefinition } from "@/data/tournament-calendar"
import { TournamentManager } from "@/engine/tournament-manager"
import { knockoutRoundDays } from "@/engine/tournament/bracket-scheduling"
import { buildEventField } from "@/engine/tournament/event-field"
import { SeededRNG } from "@/engine/rng"
import type { GameSave, TournamentSaveData } from "@/engine/save-types"
import { currentEventName, eventDisplayName, recordEventName } from "@/lib/tournament-instances"
import { storedText } from "@/lib/stored-text"
import { registerLocale, setLocale } from "@/lib/i18n"
import { readFileSync } from "fs"
import { join } from "path"

const LANGS = ["de", "es", "fr", "pl", "pt-BR", "ru"] as const
beforeAll(() => {
    for (const code of LANGS) registerLocale(code, JSON.parse(readFileSync(join(__dirname, "..", "public", "locales", `${code}.json`), "utf8")))
})

const def = (id: string) => getTournamentById(id) as TournamentDefinition

function world(currentWeek: number, n = 40): GameSave {
    const teams = Array.from({ length: n }, (_, i) => ({ id: `c${String(i + 1).padStart(2, "0")}`, name: `Club ${i + 1}`, region: "EU", worldRanking: i + 1, rosterIds: [], elo: 2000 - i }))
    return {
        currentWeek, currentDay: 0, timeMode: "HYBRID_DAILY", gameStartDate: "2026-01-05", teams, players: [], contracts: [], staff: [], tournaments: [],
        scheduledMatches: [], completedMatches: [], eventsLog: [], leagues: [], circuitPoints: [], financeLedger: [], newsFeed: [],
        tournamentQualifications: [], playerTeamId: "c40",
    } as unknown as GameSave
}

function addEvent(save: GameSave, id: string, clubs: number): TournamentSaveData {
    const d = def(id)
    const start = save.currentWeek
    const t: TournamentSaveData = {
        id: `${id}_s1`, seriesId: id, instanceId: `${id}_s1`, seasonNumber: 1, name: d.name, shortName: d.shortName ?? d.name, tier: d.tier,
        region: "INTERNATIONAL", startWeek: start, endWeek: start + d.duration, duration: d.duration, format: d.format, prizePool: d.prizePool,
        isCompleted: false, teamIds: [], playoffBracket: [], currentStage: "Registration", standings: [],
    }
    save.tournaments.push(t)
    TournamentManager.initializeTournament(save, t.id, save.teams.slice(0, clubs).map(c => c.id), new SeededRNG(9))
    return t
}

/** Plays the week day by day as the store does: each due fixture on its day, the home club winning. */
function playWeek(save: GameSave, tournamentId: string) {
    for (let day = 0; day <= 6; day++) {
        save.currentDay = day
        for (let pass = 0; pass < 8; pass++) {
            const due = save.scheduledMatches.filter(m => m.tournamentId === tournamentId && m.week <= save.currentWeek && (m.day ?? 6) <= day)
            if (due.length === 0) break
            for (const m of due) {
                save.scheduledMatches = save.scheduledMatches.filter(x => x.id !== m.id)
                save.completedMatches.push({ ...m, result: { winnerId: m.homeTeamId, homeScore: 2, awayScore: 0, maps: [] } } as never)
                TournamentManager.processMatchResult(save, tournamentId, m.id, m.homeTeamId, m.awayTeamId)
            }
        }
    }
}

const dayOf = (save: GameSave, id: string) => save.completedMatches.find(m => m.id === id)?.day

describe("COMP-05: one-week knockouts fit their week", () => {
    test("day plan by round count: own days, then later, then earlier", () => {
        expect(knockoutRoundDays(3, 1)).toEqual([2, 3, 4, 5, 6, 1, 0])
        expect(knockoutRoundDays(3, 2)).toEqual([4, 5, 6, 3, 2, 1, 0])
        expect(knockoutRoundDays(3, 3)).toEqual([6, 5, 4, 3, 2, 1, 0])
        expect(knockoutRoundDays(4, 1)).toEqual([1, 2, 3, 4, 5, 6, 0])
        expect(knockoutRoundDays(4, 2)[0]).toBe(3)
        expect(knockoutRoundDays(4, 4)[0]).toBe(6)
        expect(knockoutRoundDays(5, 1)[0]).toBe(2)
    })

    test("an 8-club event: quarter-finals Wed, semi-finals Fri, final and 3rd place Sunday, all in its week", () => {
        const save = world(27)
        const t = addEvent(save, "blast_spring", 8)
        expect(t.knockoutDays).toBe(true)
        playWeek(save, t.id)
        expect(t.isCompleted).toBe(true)
        expect(save.completedMatches.every(m => m.week === 27)).toBe(true)
        expect(save.completedMatches.filter(m => m.stage.startsWith("Quarter")).map(m => m.day)).toEqual([2, 2, 2, 2])
        expect(save.completedMatches.filter(m => m.stage.startsWith("Semi")).map(m => m.day)).toEqual([4, 4])
        expect(save.completedMatches.filter(m => m.stage === "Grand Final" || m.stage === "3rd Place Decider").map(m => m.day)).toEqual([6, 6])
        expect(t.endWeek).toBe(28)
    })

    test("a 12-club event (4 byes) and a 16-club event finish on their Sunday", () => {
        for (const [id, clubs] of [["blast_spring_showdown", 12], ["dreamhack_open", 16]] as const) {
            const save = world(3)
            const t = addEvent(save, id, clubs)
            playWeek(save, t.id)
            expect([id, t.isCompleted]).toEqual([id, true])
            expect([id, save.completedMatches.every(m => m.week === 3)]).toEqual([id, true])
            expect([id, dayOf(save, t.playoffBracket!.find(m => m.stage === "Grand Final")!.id)]).toEqual([id, 6])
            // Each round after the one before it.
            for (const m of t.playoffBracket!) for (const src of m.sourceMatchIds ?? []) {
                const a = dayOf(save, src), b = dayOf(save, m.id)
                if (a !== undefined && b !== undefined) expect([id, m.id, b > a]).toEqual([id, m.id, true])
            }
        }
    })

    test("a club busy on its round's day moves to a later day, never twice a day", () => {
        const save = world(27)
        // c01 plays a league match on Wednesday.
        save.scheduledMatches.push({ id: "league_x", homeTeamId: "c01", awayTeamId: "c39", tournamentId: "esl_challenger_league_s1", stage: "League Match", week: 27, day: 2, format: "BO1", seed: 1 } as never)
        const t = addEvent(save, "blast_spring", 8)
        const qf = save.scheduledMatches.find(m => m.tournamentId === t.id && (m.homeTeamId === "c01" || m.awayTeamId === "c01"))!
        expect(qf.day).toBe(3)
    })

    test("a round with no day left that week is played early the next week, and the rounds after it follow", () => {
        const save = world(27)
        // c01 (top seed, wins every match as home) plays two leagues: Thursday to Sunday are taken.
        for (const day of [3, 4, 5, 6]) {
            save.scheduledMatches.push({ id: `league_${day}`, homeTeamId: "c01", awayTeamId: "c39", tournamentId: "esl_challenger_league_s1", stage: "League Match", week: 27, day, format: "BO1", seed: 1 } as never)
        }
        const t = addEvent(save, "blast_spring", 8)
        playWeek(save, t.id)
        save.scheduledMatches = save.scheduledMatches.filter(m => !m.id.startsWith("league_"))
        const semi = save.scheduledMatches.find(m => m.tournamentId === t.id && m.homeTeamId === "c01")!
        expect([semi.stage.startsWith("Semi"), semi.week, semi.day]).toEqual([true, 28, 0])
        save.currentWeek = 28
        playWeek(save, t.id)
        expect(t.isCompleted).toBe(true)
        const final = save.completedMatches.find(m => m.tournamentId === t.id && m.stage === "Grand Final")!
        expect([final.week, final.day]).toEqual([28, 1])
    })

    test("a bracket drawn by an older build keeps the old weekend-first days", () => {
        const save = world(27)
        const t = addEvent(save, "blast_spring", 8)
        // An old save: the event was drawn before COMP-05 (no flag, quarter-finals on Saturday).
        delete t.knockoutDays
        for (const m of save.scheduledMatches) m.day = 5
        playWeek(save, t.id)
        // Semi-finals on Sunday, the final a week later, as before.
        expect(save.completedMatches.filter(m => m.stage.startsWith("Semi")).map(m => m.day)).toEqual([6, 6])
        const final = save.scheduledMatches.find(m => m.stage === "Grand Final")!
        expect(final.week).toBe(28)
        save.currentWeek = 28
        playWeek(save, t.id)
        expect(t.isCompleted).toBe(true)
    })
})

describe("SMOKED-04: a club busy in an event as big keeps its RMR place", () => {
    /** Week 7: the Major's invites went to the top 8; c10 plays the Winter Open Katova closed qualifier (weeks 6-8). */
    function rmrWeek(): GameSave {
        const save = world(7)
        for (let i = 1; i <= 8; i++) {
            save.tournamentQualifications.push({ tournamentId: "major_copenhagen_s1", instanceId: "major_copenhagen_s1", teamId: `c0${i}`, status: "QUALIFIED", qualifiedVia: "Direct Invite", seasonNumber: 1 } as never)
        }
        save.tournaments.push({
            id: "iem_katowice_closed_eu_s1", seriesId: "iem_katowice_closed_eu", name: "Closed", shortName: "Closed", tier: "QUALIFIER", region: "EU", format: "bracket",
            teamIds: ["c10", "c31", "c32", "c33", "c34", "c35", "c36", "c37"], currentStage: "Bracket", standings: [], prizePool: 0, startWeek: 6, duration: 3, endWeek: 9, isCompleted: false,
        } as never)
        return save
    }

    test("the RMR fill takes the best-ranked clubs, the busy one included", () => {
        const save = rmrWeek()
        const field = buildEventField(save, def("copenhagen_rmr_eu"), "copenhagen_rmr_eu_s1", 1, "c40")
        expect(field).toContain("c10")
        expect(field).toEqual(Array.from({ length: 16 }, (_, i) => `c${String(i + 9).padStart(2, "0")}`))
    })

    test("an event that is not a qualifier still fills with free clubs first", () => {
        const save = rmrWeek()
        save.currentWeek = 7
        const field = buildEventField(save, def("betboom_dacha"), "betboom_dacha_s1", 1, "c40")
        expect(field).toHaveLength(8)
        expect(field).not.toContain("c10")
    })
})

describe("B10: old Elite Circuit names show the new names", () => {
    afterEach(() => setLocale("en"))

    test("trophies, history rows and records", () => {
        expect(currentEventName("Elite Circuit Spring Showdown 2027", "blast_spring_showdown_s1")).toBe("Elite Circuit Showdown I 2027")
        expect(currentEventName("Elite Circuit Fall Showdown 2027", "blast_fall_showdown_s1")).toBe("Elite Circuit Showdown II 2027")
        expect(currentEventName("Elite Circuit Spring Finals 2027", "blast_spring_s1")).toBe("Elite Circuit Finals I 2027")
        expect(currentEventName("Elite Circuit Fall Finals 2028")).toBe("Elite Circuit Finals II 2028")
        // Short names only with the event's id.
        expect(currentEventName("Elite Spring", "blast_spring_s2")).toBe("Elite Finals I")
        expect(currentEventName("Elite Showdown", "blast_spring_showdown_s1")).toBe("Elite Showdown I")
        expect(currentEventName("Elite Showdown")).toBe("Elite Showdown")
        // New names and other events stay as they are.
        expect(currentEventName("Elite Circuit Showdown I 2027", "blast_spring_showdown_s1")).toBe("Elite Circuit Showdown I 2027")
        expect(currentEventName("Winter Open Katova 2027", "iem_katowice_s1")).toBe("Winter Open Katova 2027")
        expect(recordEventName("Elite Circuit Spring Showdown 2025", "blast_spring_showdown_s1", 3, "2026-11-28")).toMatch(/^Elite Circuit Showdown I 20\d\d$/)
        expect(eventDisplayName("Elite Circuit Fall Finals 2027 S1")).toBe("Elite Circuit Finals II 2027")
    })

    test("ledger lines and week causes", () => {
        expect(storedText("Elite Circuit Spring Finals 2027 - 1st Place")).toBe("Elite Circuit Finals I 2027: 1st place")
        setLocale("de")
        expect(storedText("Elite Circuit Fall Showdown 2027 - 2nd Place")).toContain("Elite Circuit Showdown II 2027")
    })
})

describe("I18N-14 / I18N-15: stored English says squad and organisation", () => {
    afterEach(() => setLocale("en"))
    const OLD: [string, string][] = [
        ["Player is already on the main roster", "Player is already in the senior squad"],
        ["Player is not on the source team roster", "Player is not in the source team's squad"],
        ["Player is not on the source team's roster.", "Player is not in the source team's squad."],
        ["You can only release players on your own senior roster.", "You can only release players from your own senior squad."],
        ["You need 5 starters assigned in the roster tab to play matches", "You need 5 starters assigned in the Squad tab to play matches"],
        ["Your organization has been dissolved.", "Your organisation has been dissolved."],
        ["Roster News", "Squad News"],
        ["Settled roster", "Settled squad"],
        ["Roster Architect", "Squad Architect"],
        ["Founded three top-10 rosters", "Built three top-10 squads"],
    ]

    test("old saves and the engine's wording read the new English", () => {
        for (const [old, now] of OLD) expect(storedText(old)).toBe(now)
        // A cause inside a joined line too.
        expect(storedText("Settled roster · Leader +10%")).toBe("Settled squad · Leader +10%")
    })

    test("and translate in every language", () => {
        for (const lang of LANGS) {
            setLocale(lang)
            for (const [old, now] of OLD) {
                const out = storedText(old)
                expect([lang, old, out !== old && out !== now]).toEqual([lang, old, true])
            }
        }
    })
})
