const mockExecute = jest.fn();

// Inline factory, matching the pattern used by the other service tests: a
// directly-imported __mocks__ module is a separate instance from the one jest
// injects, so its call history stays empty.
jest.mock('../../db', () => ({
  db: { execute: mockExecute },
  DB_DIR: '/tmp/test-data',
  getSetting: jest.fn(),
  setSetting: jest.fn(),
  initDb: jest.fn()
}));
// The grab itself is not under test here; the accounting is.
jest.mock('../grabber', () => ({
  grabSiteBatch: jest.fn().mockResolvedValue([]),
  recordChannelGrabResult: jest.fn().mockResolvedValue(false),
  cancelAllGrabProcesses: jest.fn()
}));
jest.mock('../metadata', () => ({
  enrichProgramsWithMetadata: jest.fn().mockResolvedValue({ enriched: 0 })
}));
jest.mock('../../events', () => ({
  emitLog: jest.fn(),
  emitProgress: jest.fn(),
  emitProgressComplete: jest.fn(),
  eventBus: { emit: jest.fn(), on: jest.fn(), off: jest.fn() }
}));

import { grabSiteBatch, recordChannelGrabResult } from '../grabber';
import { PipelineQueue } from '../pipeline';

/**
 * The grab denominator used to include every matched channel, whether or not a
 * grab-capable source covered it — so `grabsCompleted >= totalToGrab` could
 * never become true and the phase never rendered complete (R5). These lock the
 * accounting to what is actually queued.
 */
describe('grab accounting', () => {
  beforeEach(() => {
    mockExecute.mockReset();
    mockExecute.mockResolvedValue({ rows: [], rowsAffected: 0 });
  });

  /** One catalogue row per id that has a source. */
  const catalogRows = (ids: string[]) =>
    ids.map(id => ({ xmltv_id: id, site: 'example.com', site_id: `s-${id}`, lang: 'en' }));

  it('counts only ids a source actually covers', async () => {
    const queue = new PipelineQueue('2');
    mockExecute.mockResolvedValueOnce({ rows: catalogRows(['a', 'b']), rowsAffected: 0 });

    await queue.enqueueMatched(['a', 'b', 'c', 'd']);

    const stats = queue.getGrabStats();
    expect(stats.totalToGrab).toBe(2);
    expect(stats.noSource).toBe(2);
    expect(stats.noSourceIds.sort()).toEqual(['c', 'd']);
  });

  it('reports every id as unsourced when the catalogue is empty', async () => {
    const queue = new PipelineQueue('2');
    mockExecute.mockResolvedValueOnce({ rows: [], rowsAffected: 0 });

    await queue.enqueueMatched(['a', 'b']);

    expect(queue.getGrabStats().totalToGrab).toBe(0);
    expect(queue.getGrabStats().noSource).toBe(2);
  });

  it('counts a channel once even when several sources carry it', async () => {
    const queue = new PipelineQueue('2');
    mockExecute.mockResolvedValueOnce({
      rows: [
        { xmltv_id: 'a', site: 'best.com', site_id: '1', lang: 'en' },
        { xmltv_id: 'a', site: 'other.com', site_id: '2', lang: 'en' }
      ],
      rowsAffected: 0
    });

    await queue.enqueueMatched(['a']);

    expect(queue.getGrabStats().totalToGrab).toBe(1);
    expect(queue.getGrabStats().noSource).toBe(0);
  });

  it('ignores ids already queued, so the total is not double counted', async () => {
    const queue = new PipelineQueue('2');
    mockExecute.mockResolvedValueOnce({ rows: catalogRows(['a']), rowsAffected: 0 });
    await queue.enqueueMatched(['a']);

    // Same id again — filtered before it reaches the catalogue query
    await queue.enqueueMatched(['a']);

    expect(queue.getGrabStats().totalToGrab).toBe(1);
  });

  it('accumulates across successive batches', async () => {
    const queue = new PipelineQueue('2');
    mockExecute.mockResolvedValueOnce({ rows: catalogRows(['a']), rowsAffected: 0 });
    await queue.enqueueMatched(['a', 'x']);

    mockExecute.mockResolvedValueOnce({ rows: catalogRows(['b']), rowsAffected: 0 });
    await queue.enqueueMatched(['b', 'y']);

    const stats = queue.getGrabStats();
    expect(stats.totalToGrab).toBe(2);
    expect(stats.noSource).toBe(2);
    expect(stats.noSourceIds.sort()).toEqual(['x', 'y']);
  });

  it('leaves the total reachable — completed can equal it', async () => {
    const queue = new PipelineQueue('2');
    mockExecute.mockResolvedValueOnce({ rows: catalogRows(['a', 'b']), rowsAffected: 0 });
    await queue.enqueueMatched(['a', 'b', 'unsourced']);

    const stats = queue.getGrabStats();
    // Before the fix this was 3, which grabsCompleted could never reach.
    expect(stats.totalToGrab).toBe(2);
    expect(stats.totalToGrab).toBeLessThan(3);
  });
});

