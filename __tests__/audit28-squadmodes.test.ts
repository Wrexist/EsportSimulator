/**
 * Audit 2026-11-28, squad screens and pro career / created club: the
 * testable logic behind SQUAD-76, NEWPLAYER-17 and NEWPLAYER-18.
 */
import { historyEventName, historyStageName } from "@/components/player/PlayerMatchHistory"
import { keptMarketSelection } from "@/components/transfer/MarketBoard"

jest.mock("@/engine/worker/week-processor-bridge", () => ({ weekProcessorBridge: {} }))

describe("SQUAD-76: the profile's match history names the event", () => {
    test("a tournament match gets its event's name, a league round and a scrim none", () => {
        expect(historyEventName([{ id: "iem_katowice_s1", name: "Winter Open Katova 2027" }], "iem_katowice_s1", 9)).toBe("Winter Open Katova 2027")
        // Without a saved instance the calendar's entry names it, with the year it is played in.
        expect(historyEventName([], "major_copenhagen", 15)).toMatch(/^Northern Major \d{4}$/)
        expect(historyEventName([], "league_CIS_s1", 9)).toBeUndefined()
        expect(historyEventName([], "SCRIM", 9)).toBeUndefined()
        expect(historyEventName([], null, 9)).toBeUndefined()
    })

    test("no bracket match index, and an en dash in a Swiss record", () => {
        expect(historyStageName("Quarter-final 1")).toBe("Quarter-finals")
        expect(historyStageName("Semi-final 2")).toBe("Semi-finals")
        expect(historyStageName("Swiss Round 3 (0-2)")).toBe("Swiss round 3 (0–2)")
        expect(historyStageName("CIS Division 4 · Round 7")).toBe("CIS Division 4 · Round 7")
    })
})

describe("NEWPLAYER-17: the deal panel drops a pick the new filters leave out", () => {
    const onMarket = (id: string) => id !== "retired"
    test("kept under the same filters, or while the player is still listed; dropped otherwise", () => {
        const pick = { id: "braza", filters: "|ALL|all" }
        expect(keptMarketSelection(pick, "|ALL|all", onMarket, () => false)).toBe("braza")
        expect(keptMarketSelection(pick, "|SUPPORT|free", onMarket, () => true)).toBe("braza")
        expect(keptMarketSelection(pick, "|SUPPORT|free", onMarket, () => false)).toBeNull()
        expect(keptMarketSelection({ id: "retired", filters: "x" }, "x", onMarket, () => true)).toBeNull()
        expect(keptMarketSelection(null, "x", onMarket, () => true)).toBeNull()
    })
})
