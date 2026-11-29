/**
 * Progression update (2026-11-28), league builder:
 *  B4  every promotion pays (nine-level central payment and prize pool),
 *      the league card's next-rung line and the moment's pay hint;
 *  A4  the Sponsors screen's folded locked-tier row (NEWPLAYER-14).
 */
import fs from "fs"
import path from "path"
import { LEAGUE_TUNING, leagueCentralPayment } from "@/lib/balance-tuning"
import { drawDueLeagueSplit } from "@/engine/season/regional-league"
import type { LeagueDivision } from "@/engine/save-types"
import { centralPaymentHint, divisionPay, promotionTarget, promotionTargetText } from "@/components/league/league-view"
import {
    ELITE_RANK, PREMIUM_RANK, lockedOffersText, lockedTiersText, sponsorTierGates, tierLocked,
} from "@/components/sponsorships/sponsor-tiers"
import { makeWorld } from "./league-fixtures"

const OLD_CENTRAL = [8_000, 6_000, 4_500, 3_500, 2_500]
const OLD_POOL = [120_000, 60_000, 35_000, 20_000, 12_000]
const old = (table: number[], level: number) => table[Math.min(table.length, level) - 1]

describe("B4: every promotion pays", () => {
    test("both tables have nine levels (Europe's deepest), rise with every step up, and keep the old bottom", () => {
        const central = [...LEAGUE_TUNING.CENTRAL_PAYMENT_BY_LEVEL]
        const pool = [...LEAGUE_TUNING.SPLIT_PRIZE_POOL_BY_LEVEL]
        expect(central).toEqual([9_000, 7_000, 5_500, 4_500, 3_700, 3_200, 2_800, 2_650, 2_500])
        expect(pool).toEqual([120_000, 60_000, 35_000, 22_000, 18_000, 15_000, 13_000, 12_500, 12_000])
        for (let i = 1; i < 9; i++) {
            expect(central[i - 1]).toBeGreaterThan(central[i])
            expect(pool[i - 1]).toBeGreaterThan(pool[i])
        }
        // Never lower than before at any level, and the bottom is unchanged.
        for (let level = 1; level <= 12; level++) {
            expect(leagueCentralPayment(level)).toBeGreaterThanOrEqual(old(OLD_CENTRAL, level))
            expect(divisionPay(level).prizePool).toBeGreaterThanOrEqual(old(OLD_POOL, level))
        }
        expect(central.at(-1)).toBe(LEAGUE_TUNING.CENTRAL_PAYMENT_FALLBACK)
    })

    test("SMOKEB-05: Division 9 to 8 pays more; the last value still applies to a region deeper than nine divisions", () => {
        expect(divisionPay(8)).toEqual({ level: 8, centralPayment: 2_650, prizePool: 12_500, firstPrize: 5_000 })
        for (const level of [9, 10, 14]) {
            expect(leagueCentralPayment(level)).toBe(2_500)
            expect(divisionPay(level).prizePool).toBe(12_000)
        }
        expect(leagueCentralPayment(undefined)).toBe(LEAGUE_TUNING.CENTRAL_PAYMENT_FALLBACK)
        expect(divisionPay(7)).toEqual({ level: 7, centralPayment: 2_800, prizePool: 13_000, firstPrize: 5_200 })
    })

    test("the moment's pay hint names the division left, in neutral words; equal pay says so", () => {
        expect(centralPaymentHint({ from: 2_500, to: 2_800 }, "Europe Division 8")).toBe("$300 a week more than Europe Division 8 · from the next split")
        expect(centralPaymentHint({ from: 2_800, to: 2_500 }, "Europe Division 7")).toBe("$300 a week less than Europe Division 7 · from the next split")
        // An older saved moment carried equal numbers for Divisions 5-8.
        expect(centralPaymentHint({ from: 2_500, to: 2_500 }, "Europe Division 8")).toBe("The same as Europe Division 8 · from the next split")
    })
})

