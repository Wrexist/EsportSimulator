/**
 * The one level-up routine and its message (progression update, A1 + B3):
 * a level-up names what opened and what is next, the same from every path;
 * several levels at once give one message; every match XP gain is logged;
 * the big moments give their XP once, never in Draft Cup or sandbox saves.
 */
import { awardManagerXp, managerXpBlocked, ManagerProgression, settleManagerLevel, titleXpForTier } from "@/engine/manager-progression"
import { levelLadderRows, levelUpUnlocks, nextUnlockStep } from "@/engine/manager-unlocks"
import { applyMatchManagerXP, isScrimMatch, matchManagerXpAmount } from "@/engine/processors/match-manager-xp"
import { drawDueLeagueSplit, processLeagueWeek } from "@/engine/season/regional-league"
import { processSeasonBoardReview } from "@/engine/board-expectations"
import { levelUpToastText, unlockLabel, unlocksListRef } from "@/lib/level-unlock-text"
import { eventToItem, digestLine, type InboxContext } from "@/components/inbox/inbox-model"
import { PROGRESSION_TUNING as P } from "@/lib/balance-tuning"
import { tRef, type TextRef } from "@/lib/i18n"
import type { GameSave, MatchSaveData } from "@/engine/save-types"
import type { MatchResult } from "@/types"
import { makeWorld, playLeagueWeek } from "./league-fixtures"

function career(level = 1, xp = 0, over: Partial<GameSave> = {}): GameSave {
    return {
        currentWeek: 7,
        playerTeamId: "me",
        teams: [{ id: "me", maxTrainingSlots: 10 }],
        staff: [],
        eventsLog: [],
        managerDetails: { name: "M", level, xp, reputation: 10, careerWins: 0, careerLosses: 0, championships: 0 },
        ...over,
    } as unknown as GameSave
}
const levelUps = (g: GameSave) => g.eventsLog.filter(e => e.type === "MANAGER_LEVEL_UP")
const message = (g: GameSave) => (levelUps(g)[0]?.data as { message: string }).message
const match = (over: Partial<MatchSaveData> = {}) => ({ id: "m1", homeTeamId: "me", awayTeamId: "opp", tournamentId: "league_s1_p1_europe_d8", stage: "Round 1", week: 7, format: "BO1", seed: 1, ...over }) as MatchSaveData
const won = { winnerId: "me", homeScore: 1, awayScore: 0, maps: [], playerStats: {}, mvpPlayerId: "" } as unknown as MatchResult
const ctx: InboxContext = { currentWeek: 7, playerTeamId: "me", rosterIds: new Set(), playerName: () => undefined }

const LEVEL_3 = "Manager level 3. You can now book 11 training slots a week. Next: level 5 opens Regional scouting and clubs with reputation 40+."

