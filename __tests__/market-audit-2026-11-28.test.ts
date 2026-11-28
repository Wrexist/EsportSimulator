/**
 * Regression tests for the 2026-11-28 market audit fixes that have plain
 * logic behind them (the UI-only fixes were checked in the running game).
 */
import { createLaunchFixture } from "@/scripts/launch/fixtures"
import { FinanceProcessor } from "@/engine/processors/finance-processor"
import { quoteStaffHire } from "@/engine/finance-forecast"
import type { StaffSaveData } from "@/engine/save-types"

describe("MARKET-08: staff hire quote", () => {
    test("weekly net and cash agree with the next settlement after the hire", () => {
        const save = createLaunchFixture("first-week")
        const team = save.teams.find(t => t.id === save.playerTeamId)!
        const member = { id: "qa-analyst", name: "QA Analyst", role: "analyst", salaryPerWeek: 900 } as StaffSaveData
        const quote = quoteStaffHire(team, save.players, save.contracts, save.staff, save.currentWeek, member, 1200, 52, 2400)
        // Commit the same terms hireStaff commits.
        team.budget -= 2400
        team.staffIds = [...(team.staffIds ?? []), member.id]
        save.staff = [...save.staff, { ...member, teamId: team.id, salaryPerWeek: 1200, contractEndWeek: save.currentWeek + 52 }]
        expect(team.budget).toBe(quote.cashAfterSigning)
        save.currentWeek++
        const settled = FinanceProcessor.processFinance(save, save.playerTeamId)
        expect(settled.net).toBe(quote.weeklyNet)
    })

    test("a renewal replaces the current wage instead of adding a second one", () => {
        const save = createLaunchFixture("first-week")
        const team = save.teams.find(t => t.id === save.playerTeamId)!
        const coach = { id: "qa-coach", name: "QA Coach", role: "coach", teamId: team.id, salaryPerWeek: 1000, contractEndWeek: save.currentWeek + 3 } as StaffSaveData
        team.staffIds = [...(team.staffIds ?? []), coach.id]
        save.staff = [...save.staff, coach]
        const same = quoteStaffHire(team, save.players, save.contracts, save.staff, save.currentWeek, coach, 1000, 52, 0)
        const raised = quoteStaffHire(team, save.players, save.contracts, save.staff, save.currentWeek, coach, 1500, 52, 0)
        expect(same.cashAfterSigning).toBe(team.budget)
        expect(same.weeklyNet - raised.weeklyNet).toBe(500)
    })
})

describe("MARKET-17: cash chart ticks", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { niceTicks } = require("@/components/finance/CashChart") as typeof import("@/components/finance/CashChart")
    test("round steps inside the range", () => {
        expect(niceTicks(25_000, 40_000)).toEqual([25_000, 30_000, 35_000, 40_000])
        expect(niceTicks(100_000, 123_000)).toEqual([100_000, 110_000, 120_000])
    })
    test("a range across zero has a zero tick", () => {
        const ticks = niceTicks(-29_000, 40_000)
        expect(ticks).toContain(0)
        expect(ticks.every(v => v >= -29_000 && v <= 40_000)).toBe(true)
        expect(ticks.length).toBeGreaterThanOrEqual(3)
    })
    test("every step is 1, 2 or 5 times a power of ten", () => {
        for (const [lo, hi] of [[0, 1], [0, 777], [-150, 2_259], [7_505, 57_678], [1_200_000, 1_450_000]]) {
            const ticks = niceTicks(lo, hi)
            expect(ticks.length).toBeGreaterThanOrEqual(2)
            expect(ticks.length).toBeLessThanOrEqual(7)
            const step = ticks[1] - ticks[0]
            const mantissa = step / Math.pow(10, Math.floor(Math.log10(step)))
            expect([1, 2, 5]).toContain(Math.round(mantissa))
        }
    })
})

describe("MARKET-13 / SQUAD-46 / I18N-06: stored ledger rows read in the polished wording", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { storedText } = require("@/lib/stored-text") as typeof import("@/lib/stored-text")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { registerLocale, setLocale } = require("@/lib/i18n") as typeof import("@/lib/i18n")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const de = require("@/public/locales/de.json") as Record<string, string>
    afterEach(() => setLocale("en"))

    test("English runs the same table as the other languages", () => {
        setLocale("en")
        expect(storedText("Transfer Fee: 5kuko")).toBe("Transfer fee: 5kuko")
        expect(storedText("Transfer Received: Tuly")).toBe("Transfer received: Tuly")
        expect(storedText("Hired Frederik Larsen (scout) - Sign-on Fee")).toBe("Hired Frederik Larsen (Scout): sign-on fee")
        expect(storedText("Merch Store Upgrade to Level 2")).toBe("Merch store upgrade to level 2")
    })

    test("English text no entry knows stays exactly as stored", () => {
        setLocale("en")
        for (const s of ["Fanbase revenue", "Something new: 5kuko", " leading space kept", "Player salaries"]) expect(storedText(s)).toBe(s)
    })

    test("a release clause row translates", () => {
        registerLocale("de", de)
        setLocale("de")
        expect(storedText("Release clause: s1mplee")).toBe(de["svd.p.releaseClause"].replace("{{name}}", "s1mplee"))
    })
})

