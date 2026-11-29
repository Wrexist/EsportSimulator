import { EconomyEngine } from "./economy-engine"
import type { ContractSaveData, PlayerSaveData, StaffSaveData, TeamSaveData } from "./save-types"

/**
 * Role-retraining fees due at the weekly update `weeksAhead` weeks from now
 * (0 = the next one). TrainingManager.processWeeklyTraining charges each
 * active session's weeklyCost until its weeks are done; it is not part of
 * EconomyEngine's settlement, so the forecast adds it here (SQUAD-27).
 */
export function roleTrainingCost(team: Pick<TeamSaveData, "activeRoleTraining">, weeksAhead = 0): number {
    return (team.activeRoleTraining ?? []).reduce((sum, rt) =>
        rt.totalWeeks - rt.weeksCompleted > weeksAhead ? sum + Math.max(0, rt.weeklyCost || 0) : sum, 0)
}

/** Scenario at today's reputation/followers/upkeep. No unearned prizes, goals or speculative sales. */
export function forecastFinances(team: TeamSaveData, players: PlayerSaveData[], contracts: ContractSaveData[], staff: StaffSaveData[], currentWeek: number, weeks = 12, academyProspectCount = 0) {
    let projected = { ...team, sponsors: (team.sponsors ?? []).map(s => ({ ...s })) }
    return Array.from({ length: Math.max(0, Math.min(104, Math.floor(weeks))) }, (_, i) => {
        const week = currentWeek + i + 1
        const report = EconomyEngine.processWeeklyFinances(projected, players, contracts, staff, week, academyProspectCount)
        const retraining = roleTrainingCost(team, i)
        const budget = report.newBalance - retraining
        projected = { ...projected, budget, sponsors: projected.sponsors
            .map(s => ({ ...s, remainingWeeks: s.remainingWeeks - 1 })).filter(s => s.remainingWeeks > 0) }
        return { week, budget, isNegative: budget < 0, income: report.income.total, expenses: report.expenses.total + retraining, net: report.net - retraining }
    })
}

/** Runway at the current recurring rate; debt is never displayed as unlimited runway. */
export function cashRunway(balance: number, weeklyNet: number): number {
    if (!Number.isFinite(balance) || balance <= 0 || !Number.isFinite(weeklyNet)) return 0
    return weeklyNet < 0 ? Math.max(0, Math.floor(balance / -weeklyNet)) : 999
}

/** Past this many weeks a runway reads "2+ years", as on Home (HOME-13). */
export const RUNWAY_LONG_WEEKS = 104

/**
 * SMOKEA-03: how a runway from cashRunway reads. Only a weekly net of zero or
 * more is "no deficit"; a small loss with a long runway is "2+ years", never
 * "no deficit". Display only.
 */
export function runwayDisplay(runwayWeeks: number, weeklyNet: number): "none" | "long" | "weeks" {
    if (runwayWeeks >= 999 && weeklyNet >= 0) return "none"
    return runwayWeeks > RUNWAY_LONG_WEEKS ? "long" : "weeks"
}

/** The club and contracts after a signing on these terms (fee paid now, the wage from the next settlement). */
function withSigning(team: TeamSaveData, contracts: ContractSaveData[], currentWeek: number, playerId: string, fee: number, salary: number, duration: number) {
    const projectedTeam = { ...team, budget: team.budget - fee, rosterIds: [...new Set([...team.rosterIds, playerId])] }
    const projectedContracts = [...contracts.filter(c => c.playerId !== playerId),
        { playerId, teamId: team.id, salaryPerWeek: salary, startWeek: currentWeek, endWeek: currentWeek + duration, buyout: 0 }]
    return { projectedTeam, projectedContracts }
}

