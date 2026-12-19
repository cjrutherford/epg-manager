import { LongPress } from '../long-press';

describe('LongPress', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('fires after the delay and swallows the next click once', () => {
        const fn = jest.fn();
        const lp = new LongPress(fn);
        lp.start(0, 0);
        jest.advanceTimersByTime(499);
        expect(fn).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(lp.consumeClick()).toBe(true);
        expect(lp.consumeClick()).toBe(false);
    });

    it('cancels when the pointer moves past the slop', () => {
        const fn = jest.fn();
        const lp = new LongPress(fn);
        lp.start(0, 0);
        lp.move(5, 5);
        lp.move(20, 0);
        jest.advanceTimersByTime(600);
        expect(fn).not.toHaveBeenCalled();
        expect(lp.consumeClick()).toBe(false);
    });

    it('cancels on release before the delay', () => {
        const fn = jest.fn();
        const lp = new LongPress(fn);
        lp.start(0, 0);
        lp.cancel();
        jest.advanceTimersByTime(600);
        expect(fn).not.toHaveBeenCalled();
    });
});
