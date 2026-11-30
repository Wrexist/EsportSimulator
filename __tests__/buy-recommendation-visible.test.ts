/**
 * FIXES-01 (first hours playthrough, shot 048_stuck): the decision card said
 * "Recommended: Full buy" while Full buy had no button, because a call that
 * buys the same as a cheaper one is folded into a note. The recommended call
 * now always keeps its column.
 */
import { simulationEngineV2 } from '@/engine/match-simulation'
import { createLegacySeriesState, playLegacyRound, type LegacySeriesContext } from '@/engine/match/legacy-series'
import { keepRecommendedVisible, previewDecision, type BuyPreviewOption } from '@/lib/live-match-decision'
import type { Match, Player, Team } from '@/types'
import { MapId } from '@/types/enums'

const ROLES = ['AWPER', 'IGL', 'ENTRY_FRAGGER', 'SUPPORT', 'RIFLER']
function player(id: string, role: string, skill: number): Player {
    return {
        id, name: id, nickname: id, age: 22, nationality: 'X', portraitPath: '', role, tier: 'PRO',
        skill, awp: skill, rifle: skill, pistol: skill, grenades: skill, creativity: skill, clutch: skill, tactic: skill,
        entry: skill, trading: skill, leader: skill, teamwork: skill, morale: 70, amicability: 50, productivity: 50,
        stressResistance: 60, loyalty: 50, reaction: skill, eyesight: skill, health: 100, strength: 50, endurance: 50,
        form: 70, fatigue: 0, potential: skill, energy: 100, maxEnergy: 100, matchesPlayed: 0, roundsPlayed: 0,
        avgRating: 1, clutchSuccessRate: 0,
        contract: { playerId: id, salaryPerWeek: 0, startWeek: 0, endWeek: 52, buyout: 0 }, traits: [], perks: [],
    } as unknown as Player
}
const team = (id: string, players: Player[], playstyle: string): Team =>
    ({ id, name: id, tier: 'PRO', roster: players.map(p => p.id), staff: [], equipment: [], playstyle } as unknown as Team)

function seriesCtx(map: MapId, seed: number): LegacySeriesContext {
    const hp = ROLES.map((r, i) => player(`H${i}`, r, 70 + (seed % 5))), ap = ROLES.map((r, i) => player(`A${i}`, r, 68 + (seed % 7)))
    const match = { id: `rec_${seed}_${map}`, engineVersion: 'script-v1', homeTeamId: 'HOME', awayTeamId: 'AWAY', format: 'BO1', seed, date: new Date(0), mapVeto: [], vetoComplete: true, maps: [map], mapResults: [], roundHistory: [] } as unknown as Match
    return simulationEngineV2.createSeriesContext(match, team('HOME', hp, 'aggressive'), team('AWAY', ap, 'structured'), hp, ap, {}, {}, [map], undefined, 'HOME')
}

const opt = (id: BuyPreviewOption['id'], extra: Partial<BuyPreviewOption> = {}): BuyPreviewOption => ({ id, players: [], total: 0, ...extra })

describe('FIXES-01: the recommended buy always has a button', () => {
    it('swaps a folded recommended call with the cheaper call it duplicates', () => {
        const options = [opt('ECO'), opt('FORCE'), opt('SEMIBUY', { total: 3300 }), opt('FULL', { total: 3300, sameAs: 'SEMIBUY' }), opt('DOUBLE AWP', { total: 3300, sameAs: 'SEMIBUY' })]
        keepRecommendedVisible(options, 'FULL')
        const byId = Object.fromEntries(options.map(o => [o.id, o]))
        expect(byId.FULL.sameAs).toBeUndefined()
        expect(byId.SEMIBUY.sameAs).toBe('FULL')
        expect(byId['DOUBLE AWP'].sameAs).toBe('FULL')
        // The note names a call that has a button.
        for (const o of options) if (o.sameAs) expect(options.find(c => c.id === o.sameAs)?.sameAs).toBeUndefined()
    })

    it('repoints a "buys less than" note at the column that stays', () => {
        const options = [opt('ECO'), opt('FORCE', { total: 1700 }), opt('SEMIBUY', { total: 1700, sameAs: 'FORCE' }), opt('FULL', { total: 1200, buysLessThan: 'SEMIBUY' })]
        keepRecommendedVisible(options, 'SEMIBUY')
        expect(options[2].sameAs).toBeUndefined()
        expect(options[1].sameAs).toBe('SEMIBUY')
        expect(options[3].buysLessThan).toBe('SEMIBUY')
    })

    it('leaves the options alone when the recommended call already has a button', () => {
        const options = [opt('ECO'), opt('FORCE'), opt('SEMIBUY'), opt('FULL', { sameAs: 'SEMIBUY' })]
        keepRecommendedVisible(options, 'ECO')
        expect(options[3].sameAs).toBe('SEMIBUY')
        expect(options[2].sameAs).toBeUndefined()
    })

    it('in real matches the recommended call is never folded into a note', () => {
        let previews = 0, foldedBefore = 0
        for (const map of [MapId.MIRAGE, MapId.INFERNO, MapId.NUKE]) {
            for (const seed of [3, 7, 11, 19]) {
                const ctx = seriesCtx(map, seed)
                let state = createLegacySeriesState(ctx)
                while (!state.finished) {
                    const preview = previewDecision(ctx, state.sim)
                    if (preview) {
                        previews++
                        const rec = preview.options.find(o => o.id === preview.auto)
                        expect(rec).toBeDefined()
                        expect(rec!.sameAs).toBeUndefined()
                        // Every note names a call that has a button.
                        for (const o of preview.options) {
                            if (o.sameAs) expect(preview.options.find(c => c.id === o.sameAs)?.sameAs).toBeUndefined()
                            if (o.sameAs === rec!.id && preview.options.indexOf(o) < preview.options.indexOf(rec!)) foldedBefore++
                        }
                    }
                    state = playLegacyRound(ctx, state).state
                }
            }
        }
        expect(previews).toBeGreaterThan(100)
        // The case from the playthrough (a dearer recommended call that buys what a cheaper one buys) happens.
        expect(foldedBefore).toBeGreaterThan(0)
    })
})
