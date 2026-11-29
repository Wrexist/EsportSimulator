import type { GameSave, TeamSaveData } from './save-types'

export const CLUB_MANAGEMENT_KEYS = [
    'academyPlayers', 'academyMatchHistory', 'academyRoster', 'academyTrainingSchedule',
    'academyWeeklyReports', 'academyScoutingMissions', 'academyPendingProspects',
    'scoutedPlayers', 'activeScoutingMission', 'watchlistedPlayerIds', 'sponsorOffers',
    'declinedSponsorOfferIds', 'boardState',
] as const
export type ClubManagementState = Pick<GameSave, typeof CLUB_MANAGEMENT_KEYS[number]>

/** Club-owned plans and reports stay with the club when the manager changes jobs. */
export function switchClubManagement(save: GameSave, oldTeam: TeamSaveData | undefined, newTeam: TeamSaveData): void {
    const archived = Object.fromEntries(CLUB_MANAGEMENT_KEYS.map(key => [key, save[key]])) as ClubManagementState
    if (oldTeam) oldTeam.managementState = archived
    // The career's difficulty belongs to the manager, not the club he leaves.
    if (oldTeam?.difficultySettings && oldTeam !== newTeam) {
        newTeam.difficultySettings = oldTeam.difficultySettings
        delete oldTeam.difficultySettings
    }
    const incoming = newTeam.managementState
    const empty: ClubManagementState = {
        academyPlayers: [], academyMatchHistory: [], academyRoster: {}, academyTrainingSchedule: {},
        academyWeeklyReports: [], academyScoutingMissions: [], academyPendingProspects: [],
        scoutedPlayers: [], activeScoutingMission: undefined, watchlistedPlayerIds: [],
        sponsorOffers: [], declinedSponsorOfferIds: [], boardState: undefined,
    }
    Object.assign(save, empty, incoming)
    delete newTeam.managementState
    // Retirements can happen while another club is managed; do not resurrect enrollment.
    save.academyPlayers = save.academyPlayers.filter(p => save.players.some(player => player.id === p.playerId && !player.isRetired))
    const enrolled = new Set(save.academyPlayers.map(p => p.id))
    for (const role of Object.keys(save.academyRoster)) if (!enrolled.has(save.academyRoster[role] || '')) save.academyRoster[role] = null
    save.playerTeamId = newTeam.id
    save.pendingCelebration = null
    save.pendingLegendPick = null
    // Club goals stay with the career; the first check at the new club is silent
    // (engine/club-goals.ts), so taking a strong club pays no burst of XP.
    if (save.clubGoals && oldTeam !== newTeam) save.clubGoals = { ...save.clubGoals, rebase: true }
}
