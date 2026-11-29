/**
 * FIXES-06: the career's first tournament draw keeps its own inbox row instead
 * of folding into the round-up (engine/first-tournament-draw.ts, lib/inbox-digest.ts).
 */
import { FIRST_DRAW_ONCE_ID, markFirstTournamentDraw } from '@/engine/first-tournament-draw'
import { foldWeeklyDigest, isDigestible } from '@/lib/inbox-digest'
import { compactPersistentState } from '@/engine/processors/save-compactor'
import { createLaunchFixture } from '@/scripts/launch/fixtures'
import { tRef } from '@/lib/i18n'
import type { GameEventSaveData, GameSave } from '@/engine/save-types'

const reminder = (id: string, week = 2): GameEventSaveData => ({
    id, type: 'TOURNAMENT', week, acknowledged: false,
    data: { title: 'Match day!', titleRef: { key: 'evn.matchDay.t' }, message: 'Your team faces 3DMaxx (world #13) on Fri in Open, Round of 16. Good luck!' },
})
const saveOf = (over: Partial<GameSave> = {}) => ({ playerTeamId: 'me', acknowledgedEventIds: [], completedMatches: [], draftCup: undefined, ...over }) as unknown as GameSave
const facts = { opponent: '3DMaxx', rank: 13, when: { key: 'evn.when.week' } }

describe('FIXES-06: first tournament draw', () => {
    test('the first reminder gets a short title naming the opponent and stays out of the round-up', () => {
        const save = saveOf()
        const first = reminder('upcoming_match_t1_m1_2')
        expect(markFirstTournamentDraw(save, first, facts)).toBe(true)
        expect(tRef(first.data.titleRef as never)).toBe('First tournament draw: 3DMaxx (world #13) this week')
        expect(first.data.title).toBe('First tournament draw: 3DMaxx (world #13) this week')
        expect(first.data.message).toContain('Good luck')
        expect(isDigestible(first)).toBe(false)
        expect(save.acknowledgedEventIds).toContain(FIRST_DRAW_ONCE_ID)

        // The next one is a normal reminder and folds as before.
        const second = reminder('upcoming_match_t1_m2_3', 3)
        expect(markFirstTournamentDraw(save, second, facts)).toBe(false)
        expect(isDigestible(second)).toBe(true)

        const state = { currentWeek: 3, eventsLog: [first, second], acknowledgedEventIds: save.acknowledgedEventIds }
        expect(foldWeeklyDigest(state)).toBe(1)
        expect(first.acknowledged).toBe(false)
        expect(second.acknowledged).toBe(true)
    })

    test('without a world rank the title leaves it out', () => {
        const ev = reminder('upcoming_match_x_2')
        markFirstTournamentDraw(saveOf(), ev, { ...facts, rank: undefined })
        expect(tRef(ev.data.titleRef as never)).toBe('First tournament draw: 3DMaxx this week')
    })

    test('never in a cup run, never after a tournament match was played, never for other events', () => {
        const cup = reminder('upcoming_match_dc_2')
        expect(markFirstTournamentDraw(saveOf({ draftCup: { weekly: false } as never }), cup, facts)).toBe(false)
        expect(isDigestible(cup)).toBe(true)

        const older = saveOf({ completedMatches: [{ id: 'm0', homeTeamId: 'me', awayTeamId: 'x', tournamentId: 't0', week: 1 }] as never })
        const late = reminder('upcoming_match_t9_2')
        expect(markFirstTournamentDraw(older, late, facts)).toBe(false)
        expect(isDigestible(late)).toBe(true)
        // ...and it is spent, so it never fires later either.
        expect(older.acknowledgedEventIds).toContain(FIRST_DRAW_ONCE_ID)

        // A league match or a scrim played before does not count as a tournament.
        const leagueOnly = saveOf({ completedMatches: [{ id: 'league_s1_m1', homeTeamId: 'me', awayTeamId: 'x', tournamentId: 'div', week: 1 }, { id: 's1', homeTeamId: 'me', awayTeamId: 'x', tournamentId: 't', isScrim: true, week: 1 }] as never })
        expect(markFirstTournamentDraw(leagueOnly, reminder('upcoming_match_t1_2'), facts)).toBe(true)

        expect(markFirstTournamentDraw(saveOf(), { ...reminder('tourney_start_t1'), id: 'tourney_start_t1' }, facts)).toBe(false)
    })

    test('the once id survives the save compactor', () => {
        const save = createLaunchFixture('first-week', 7)
        save.acknowledgedEventIds = [FIRST_DRAW_ONCE_ID, 'gone_event']
        compactPersistentState(save)
        expect(save.acknowledgedEventIds).toEqual([FIRST_DRAW_ONCE_ID])
    })
})
