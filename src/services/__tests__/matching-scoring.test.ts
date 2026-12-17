import { calculateMatchScore, chooseMatch } from '../epg';

describe('calculateMatchScore', () => {
    it('should assign a high score for exact ID matches', () => {
        const ch = { name: 'HBO HD', tvg_id: 'hbo.us' };
        const candidate = { xmltv_id: 'hbo.us', name: 'HBO', lang: 'en' };
        const res = calculateMatchScore(ch, candidate, 'exact_id');
        expect(res.score).toBeGreaterThanOrEqual(0.9);
        expect(res.reason).toContain('Exact ID Match');
    });

    it('should apply country match boost for matching country tags', () => {
        const ch = { name: 'US: HBO HD', group_title: 'US Movies' };
        const candidate = { xmltv_id: 'HBO.us', name: 'HBO US', lang: 'en' };
        const res = calculateMatchScore(ch, candidate, 'exact_name');
        // Base score for exact_name is 0.8. Since country matches, it gets +0.25 = 1.05
        expect(res.score).toBeCloseTo(1.05);
        expect(res.reason).toContain('Country Match');
    });

    it('should apply country mismatch penalty for mismatching country tags', () => {
        const ch = { name: 'US: Sky Sports', group_title: 'US Sports' };
        const candidate = { xmltv_id: 'SkySports.uk', name: 'Sky Sports', lang: 'en' };
        const res = calculateMatchScore(ch, candidate, 'exact_name');
        // Base score for exact_name is 0.8. Since country mismatches (US vs UK), it gets -0.40 = 0.40
        expect(res.score).toBeCloseTo(0.40);
        expect(res.reason).toContain('Country Mismatch');
    });

    it('should calculate fuzzy match score based on fuse similarity', () => {
        const ch = { name: 'Discovery Channel' };
        const candidate = { xmltv_id: 'discovery', name: 'Discovery', lang: 'en' };
        const res = calculateMatchScore(ch, candidate, 'fuzzy', 0.20);
        // Base score for fuzzy is 0.75 * (1 - 0.20) = 0.60
        expect(res.score).toBeCloseTo(0.60);
        expect(res.reason).toContain('Fuzzy Name Match');
    });
});

it('leaves affiliate ties for review in either order and honors an exact ID', () => {
    const options = ['NY.us','LA.us'].map(xmltv_id => ({
        candidate: {xmltv_id}, score: 0.8, reason: 'Exact Name Match'
    }));
    const review = chooseMatch([...options], '');
    expect(review.match).toBeNull();
    expect(review.reason).toContain('NY.us');
    expect(review.reason).toContain('LA.us');
    expect(chooseMatch([...options].reverse(), '')).toEqual(review);
    expect(chooseMatch(options,'ny.us').match.xmltv_id).toBe('NY.us');
});

it('rejects conflicting east and west feeds', () => {
    const candidate = {xmltv_id: 'News.us', name: 'News West'};
    const scored = calculateMatchScore({name:'News East US'}, candidate, 'exact_name');
    expect(chooseMatch([{candidate,...scored}], '').match).toBeNull();
});

describe('station identity', () => {
    it.each([
        ['30A Music', '30AMusic.us@SD', 'KlanMusic.al@SD', 'Klan Music', 'fuzzy'],
        ['CBN News Channel', 'CBNNews.us@SD', 'FoxNewsChannel.us@SD', 'Fox News Channel', 'fuzzy'],
        ['ACTV', 'ACTV.us@SD', 'ACTV.be@SD', 'ACTV', 'exact_name'],
        ['ABC', 'ABC.us@EastHD', 'ABC.us@West', 'ABC', 'normalized_id'],
        ['Bloomberg', 'Bloomberg.us@LiveEvent', 'Bloomberg.us@US', 'Bloomberg', 'normalized_id']
    ])('does not silently redirect %s to a different feed', (name,tvg_id,xmltv_id,guideName,type) => {
        const candidate = {xmltv_id, name:guideName};
        const score = calculateMatchScore({name,tvg_id},candidate,type,0.1);
        expect(chooseMatch([{candidate,...score}],tvg_id.toLowerCase()).match).toBeNull();
    });

    it('keeps compatible feed variants', () => {
        const ch = {name:'AMC', tvg_id:'AMC.us@EastHD'};
        const candidate = {name:'AMC', xmltv_id:'AMC.us@East'};
        expect(calculateMatchScore(ch,candidate,'normalized_id').score).toBeGreaterThan(0.8);
    });
});

it('flags even an identical provider alias when canonical station IDs disagree', () => {
    const candidate = {xmltv_id:'DoraTV.us@US', name:'Peppa Pig'};
    const scored = calculateMatchScore({name:'Peppa Pig', tvg_id:'PeppaPig.us@SD'}, candidate, 'exact_name');
    const decision = chooseMatch([{candidate,...scored}], 'peppapig.us@sd');
    expect(decision.match).toBeNull();
    expect(decision.reason).toContain('Different station ID');
});

it('sends fuzzy matches without a playlist ID to review even with no competing candidate', () => {
    const candidate = {xmltv_id: 'SBSFood.au@Sydney', name: 'SBS Food'};
    const scored = calculateMatchScore({name: 'PBS Food'}, candidate, 'fuzzy', 0.14);
    const decision = chooseMatch([{candidate, ...scored}], '');
    expect(decision.match).toBeNull();
    expect(decision.reason).toContain('Review: SBSFood.au@Sydney');
});