describe("the level-up message", () => {
    test("a live-match level-up to level 3 carries the training-slot line and the next step", () => {
        // The live match (store saveMatchResult) gives its XP through awardManagerXp.
        const g = career(2, 480)
        awardManagerXp(g, matchManagerXpAmount(g, "me", false, false), "match")
        expect(g.managerDetails.level).toBe(3)
        expect(levelUps(g)).toHaveLength(1)
        expect(message(g)).toBe(LEVEL_3)
        // The slot is booked at once, not at the next week tick.
        expect(g.teams[0].maxTrainingSlots).toBe(11)
    })

    test("the week tick's match path writes the identical message", () => {
        const g = career(2, 480)
        applyMatchManagerXP(g, match(), won, "me")
        expect(message(g)).toBe(LEVEL_3)
        expect(g.managerDetails.xpLog).toEqual([{ week: 7, source: "match", amount: 100 }])
        const ev = levelUps(g)[0]
        expect(ev.id).toBe("mgr_levelup_7_3")
        expect(ev.data).toMatchObject({ newLevel: 3, fromLevel: 2, unlocks: [{ kind: "trainingSlots", slots: 11 }], nextLevel: 5 })
    })

    test("the saved event carries keys, so the inbox, the round-up and the toast rebuild it", () => {
        const g = career(2, 480)
        awardManagerXp(g, 100, "match")
        const ev = levelUps(g)[0]
        const d = ev.data as { titleRef: TextRef; messageRef: TextRef }
        expect(tRef(d.titleRef)).toBe("Manager level 3")
        expect(tRef(d.messageRef)).toBe(LEVEL_3)
        // Keys only: no English inside the ref.
        expect(JSON.stringify(d.messageRef)).not.toMatch(/training slots|Regional/)
        const item = eventToItem(ev, ctx)
        expect(item.subject).toBe("Manager level 3")
        expect(item.preview).toBe(LEVEL_3)
        expect(digestLine({ id: ev.id, type: ev.type, week: ev.week, data: ev.data as Record<string, unknown> }, ctx)).toBe(LEVEL_3)
        expect(levelUpToastText(ev.data)).toBe("Manager level 3. Now open: 11 training slots a week.")
    })

    test("level 5 names Regional scouting and the clubs, then level 6's slot", () => {
        const g = career(4, 0)
        awardManagerXp(g, 900, "promotion")
        expect(message(g)).toBe("Manager level 5. Now open: Regional scouting and clubs with reputation 40+. Next: level 6 opens 12 training slots a week.")
    })

    test("several levels at once give ONE combined message listing everything that opened", () => {
        // An older career: 3,000 XP held at level 4 under the old curve.
        const g = career(4, 3_000)
        settleManagerLevel(g)
        // 3,000 - 900 (to 5) - 2,000 (to 6) = 100 held, 3,000 needed for 7.
        expect(g.managerDetails.level).toBe(6)
        expect(g.managerDetails.xp).toBe(100)
        expect(levelUps(g)).toHaveLength(1)
        expect(message(g)).toBe("Manager level 6, up from 4. You can now book 12 training slots a week. Now open: Regional scouting and clubs with reputation 40+. Next: level 9 opens 13 training slots a week.")
        expect(g.teams[0].maxTrainingSlots).toBe(12)
        // Nothing left to settle: no second message.
        settleManagerLevel(g)
        expect(levelUps(g)).toHaveLength(1)
    })

    test("the week-end settle waits during an active pro career and a Draft Cup run (Codex review on #118)", () => {
        const pro = career(3, 800, { proCareer: { retiredWeek: null } } as unknown as Partial<GameSave>)
        expect(settleManagerLevel(pro).leveledUp).toBe(false)
        expect(pro.managerDetails.level).toBe(3)
        expect(levelUps(pro)).toHaveLength(0)
        const cup = career(3, 800, { draftCup: {} } as unknown as Partial<GameSave>)
        settleManagerLevel(cup)
        expect(cup.managerDetails.level).toBe(3)
        // After retirement the held XP becomes levels as usual.
        const retired = career(3, 800, { proCareer: { retiredWeek: 14 } } as unknown as Partial<GameSave>)
        expect(settleManagerLevel(retired).leveledUp).toBe(true)
        expect(retired.managerDetails.level).toBe(4)
    })

    test("levels never go down and the cap holds", () => {
        const g = career(9, 0)
        ManagerProgression.gainXP(g, 0)
        expect(g.managerDetails.level).toBe(9)
        const top = career(19, 0)
        awardManagerXp(top, 1_000_000, "title")
        expect(top.managerDetails.level).toBe(20)
        expect(message(top)).toBe("Manager level 20.")
    })

    test("SMOKEA-02: the toast of a level that opens nothing says what is next; at the cap just the head", () => {
        const g = career(3, 0)
        awardManagerXp(g, ManagerProgression.getXPForLevel(4), "match")
        expect(g.managerDetails.level).toBe(4)
        const ev = levelUps(g)[0]
        expect((ev.data as { unlocks: unknown[] }).unlocks).toEqual([])
        expect(levelUpToastText(ev.data)).toBe("Manager level 4. Next: level 5 opens Regional scouting and clubs with reputation 40+.")
        // A combined climb that opened nothing (the level-up-toasts helper builds it the same way).
        let from = 1
        while (from < 19 && !(levelUpUnlocks(from, from + 2).length === 0 && nextUnlockStep(from + 2))) from++
        if (from < 19) {
            const step = nextUnlockStep(from + 2)!
            expect(levelUpToastText({ newLevel: from + 2, unlocks: [] })).toBe(`Manager level ${from + 2}. Next: level ${step.level} opens ${tRef(unlocksListRef(step.unlocks))}.`)
        }
        expect(levelUpToastText({ newLevel: 20, unlocks: [] })).toBe("Manager level 20.")
    })

    test("an old saved level-up keeps rendering as before", () => {
        const old = { id: "mgr_levelup_5_3", type: "MANAGER_LEVEL_UP", week: 5, acknowledged: false, data: { description: "Manager leveled up to Level 3!", importance: "HIGH" } }
        expect(eventToItem(old as never, ctx).preview).toBe("You have reached manager level 3.")
        expect(levelUpToastText(old.data)).toBeNull()
        const tick = { id: "mgr_lvl_9_x", type: "CAREER_UPDATE", week: 9, acknowledged: false, data: { title: "Manager level up!", message: "", titleRef: { key: "evn.mgrLevel.t" }, messageRef: { key: "evn.mgrLevel.slots", params: { level: 3, slots: 11 } } } }
        expect(eventToItem(tick as never, ctx).preview).toBe("You have reached manager level 3. You can now book up to 11 training slots a week.")
    })
})