/** Read-only preview of the same roster, fee and salary that the transfer action commits. */
export function quotePlayerSigning(team: TeamSaveData, players: PlayerSaveData[], contracts: ContractSaveData[], staff: StaffSaveData[], currentWeek: number, playerId: string, fee: number, salary: number, duration: number, academyProspectCount = 0) {
    const cashAfterSigning = team.budget - fee
    const { projectedTeam, projectedContracts } = withSigning(team, contracts, currentWeek, playerId, fee, salary, duration)
    const report = EconomyEngine.processWeeklyFinances(projectedTeam, players, projectedContracts, staff, currentWeek + 1, academyProspectCount)
    return { cashAfterSigning, weeklyNet: report.net, runwayWeeks: cashRunway(cashAfterSigning, report.net) }
}

/**
 * MARKET-22 (audit 28): the week the board judges the season-end cash in: the
 * next multiple of 52 after `currentWeek` (the week-52 update runs the season
 * review, so in week 52 the next season's end is the one ahead).
 */
export function seasonEndWeek(currentWeek: number): number {
    return (Math.floor(Math.max(0, currentWeek) / 52) + 1) * 52
}

/** MARKET-22: the balance after the season's last settlement, on the same scenario as forecastFinances. Display only. */
export function projectSeasonEndCash(team: TeamSaveData, players: PlayerSaveData[], contracts: ContractSaveData[], staff: StaffSaveData[], currentWeek: number, academyProspectCount = 0): { week: number; budget: number } {
    const week = seasonEndWeek(currentWeek)
    const path = forecastFinances(team, players, contracts, staff, currentWeek, week - currentWeek, academyProspectCount)
    return { week, budget: path.length ? path[path.length - 1].budget : team.budget }
}

/** MARKET-22: the same projection after a signing on the deal panel's terms (what quotePlayerSigning previews). */
export function seasonEndCashAfterSigning(team: TeamSaveData, players: PlayerSaveData[], contracts: ContractSaveData[], staff: StaffSaveData[], currentWeek: number, playerId: string, fee: number, salary: number, duration: number, academyProspectCount = 0): { week: number; budget: number } {
    const { projectedTeam, projectedContracts } = withSigning(team, contracts, currentWeek, playerId, fee, salary, duration)
    return projectSeasonEndCash(projectedTeam, players, projectedContracts, staff, currentWeek, academyProspectCount)
}

/**
 * MARKET-08 (2026-11-28): read-only preview of a staff hire or renewal on the
 * same terms hireStaff / renewStaffContract commit (sign-on fee now, the wage
 * from the next settlement), as quotePlayerSigning does for a player.
 */
export function quoteStaffHire(team: TeamSaveData, players: PlayerSaveData[], contracts: ContractSaveData[], staff: StaffSaveData[], currentWeek: number, member: StaffSaveData, salary: number, duration: number, signOnFee: number, academyProspectCount = 0) {
    const cashAfterSigning = team.budget - Math.max(0, signOnFee)
    const projectedTeam = { ...team, budget: cashAfterSigning, staffIds: [...new Set([...(team.staffIds ?? []), member.id])] }
    const projectedStaff = [...staff.filter(s => s.id !== member.id), { ...member, salaryPerWeek: salary, contractEndWeek: currentWeek + duration }]
    const report = EconomyEngine.processWeeklyFinances(projectedTeam, players, contracts, projectedStaff, currentWeek + 1, academyProspectCount)
    return { cashAfterSigning, weeklyNet: report.net, runwayWeeks: cashRunway(cashAfterSigning, report.net) }
}

/**
 * Wage settlements a contract still pays from now (MARKET-10). The weekly
 * settlement for week w charges contracts with startWeek <= w < endWeek, and
 * this week's has already run, so a deal ending at endWeek pays for weeks
 * currentWeek + 1 .. endWeek - 1. Payroll, the deal panel and the staff hire
 * card all count with this.
 */
export function settlementsLeft(endWeek: number, currentWeek: number): number {
    return Math.max(0, Math.floor(endWeek) - Math.floor(currentWeek) - 1)
}
