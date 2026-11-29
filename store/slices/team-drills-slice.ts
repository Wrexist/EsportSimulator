"use client"

/**
 * Team drills slice.
 *
 * Single action: runTeamDrill. Spends one weekly training slot to give
 * every active roster player:
 *   - Fatigue cost (catalog cost, −20% with `player_fit_2` Iron Lung talent)
 *   - Flat 50 XP (with level-up handling and 1 talent point per level)
 *   - Per-stat gains from the drill catalog (drill terminology mapped to
 *     player stat keys: agility→reaction, focus→stressResistance,
 *     entry/accuracy→rifle, mechanics→skill), scaled like weekly training
 *     (engine/drill-gains.ts, SQUAD-01) and capped at potential
 *   - Weapon mastery XP for weapon-themed drills (rifle/awp/smg/pistol),
 *     nothing once the weapon is mastered (SQUAD-02)
 *
 * Refuses to fire when the team is at its weekly training cap, any
 * roster player is exhausted (fatigue ≥ 90), or the drill raises morale and
 * this week's morale drill has already run (owner decision B6, SQUAD-67).
 *
 * Copied from the live game-store implementation. Uses the indexed
 * lookups + nextDeterministicId helper.
 */

import { liveText } from "@/lib/i18n"
import type { SliceCreator } from "@/store/types"
import { WeaponMasteryManager, getMasteryLevel, type WeaponType } from "@/engine/weapon-mastery-system"
import { drillClubFactors, drillGainsForPlayer, isMoraleDrill, moraleDrillUsed } from "@/engine/drill-gains"
import drillCatalog from "@/data/drills.json"
import { nextDeterministicId } from "@/store/utils/helpers"

const DRILL_XP_GAIN = 50
/**
 * Weapon mastery XP a free team drill adds per player (SQUAD-02). A paid
 * weapon drill (WEAPON_DRILLS, $3,000-8,000) adds 40-75 XP to one player;
 * the free team drill used to add 50 to all five, so the paid one never paid.
 */
export const TEAM_DRILL_MASTERY_XP = 10
const EXHAUSTION_THRESHOLD = 90
const DEFAULT_MAX_TRAINING_SLOTS = 10
const DEFAULT_XP_TO_NEXT_LEVEL = 1000
const IRON_LUNG_TALENT_ID = "player_fit_2"
const IRON_LUNG_FATIGUE_REDUCTION = 0.8

const WEAPON_STAT_NAMES = new Set(["RIFLE", "AWP", "SMG", "PISTOL"])

export interface TeamDrillsActions {
    runTeamDrill: (
        drillId: string,
        gains: Array<{ stat: string; amount: number }>,
        cost: number,
    ) => { success: boolean; message: string }
}

