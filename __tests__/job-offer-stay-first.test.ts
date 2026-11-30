/**
 * FIXES-04: a job offer puts "Stay" first, and joining a club opens with that
 * club's board brief (the welcome moment), not only a partial-week report.
 */
import { createLaunchFixture } from '@/scripts/launch/fixtures'
import { JobOfferGenerator } from '@/engine/job-offer-generator'
import { SeededRNG } from '@/engine/rng'
import { jobOfferAnswerOrder } from '@/components/inbox/inbox-model'
import type { GameSave } from '@/engine/save-types'

function offer(save: GameSave, teamId = save.teams[1].id, id = 'fx_offer', extra: Record<string, unknown> = {}) {
    save.eventsLog.push({ id, type: 'JOB_OFFER', week: save.currentWeek, acknowledged: true, data: { originTeamId: save.playerTeamId, offeringTeamId: teamId, offeringTeamName: teamId, salaryOffer: 5000, deadlineWeek: save.currentWeek + 2, negotiationPatience: 2, negotiationAttempts: 0, ...extra } })
    return id
}

describe('FIXES-04: job offers', () => {
    test('the inbox lists Stay first while in a job, Join first between clubs', () => {
        expect(jobOfferAnswerOrder({ data: {} })).toEqual(['stay', 'negotiate', 'join'])
        expect(jobOfferAnswerOrder({ data: { afterDismissal: true } })).toEqual(['join', 'negotiate', 'stay'])
    })

    test('a generated offer stores Stay as its first choice; the offer rate is untouched', () => {
        const save = createLaunchFixture('first-week', 20)
        JobOfferGenerator.forceJobOffer(save, new SeededRNG(5))
        const ev = save.eventsLog.find(e => e.type === 'JOB_OFFER')!
        expect(ev.choices?.map(c => c.id)).toEqual(['DECLINE', 'ACCEPT'])
    })

    test('joining another club queues that club\'s board brief once', () => {
        const save = createLaunchFixture('first-week', 20)
        save.currentWeek = 20
        const newTeam = save.teams[1]
        save.seenMomentKeys = [`welcome:${save.saveId}`] // the career's own brief was seen at the start
        save.momentQueue = []
        const id = offer(save, newTeam.id)
        expect(JobOfferGenerator.acceptJobOffer(save, id).success).toBe(true)
        const welcome = (save.momentQueue ?? []).filter(m => m.kind === 'welcome')
        expect(welcome).toHaveLength(1)
        expect(welcome[0]).toMatchObject({ kind: 'welcome', teamId: newTeam.id, week: 20 })
        // The brief reads the new club's board objectives.
        expect(save.boardState?.teamId).toBe(newTeam.id)
        // The inbox welcome stays as before.
        expect(save.eventsLog.some(e => e.id === `job_transition_${id}`)).toBe(true)
    })

    test('a first job (unemployed start) leaves the brief to the store, as before', () => {
        const save = createLaunchFixture('first-week', 20)
        save.momentQueue = []
        const id = offer(save, save.teams[1].id, 'fx_first', { firstJob: true, afterDismissal: true, originTeamId: null, deadlineWeek: save.currentWeek + 52 })
        save.gameOverReason = 'UNEMPLOYED' as never
        expect(JobOfferGenerator.acceptJobOffer(save, id).success).toBe(true)
        expect((save.momentQueue ?? []).filter(m => m.kind === 'welcome')).toHaveLength(0)
    })
})