describe("unlock words for other screens", () => {
    test("labels and lists", () => {
        expect(unlockLabel({ kind: "trainingSlots", slots: 11 })).toBe("11 training slots a week")
        expect(unlockLabel({ kind: "scouting", tier: "INTERNATIONAL" })).toBe("Global scouting")
        expect(tRef(unlocksListRef(levelUpUnlocks(9, 10)))).toBe("Global scouting and clubs with reputation 75+")
        expect(levelUpUnlocks(2, 6)).toEqual([{ kind: "trainingSlots", slots: 12 }, { kind: "scouting", tier: "REGIONAL" }, { kind: "clubs", minReputation: 40 }])
    })

    test("the Career ladder marks reached, next and later rows", () => {
        expect(levelLadderRows(4).map(r => [r.level, r.state])).toEqual([[3, "reached"], [5, "next"], [6, "later"], [9, "later"], [10, "later"]])
        expect(levelLadderRows(10).map(r => r.level)).toEqual([3, 5, 6, 9, 10, 12])
        expect(levelLadderRows(20).every(r => r.state === "reached")).toBe(true)
    })
})

describe("match XP", () => {
    test("a scrim is logged as a scrim and worth SCRIM_XP_FACTOR of a match", () => {
        expect(isScrimMatch({ tournamentId: "SCRIM", isScrim: true })).toBe(true)
        expect(isScrimMatch({ tournamentId: null })).toBe(true)
        expect(isScrimMatch({ tournamentId: "league_s1_p1_europe_d8" })).toBe(false)
        const g = career()
        applyMatchManagerXP(g, match({ tournamentId: "SCRIM", isScrim: true }), won, "me")
        expect(g.managerDetails.xpLog).toEqual([{ week: 7, source: "scrim", amount: Math.round(P.WIN_XP * P.SCRIM_XP_FACTOR) }])
    })

    test("Draft Cup and sandbox saves give no manager XP", () => {
        for (const over of [{ draftCup: { difficulty: "normal" } }, { sandbox: { enabledWeek: 1, edits: 0, log: [] } }] as Partial<GameSave>[]) {
            const g = career(1, 0, over)
            expect(managerXpBlocked(g)).toBe(true)
            expect(matchManagerXpAmount(g, "me", true)).toBe(0)
            applyMatchManagerXP(g, match(), won, "me")
            expect(awardManagerXp(g, 500, "title").amount).toBe(0)
            expect(g.managerDetails.xp).toBe(0)
            expect(g.managerDetails.careerWins).toBe(1)
        }
    })

    test("SMOKEB-01: an active pro career gives no manager XP from any source; after he retires it does", () => {
        const g = career(2, 480, { proCareer: { playerId: "pro", startWeek: 1, clubs: [] } } as Partial<GameSave>)
        expect(managerXpBlocked(g)).toBe(true)
        expect(matchManagerXpAmount(g, "me", true)).toBe(0)
        expect(applyMatchManagerXP(g, match(), won, "me")).toBeUndefined()
        for (const source of ["title", "divisionTitle", "promotion", "objective", "legacy", "clubGoal", "clubChapter", "match", "scrim"] as const) {
            expect(awardManagerXp(g, 500, source).amount).toBe(0)
        }
        expect(g.managerDetails).toMatchObject({ level: 2, xp: 480 })
        expect(g.managerDetails.xpLog ?? []).toEqual([])
        expect(levelUps(g)).toHaveLength(0)
        // Retired: the manager career earns XP again.
        g.proCareer!.retiredWeek = 7
        expect(managerXpBlocked(g)).toBe(false)
        expect(awardManagerXp(g, 100, "match").amount).toBe(100)
        expect(g.managerDetails.level).toBe(3)
    })
})