export const createTeamDrillsSlice: SliceCreator<TeamDrillsActions> = (set) => ({
    runTeamDrill: (drillId, _legacyGains, _legacyCost) => {
        const drill = drillCatalog.find(item => item.id === drillId)
        if (!drill) return { success: false, message: "Unknown training drill" }
        const gains = drill.rewards.map(reward => ({ stat: reward.stat, amount: reward.value }))
        const cost = drill.fatigueCost
        let result = { success: false, message: "Unknown error" }
        set((state) => {
            if (!state.playerTeamId) {
                result = { success: false, message: "No team selected" }
                return
            }

            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team) {
                result = { success: false, message: "Team not found" }
                return
            }

            if (state.activeMatchId) { result = { success: false, message: "Finish the active match before training" }; return }
            if (!Number.isFinite(cost) || cost < -100 || cost > 100 || gains.some(g => !Number.isFinite(g.amount) || g.amount < 0 || g.amount > 100)) {
                result = { success: false, message: "Invalid drill effects" }; return
            }
            // Weekly slot cap.
            if ((team.trainingSlotsUsed || 0) >= (team.maxTrainingSlots || DEFAULT_MAX_TRAINING_SLOTS)) {
                result = { success: false, message: "Weekly training limit reached!" }
                return
            }

            if (isMoraleDrill(drill) && moraleDrillUsed(team, state.currentWeek)) {
                result = { success: false, message: liveText({ key: "tr.block.moraleWeek" }) }
                return
            }

            // Exhaustion guard — block drill if any active player is gassed.
            const roster = state.players.filter(p => team.rosterIds.includes(p.id) && !p.isRetired && !team.activeRoleTraining?.some(t => t.playerId === p.id))
            if (!roster.length) { result = { success: false, message: "No available squad players for this drill" }; return }
            const exhaustedPlayer = roster.find(p => (p.fatigue || 0) >= EXHAUSTION_THRESHOLD)
            if (exhaustedPlayer && cost > 0) {
                result = { success: false, message: liveText({ key: "lv.tooTired", params: { name: exhaustedPlayer.nickname } }) }
                return
            }

            // Apply fatigue + XP + stat gains to every active roster player.
            const ctx = { team, staff: state.staff || [], currentWeek: state.currentWeek, lookup: (id: string) => state.players.find(x => x.id === id) }
            const club = drillClubFactors(team, ctx.staff, ctx.currentWeek)
            roster.forEach(p => {
                // Iron Lung talent reduces fatigue by 20% (rounded up).
                let fatigueHit = cost
                if (fatigueHit > 0 && p.unlockedTalentIds && p.unlockedTalentIds.includes(IRON_LUNG_TALENT_ID)) {
                    fatigueHit = Math.ceil(fatigueHit * IRON_LUNG_FATIGUE_REDUCTION)
                }
                p.fatigue = Math.max(0, Math.min(100, (p.fatigue || 0) + fatigueHit))

                // Flat XP.
                p.xp = (p.xp || 0) + DRILL_XP_GAIN

                // Level-up if XP cap reached. xpToNextLevel grows 1.5× per level.
                if (p.xp >= (p.xpToNextLevel || DEFAULT_XP_TO_NEXT_LEVEL)) {
                    p.xp -= (p.xpToNextLevel || DEFAULT_XP_TO_NEXT_LEVEL)
                    p.level = (p.level || 1) + 1
                    p.talentPoints = (p.talentPoints || 0) + 1
                    p.xpToNextLevel = Math.floor((p.xpToNextLevel || DEFAULT_XP_TO_NEXT_LEVEL) * 1.5)

                    state.eventsLog.push({
                        id: nextDeterministicId(state, "lvl_up", p.id),
                        type: "PLAYER_LEVEL_UP",
                        week: state.currentWeek,
                        acknowledged: false,
                        data: { playerId: p.id, playerName: p.nickname, newLevel: p.level, message: liveText({ key: "lv.levelUp", params: { name: p.nickname, level: p.level } }) },
                    })
                }

                // Per-stat gains, scaled like weekly training and capped at
                // potential (G3; a stat already above it is held, never
                // reduced). Computed from the player before this drill.
                drillGainsForPlayer(p, drill.rewards, ctx, club).forEach(gain => {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    ;(p as any)[gain.stat] += gain.amount
                })
            })

            // Consume the training slot.
            team.trainingSlotsUsed = (team.trainingSlotsUsed || 0) + 1
            if (isMoraleDrill(drill)) team.moraleDrillWeek = state.currentWeek

            // Weapon-mastery XP for weapon-themed drills; Master is the last
            // level, so a mastered weapon gains nothing (SQUAD-02).
            roster.forEach(p => {
                gains.forEach(g => {
                    const stat = g.stat.toUpperCase()
                    if (!WEAPON_STAT_NAMES.has(stat)) return
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    const currentMastery = WeaponMasteryManager.getPlayerMastery(p as any)
                    const currentXP = currentMastery[stat as WeaponType] || 0
                    if (getMasteryLevel(currentXP) === "MASTER") return
                    const newXP = currentXP + TEAM_DRILL_MASTERY_XP

                    if (!p.weaponMastery) p.weaponMastery = {}
                    // weaponMastery accepts both number and object shapes.
                    p.weaponMastery[stat] = newXP
                })
            })

            result = { success: true, message: liveText({ key: "lv.drillDone", params: { drill: { key: `tr.drill.${drillId}` }, xp: DRILL_XP_GAIN } }) }
        })
        return result
    },
})