describe('guide recovery', () => {
  const sites = ['primary', 'primary', 'backup'].map(site => ({
    xmltv_id: 'a', site, site_id: site, lang: 'en'
  }));
  beforeEach(() => {
    jest.clearAllMocks();
    mockExecute.mockReset().mockResolvedValue({rows: []});
    mockExecute.mockResolvedValueOnce({rows: sites});
  });

  it.each(['empty', 'throw', 'partial'])('recovers from %s and records only one outcome', async mode => {
    const grab = grabSiteBatch as jest.Mock;
    if (mode === 'throw') grab.mockRejectedValueOnce(new Error('timeout'));
    else grab.mockResolvedValueOnce([{xmltvId:'a', success: mode === 'partial', missingDates: ['2026-12-16']}]);
    grab.mockResolvedValueOnce([{xmltvId:'a', success:true, programCount: 9}]);
    const queue = new PipelineQueue('2', false, true);
    await queue.enqueueMatched(['a','a']);
    await queue.setMatchingComplete(1,1);
    await queue.waitForCompletion();
    expect(grab.mock.calls.map(c => c[0])).toEqual(['primary','backup']);
    if (mode === 'partial') expect(grab.mock.calls[1][1][0].dates).toEqual(['2026-12-16']);
    expect(queue.getGrabStats()).toMatchObject({successful:1,failed:0,completed:1,attempts:2,programs:9});
    expect(recordChannelGrabResult).toHaveBeenCalledTimes(1);
    expect(recordChannelGrabResult).toHaveBeenCalledWith('a',true);
  });

  it('exhausts distinct sites once and records one failure', async () => {
    const queue = new PipelineQueue('2', false, true);
    await queue.enqueueMatched(['a']);
    await queue.setMatchingComplete(1,1);
    await queue.waitForCompletion();
    expect(queue.getGrabStats()).toMatchObject({completed:1,failed:1,attempts:2});
    expect(recordChannelGrabResult).toHaveBeenCalledTimes(1);
    expect(recordChannelGrabResult).toHaveBeenCalledWith('a',false);
  });

  it('does not retry after cancellation', async () => {
    const queue = new PipelineQueue('2', false, true);
    (grabSiteBatch as jest.Mock).mockImplementationOnce(async () => { queue.cancel(); return []; });
    await queue.enqueueMatched(['a']);
    await queue.waitForCompletion();
    expect(grabSiteBatch).toHaveBeenCalledTimes(1);
    expect(recordChannelGrabResult).not.toHaveBeenCalled();
  });
});

it('prefers the local market, keeps alternate feed IDs on one site and avoids cooling sites', async () => {
  jest.clearAllMocks();
  const row = (site:string, site_id:string) => ({site,site_id,xmltv_id:'news.us@SD'});
  mockExecute.mockReset().mockResolvedValue({rows:[]}).mockResolvedValueOnce({rows:[
    {...row('offline','a'), failure_count:3,last_attempt:Date.now()},
    row('guide','Plex/ca#1'),row('guide','Plex/us#2'),row('guide','Plex/us#2')
  ]});
  const grab = grabSiteBatch as jest.Mock;
  grab.mockResolvedValueOnce([]).mockResolvedValueOnce([{xmltvId:'news.us@SD', success:true}]);
  const queue = new PipelineQueue('1',false,true);
  await queue.enqueueMatched(['news.us@SD']);
  await queue.setMatchingComplete(1,1);
  await queue.waitForCompletion();
  expect(grab.mock.calls.map(c=>c[1][0].site_id)).toEqual(['Plex/us#2','Plex/ca#1']);
  expect(queue.getGrabStats()).toMatchObject({completed:1,successful:1,attempts:2});
});