describe("XP from the big moments", () => {
    test("titles by tier: S/A/B/C, a qualifier nothing", () => {
        expect(titleXpForTier("S_TIER")).toBe(P.TITLE_XP.S)
        expect(titleXpForTier("A_TIER")).toBe(P.TITLE_XP.A)
        expect(titleXpForTier("B_TIER")).toBe(P.TITLE_XP.B)
        expect(titleXpForTier("C_TIER")).toBe(P.TITLE_XP.C)
        expect(titleXpForTier("QUALIFIER")).toBe(0)
        expect(titleXpForTier(undefined)).toBe(0)
    })

    test("winning the bottom division: title and promotion XP once, named in the split message", () => {
        const save = makeWorld({ EU: 30 }, "t_EU_29")
        const split = drawDueLeagueSplit(save)!
        const order = new Map(save.teams.map(t => [t.id, t.worldRanking!]))
        for (let w = split.firstWeek; w <= split.lastWeek; w++) {
            save.currentWeek = w
            playLeagueWeek(save, w, (h, a) => order.get(a)! > order.get(h)!)
            processLeagueWeek(save, save.playerTeamId)
        }
        save.currentWeek = split.lastWeek + 1
        processLeagueWeek(save, save.playerTeamId)
        processLeagueWeek(save, save.playerTeamId)
        const log = save.managerDetails.xpLog!.filter(e => e.source !== "match")
        expect(log.map(e => [e.source, e.amount])).toEqual([["divisionTitle", P.DIVISION_TITLE_XP], ["promotion", P.PROMOTION_XP]])
        const final = save.eventsLog.find(e => e.id.startsWith("league_final_"))!
        expect((final.data as { message: string }).message).toMatch(/Promoted to Division 2 for the next split\. \+700 manager XP\.$/)
    })

    test("the season board review: met / exceeded give their XP, once", () => {
        const save = makeWorld({ EU: 10 }, "t_EU_0")
        save.currentWeek = 52
        save.boardState = { teamId: "t_EU_0", confidence: 50, seasonExpectation: "COMPETE", expectationSetSeason: 1, lastReviewedSeason: 0, onNotice: false } as GameSave["boardState"]
        const res = processSeasonBoardReview(save)
        expect(res.outcome).toBe("EXCEEDED")
        expect(save.managerDetails.xpLog).toEqual([{ week: 52, source: "objective", amount: P.OBJECTIVE_EXCEEDED_XP }])
        expect(res.newsContent).toMatch(/\+400 manager XP\.$/)
        processSeasonBoardReview(save)
        expect(save.managerDetails.xpLog).toHaveLength(1)
    })
})
