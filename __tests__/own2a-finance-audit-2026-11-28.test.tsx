/**
 * MARKET-22 (audit 2026-11-28, round 3): the board's season-end cash target
 * on the Finances chart, the "Season end (projected)" tile, and the deal
 * panel's season-end projection with the wage. Display only: the projection
 * is the same forecast the 12-week tiles use.
 */
import React from "react"
import fs from "fs"
import { renderToStaticMarkup } from "react-dom/server"
import { useGameStore } from "@/store/game-store"
import { createLaunchFixture } from "@/scripts/launch/fixtures"
import { CashChart, type CashPoint } from "@/components/finance/CashChart"
import FinancesPage from "@/app/finances/page"
import { forecastFinances, projectSeasonEndCash, seasonEndCashAfterSigning, seasonEndWeek } from "@/engine/finance-forecast"
import type { GameSave } from "@/engine/save-types"

jest.mock("@/engine/worker/week-processor-bridge", () => ({ weekProcessorBridge: { processWeek: jest.fn() } }))
jest.mock("@/engine/manager-career-profile", () => ({ recordCareerProgress: jest.fn().mockResolvedValue(undefined) }))
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), prefetch: jest.fn() }), usePathname: () => "/finances", useParams: () => ({}) }))

const initial = { ...useGameStore.getState() }
afterEach(() => { Object.assign(useGameStore.getInitialState(), initial); useGameStore.setState(initial as never) })

function load(save: GameSave) {
    useGameStore.setState({ ...initial, ...structuredClone(save), isLoading: false, isInitialized: true, _hasHydrated: true } as never)
    Object.assign(useGameStore.getInitialState(), useGameStore.getState())
}
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

describe("MARKET-22: the board's season-end cash target", () => {
    test("the season ends in the next week-52 update", () => {
        expect(seasonEndWeek(1)).toBe(52)
        expect(seasonEndWeek(51)).toBe(52)
        // Week 52's update already ran the season review: the next one is ahead.
        expect(seasonEndWeek(52)).toBe(104)
        expect(seasonEndWeek(60)).toBe(104)
    })

    test("the projection is the forecast to that week, and a signing lowers it by the fee and every wage until then", () => {
        const save = createLaunchFixture("first-week")
        const team = save.teams.find(t => t.id === save.playerTeamId)!
        const end = projectSeasonEndCash(team, save.players, save.contracts, save.staff, save.currentWeek)
        const path = forecastFinances(team, save.players, save.contracts, save.staff, save.currentWeek, end.week - save.currentWeek)
        expect(end.week).toBe(52)
        expect(end.budget).toBe(path[path.length - 1].budget)
        const fee = 10_000, wage = 2_000
        const after = seasonEndCashAfterSigning(team, save.players, save.contracts, save.staff, save.currentWeek, "new-signing", fee, wage, 104)
        expect(after.week).toBe(52)
        expect(end.budget - after.budget).toBe(fee + wage * (52 - save.currentWeek))
        // Read only: nothing in the save moved.
        expect(team.rosterIds).not.toContain("new-signing")
    })

    test("the chart draws the target as a labelled line, kept inside the axis", () => {
        const points: CashPoint[] = [
            { week: 1, balance: 400_000, net: 1_000, projected: false },
            { week: 2, balance: 380_000, net: -20_000, projected: true },
            { week: 3, balance: 360_000, net: -20_000, projected: true },
        ]
        const html = renderToStaticMarkup(<CashChart points={points} nowWeek={1} target={50_000} />)
        expect(html).toContain('data-testid="cash-target"')
        expect(text(html)).toContain("Board target $50")
        // No target: no line (pro careers and clubs without a board objective).
        expect(renderToStaticMarkup(<CashChart points={points} nowWeek={1} target={null} />)).not.toContain("cash-target")
    })

    test("/finances shows the season-end tile next to the 4/8/12-week tiles, with the target", () => {
        const save = createLaunchFixture("first-week")
        const team = save.teams.find(t => t.id === save.playerTeamId)!
        save.boardState = { teamId: team.id, confidence: 60, objectives: [{ id: "finance", label: "Budget discipline", target: 50_000 }] } as never
        load(save)
        const html = renderToStaticMarkup(<FinancesPage />)
        expect(html).toContain('data-testid="fin-season-end"')
        expect(text(html)).toContain("Season end (projected)")
        expect(text(html)).toContain("Board target $50")
        expect(html).toContain('data-testid="cash-target"')
    })

    test("the deal panel shows the season-end projection with this wage and warns under the target", () => {
        const terms = fs.readFileSync("components/transfer/DealTerms.tsx", "utf8")
        expect(terms).toContain("seasonEnd.budget < n.cashTarget")
        expect(terms).toContain('t("fin.seasonEnd")')
        const hook = fs.readFileSync("components/transfer/useNegotiation.ts", "utf8")
        expect(hook).toContain('seasonEndCashAfterSigning(myTeam, players, contracts, staff, currentWeek, playerId, currentTeam ? buyoutOffer : 0, salaryOffer, durationOffer, academyCount)')
    })
})
