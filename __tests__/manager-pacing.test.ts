/**
 * Pacing of the manager level curve (progression update, B3).
 *
 * Plays plausible careers through the real XP path (matchManagerXpAmount +
 * awardManagerXp) with the numbers in PROGRESSION_TUNING, and checks the
 * proposal's targets:
 *   - level 2 inside the first session (a few matches plus the first club goals),
 *   - level 3 within the first split,
 *   - season 1 ends around level 4 to 5,
 *   - level 10 is several seasons away.
 *
 * Assumptions, stated once (a club starting near the bottom, Division 8):
 *   - A split is a double round robin of 10 clubs: 18 league BO1 matches
 *     (LEAGUE_TUNING.SPLITS, DIVISION_TARGET_SIZE), 36 a season, plus about
 *     4 event matches (qualifiers) a season.
 *   - Season 1 win rate 45%, later seasons 55%. No analyst talents.
 *   - About 10 scrims a season, half of them won.
 *   - The first session is weeks 1 to 4: 3 league matches (2 won), 1 scrim
 *     won and the first 3 club goals of chapter 1.
 *   - Season 1 club goals: chapter 1 (5 goals and the chapter) and 3 goals of
 *     chapter 2. Later seasons: no club goals (the chain is short).
 *   - One legacy level a season. The board's season review "met" every
 *     season. One promotion a season from season 2 on (none in season 1).
 */
import { awardManagerXp, managerTotalXp } from "@/engine/manager-progression"
import { matchManagerXpAmount } from "@/engine/processors/match-manager-xp"
import { PROGRESSION_TUNING as P } from "@/lib/balance-tuning"
import type { GameSave } from "@/engine/save-types"

function career(): GameSave {
    return {
        currentWeek: 1,
        playerTeamId: "me",
        teams: [{ id: "me", maxTrainingSlots: 10 }],
        staff: [],
        eventsLog: [],
        managerDetails: { name: "M", level: 1, xp: 0, reputation: 10, careerWins: 0, careerLosses: 0, championships: 0 },
    } as unknown as GameSave
}

const level = (g: GameSave) => g.managerDetails.level

function matches(g: GameSave, wins: number, losses: number, scrim = false) {
    for (let i = 0; i < wins; i++) awardManagerXp(g, matchManagerXpAmount(g, "me", true, scrim), scrim ? "scrim" : "match")
    for (let i = 0; i < losses; i++) awardManagerXp(g, matchManagerXpAmount(g, "me", false, scrim), scrim ? "scrim" : "match")
}
const goals = (g: GameSave, n: number, chapter = false) => {
    for (let i = 0; i < n; i++) awardManagerXp(g, P.CLUB_GOAL_XP, "clubGoal")
    if (chapter) awardManagerXp(g, P.CLUB_CHAPTER_XP, "clubChapter")
}

/** One season: 40 official matches at `winRate`, 10 scrims (5 won), plus the season's big moments. */
function season(g: GameSave, winRate: number, opts: { promotion: boolean }) {
    const wins = Math.round(40 * winRate)
    matches(g, wins, 40 - wins)
    matches(g, 5, 5, true)
    awardManagerXp(g, P.LEGACY_LEVEL_XP, "legacy")
    awardManagerXp(g, P.OBJECTIVE_MET_XP, "objective")
    if (opts.promotion) awardManagerXp(g, P.PROMOTION_XP, "promotion")
}

describe("manager level pacing with PROGRESSION_TUNING", () => {
    test("level 2 arrives in the first session: three league matches, one scrim and the first club goals", () => {
        const g = career()
        matches(g, 2, 1)
        matches(g, 1, 0, true)
        // 2 x 100 + 25 + 25 = 250 XP: not quite there on matches alone.
        expect(managerTotalXp(g.managerDetails)).toBe(250)
        expect(level(g)).toBe(1)
        goals(g, 3)
        expect(level(g)).toBe(2)
    })

    test("level 3 arrives within the first split (18 league matches at 45%), even before chapter 1 is done", () => {
        const g = career()
        matches(g, 8, 10)
        expect(managerTotalXp(g.managerDetails)).toBe(1_050)
        expect(level(g)).toBe(3)
        // With chapter 1 of the club goals it is level 3 after about half the split.
        const h = career()
        goals(h, 5, true)
        matches(h, 4, 5)
        expect(level(h)).toBe(3)
    })

    test("a plausible first season lands on level 4 to 5", () => {
        const g = career()
        goals(g, 5, true)
        goals(g, 3)
        season(g, 0.45, { promotion: false })
        const total = managerTotalXp(g.managerDetails)
        // 18 W x 100 + 22 L x 25 + scrims 5 x 25 + 5 x 6 + goals 550 + legacy 200 + board 200
        expect(total).toBe(3_455)
        expect(level(g)).toBe(5)
        // A weaker season (30% wins, only chapter 1 of the goals, no board XP) still reaches level 4.
        const weak = career()
        goals(weak, 5, true)
        matches(weak, 12, 28)
        expect(level(weak)).toBe(4)
    })

    test("level 10 is several seasons away", () => {
        const g = career()
        goals(g, 5, true)
        goals(g, 3)
        season(g, 0.45, { promotion: false })
        const levels = [level(g)]
        for (let s = 2; s <= 6; s++) {
            season(g, 0.55, { promotion: true })
            levels.push(level(g))
        }
        // Levels at the end of seasons 1..6.
        expect(levels[0]).toBe(5)
        expect(levels[2]).toBeLessThan(10) // not by the end of season 3
        expect(levels[3]).toBeGreaterThanOrEqual(10) // season 4
        expect(levels.every((l, i) => i === 0 || l >= levels[i - 1])).toBe(true)
    })

    test("a scrim is worth a quarter of a match", () => {
        const g = career()
        expect(matchManagerXpAmount(g, "me", true, true)).toBe(Math.round(P.WIN_XP * P.SCRIM_XP_FACTOR))
        expect(matchManagerXpAmount(g, "me", false, true)).toBe(Math.round(P.LOSS_XP * P.SCRIM_XP_FACTOR))
    })
})
