"use client"

/**
 * Dressing-room slice (Phase 5.2): the managed club's captain and mentors.
 *
 *   - setCaptain — the manager's captain (null = the default, the highest
 *     leader stat on the roster). The captain, when he plays, spares the
 *     lineup part of a defeat's morale loss (engine/personality.ts).
 *   - assignMentor — a veteran (age ≥ MENTOR_MIN_AGE, Leader or
 *     Professional) mentors one player aged ≤ MENTEE_MAX_AGE: extra
 *     training gain through the weekly training processor.
 *   - endMentorship — ends a pairing.
 *   - talkToPlayer — a one-to-one talk (engine/player-talks.ts): praise,
 *     a push, a check-in or a starting-place promise.
 *
 * Only the managed club can be changed through these actions.
 */

import { liveText } from "@/lib/i18n"
import type { SliceCreator } from "@/store/types"
import { canBeMentored, canMentor } from "@/engine/personality"
import { holdTalk, talkBlock, type TalkBlock, type TalkKind, type TalkOutcome } from "@/engine/player-talks"

export interface DressingRoomActions {
    setCaptain: (playerId: string | null) => { success: boolean; message: string }
    assignMentor: (mentorId: string, menteeId: string) => { success: boolean; message: string }
    endMentorship: (menteeId: string) => void
    /** Holds the talk; `outcome` is how he took it, `block` why it could not happen. */
    talkToPlayer: (playerId: string, kind: TalkKind) => { success: boolean; outcome?: TalkOutcome; block?: TalkBlock | "NO_CLUB" }
}

export const createDressingRoomSlice: SliceCreator<DressingRoomActions> = (set, get) => ({
    setCaptain: (playerId) => {
        let outcome = { success: false, message: "No club to manage." }
        set((state) => {
            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team) return
            if (playerId === null) {
                if (team.dressingRoom) delete team.dressingRoom.captainId
                outcome = { success: true, message: "Captaincy goes to the highest leader stat." }
                return
            }
            const player = state.players.find(p => p.id === playerId)
            if (!player || player.isRetired || !team.rosterIds.includes(playerId)) {
                outcome = { success: false, message: "Only a player in your squad can be captain." }
                return
            }
            team.dressingRoom = { ...(team.dressingRoom ?? {}), captainId: playerId }
            outcome = { success: true, message: liveText({ key: "lv.captain", params: { name: player.nickname } }) }
        })
        return outcome
    },

    assignMentor: (mentorId, menteeId) => {
        let outcome = { success: false, message: "No club to manage." }
        set((state) => {
            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team) return
            const mentor = state.players.find(p => p.id === mentorId)
            const mentee = state.players.find(p => p.id === menteeId)
            if (!mentor || !mentee || mentorId === menteeId || !team.rosterIds.includes(mentorId) || !team.rosterIds.includes(menteeId)) {
                outcome = { success: false, message: "Both players must be in your squad." }
                return
            }
            if (!canMentor(mentor)) {
                outcome = { success: false, message: liveText({ key: "lv.mentorNo", params: { name: mentor.nickname } }) }
                return
            }
            if (!canBeMentored(mentee)) {
                outcome = { success: false, message: liveText({ key: "lv.menteeOld", params: { name: mentee.nickname } }) }
                return
            }
            const pairs = (team.dressingRoom?.mentorships ?? []).filter(m => m.mentorId !== mentorId && m.menteeId !== menteeId)
            pairs.push({ mentorId, menteeId, sinceWeek: state.currentWeek })
            team.dressingRoom = { ...(team.dressingRoom ?? {}), mentorships: pairs }
            outcome = { success: true, message: liveText({ key: "lv.mentoring", params: { mentor: mentor.nickname, mentee: mentee.nickname } }) }
        })
        if (outcome.success) get().addToast({ message: outcome.message, type: "info" })
        return outcome
    },

    endMentorship: (menteeId) => {
        set((state) => {
            const team = state.teams.find(t => t.id === state.playerTeamId)
            if (!team?.dressingRoom?.mentorships) return
            team.dressingRoom.mentorships = team.dressingRoom.mentorships.filter(m => m.menteeId !== menteeId)
        })
    },

    talkToPlayer: (playerId, kind) => {
        let result: ReturnType<DressingRoomActions["talkToPlayer"]> = { success: false, block: "NO_CLUB" }
        set((state) => {
            // Only a manager talks to his squad: not as a pro, not in a Draft Cup, not after the sack,
            // and not while the week is being computed (its commit would overwrite the talk).
            if (state.proCareer || state.draftCup || state.gameOverReason || state.isLoading) return
            const team = state.teams.find(t => t.id === state.playerTeamId)
            const player = state.players.find(p => p.id === playerId)
            if (!team || !player) return
            const block = talkBlock(player, kind, team.id, team.rosterIds, state.currentWeek)
            if (block) { result = { success: false, block }; return }
            result = { success: true, outcome: holdTalk(state as never, player, kind, team.id) }
        })
        return result
    },
})