describe("MARKET-18: sponsor offers skip brands already signed or on cooldown", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SponsorGenerator } = require("@/engine/economy-manager") as typeof import("@/engine/economy-manager")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { SeededRNG } = require("@/engine/rng") as typeof import("@/engine/rng")
    const base = (n: string) => n.replace(/ (Esports|Global)$/, "")
    test("over many weeks no offer repeats an active deal's or a cooling-down brand", () => {
        for (let week = 1; week <= 60; week++) {
            const team = {
                id: "t1", name: "T1", reputation: 75, followers: 50_000,
                sponsors: [{ id: "s1", name: "Meteor Esports", tier: "STANDARD", weeklyPayout: 1000, remainingWeeks: 10 }],
                sponsorCooldowns: { "Hondrive Global": week + 3, "Volt Esports": week - 1 },
            } as unknown as Parameters<typeof SponsorGenerator.generateVariedOffers>[0]
            const names = SponsorGenerator.generateVariedOffers(team, week, new SeededRNG(week * 7919)).map(o => base(o.name))
            expect(names).not.toContain("Meteor")
            expect(names).not.toContain("Hondrive")
            expect(new Set(names).size).toBe(names.length)
        }
    })
})

describe("MARKET-01: every club starts with followers", () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const path = require("node:path") as typeof import("node:path")
    const { SnapshotLoader } = jest.requireActual("@/data/snapshot-loader") as typeof import("@/data/snapshot-loader")
    /* eslint-enable @typescript-eslint/no-require-imports */
    test("a club with no fanbase in the snapshot gets one from its reputation; others keep theirs", async () => {
        const loader = new SnapshotLoader(path.join(process.cwd(), "public/data/snapshot"))
        expect((await loader.loadSnapshot()).success).toBe(true)
        const snap = loader.getSnapshot()!
        const save = loader.createCareerFromSnapshot("MARKET-01", snap.teams[0].id, 1, 4242)!
        const byId = new Map(save.teams.map(t => [t.id, t]))
        const missing = snap.teams.filter(t => !t.fanbase)
        expect(missing.length).toBeGreaterThan(0)
        for (const st of snap.teams) {
            const team = byId.get(st.id)!
            const fanbase = st.fanbase > 0 ? st.fanbase : Math.round(st.reputation * 100)
            expect(team.fanbase).toBe(fanbase)
            expect(team.followers).toBeGreaterThanOrEqual(fanbase * 5)
            expect(team.followers).toBeLessThanOrEqual(fanbase * 9)
            if (st.reputation > 0) expect(team.followers).toBeGreaterThan(0)
        }
    }, 60_000)
})

describe("MARKET-11: a computer club keeps the specialist role it signs a player for", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { commitFreeAgentSigning } = require("@/engine/ai/roster-management") as typeof import("@/engine/ai/roster-management")
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { reconcileTeamRoles } = require("@/engine/role-reconciler") as typeof import("@/engine/role-reconciler")

    test("a Star AWPer signed behind the club's AWPer stays an AWPer; a Rifler is not locked", () => {
        const save = createLaunchFixture("first-week")
        const team = save.teams.find(t => t.id !== save.playerTeamId && t.rosterIds.length >= 5)!
        const roster = () => team.rosterIds.map(id => save.players.find(p => p.id === id)!)
        const incumbent = roster()[0]
        Object.assign(incumbent, { role: "AWPER", awp: 85, skill: 60, rifle: 60, roleLocked: undefined })
        const template = roster()[1]
        const star = { ...structuredClone(template), id: "qa-star", nickname: "qa-star", role: "AWPER", awp: 92, skill: 70, rifle: 70, roleLocked: undefined }
        const rifler = { ...structuredClone(template), id: "qa-rifler", nickname: "qa-rifler", role: "RIFLER", roleLocked: undefined }
        save.players.push(star, rifler)
        commitFreeAgentSigning(team, save, star, 4000)
        commitFreeAgentSigning(team, save, rifler, 1000)
        expect(star.roleLocked).toBe(true)
        expect(rifler.roleLocked).toBeUndefined()
        reconcileTeamRoles(roster())
        expect(star.role).toBe("AWPER")
        expect(incumbent.role).toBe("AWPER")
    })
})