describe("A4: the league card names the next rung", () => {
    /** 100 European clubs: ten divisions, so the deepest ones sit past the pay table. */
    function divisionAt(level: number): { own: LeagueDivision; split: NonNullable<ReturnType<typeof makeWorld>["league"]>["current"] } {
        const save = makeWorld({ EU: 100 })
        drawDueLeagueSplit(save)
        const split = save.league!.current!
        return { own: split.divisions.find(d => d.level === level)!, split }
    }

    test("Division 8: top 2 go up to Division 7, its pay and the rise, the last round's week", () => {
        const { own, split } = divisionAt(8)
        const target = promotionTarget(own, split!)
        expect(target).toMatchObject({ kind: "promotion", count: 2, payRise: 150, to: { level: 7, centralPayment: 2_800, prizePool: 13_000 } })
        const last = Math.max(...own.fixtures.map(f => f.week))
        expect(target.lastWeek).toBe(((last - 1) % 52) + 1)
        expect(target.lastWeek).toBeLessThanOrEqual(24)
        const text = promotionTargetText(target)
        expect(text.text).toBe("Top 2 go up to Division 7 · $2,800 a week (+$150)")
        expect(text.title).toContain(`The last round is in week ${target.lastWeek}.`)
        expect(text.title).toContain("$13,000 split prize pool")
    })

    test("Division 1 says what first place means; a level past the pay table says the pay is the same", () => {
        const top = divisionAt(1)
        const title = promotionTargetText(promotionTarget(top.own, top.split!))
        expect(title.text).toBe("First place wins the title and $48,000")
        const deep = divisionAt(10)
        const target = promotionTarget(deep.own, deep.split!)
        expect(target).toMatchObject({ kind: "promotion", payRise: 0 })
        expect(promotionTargetText(target).text).toBe("Top 2 go up to Division 9 · $2,500 a week")
        // Division 9 (Europe's deepest in the real world) climbs to a better-paid Division 8.
        const nine = divisionAt(9)
        expect(promotionTarget(nine.own, nine.split!)).toMatchObject({ kind: "promotion", payRise: 150, to: { level: 8, centralPayment: 2_650, prizePool: 12_500 } })
    })

    test("never mentions relegation (the bottom division has none, the others show it on the table)", () => {
        for (const level of [1, 5, 10]) {
            const { own, split } = divisionAt(level)
            const { text, title } = promotionTargetText(promotionTarget(own, split!))
            expect(`${text} ${title}`).not.toMatch(/relegat|go down/i)
        }
    })

    test("Home's card renders the line clamped to two lines (never cut in Russian), with the full text as a tooltip", () => {
        const card = fs.readFileSync(path.join(process.cwd(), "components/league/LeagueSnapshot.tsx"), "utf8")
        expect(card).toContain('className="mt-1 line-clamp-2 text-xs tabular-nums text-ink-3" title={target.title}')
    })
})

describe("A4: Sponsors folds locked tiers into one row", () => {
    test("the tier numbers are the ones signSponsor and the computer clubs enforce", () => {
        const slice = fs.readFileSync(path.join(process.cwd(), "store/slices/team-facilities-slice.ts"), "utf8")
        expect(slice).toMatch(new RegExp(`PREMIUM_TIER_RANK_THRESHOLD = ${PREMIUM_RANK}\\b`))
        expect(slice).toMatch(new RegExp(`ELITE_TIER_RANK_THRESHOLD = ${ELITE_RANK}\\b`))
        const ai = fs.readFileSync(path.join(process.cwd(), "engine/ai/infrastructure.ts"), "utf8")
        expect(ai).toContain(`ranking <= ${PREMIUM_RANK}`)
        expect(ai).toContain(`ranking <= ${ELITE_RANK}`)
    })

    test("a #158 club: both tiers locked, one row with the rule and the rank", () => {
        const gates = sponsorTierGates({ worldRanking: 158, hasMajorTrophy: false, hasMajorAppearance: false })
        expect(gates).toEqual({ ranking: 158, premiumOpen: false, eliteOpen: false })
        expect(lockedTiersText(gates)).toBe("Premium unlocks at top 30 · Elite at top 10 or a Major appearance · you are #158")
        expect(lockedOffersText(2, gates)).toBe("2 locked offers · Premium unlocks at top 30 · Elite at top 10 or a Major appearance · you are #158")
        expect(lockedOffersText(1, gates)).toMatch(/^1 locked offer · /)
        expect(lockedOffersText(0, gates)).toBeNull()
        expect(tierLocked({ tier: "STANDARD" }, gates)).toBe(false)
        expect(tierLocked({ tier: "PREMIUM" }, gates)).toBe(true)
        expect(tierLocked({ tier: "ELITE" }, gates)).toBe(true)
    })

    test("the edges of each rule", () => {
        const at = (worldRanking: number | undefined, appearance = false, trophy = false) => sponsorTierGates({ worldRanking, hasMajorTrophy: trophy, hasMajorAppearance: appearance })
        expect(at(30).premiumOpen).toBe(true)
        expect(at(31).premiumOpen).toBe(false)
        expect(at(10).eliteOpen).toBe(true)
        expect(at(11).eliteOpen).toBe(false)
        expect(at(80, true).eliteOpen).toBe(true)
        expect(at(80, false, true).eliteOpen).toBe(true)
        expect(lockedTiersText(at(24))).toBe("Elite unlocks at top 10 or a Major appearance · you are #24")
        expect(lockedTiersText(at(45, true))).toBe("Premium unlocks at top 30 · you are #45")
        expect(lockedTiersText(at(5))).toBeNull()
        // Unranked (the store's 999): the rules without a rank.
        expect(lockedTiersText(at(undefined))).toBe("Premium unlocks at top 30 · Elite at top 10 or a Major appearance")
    })
})
