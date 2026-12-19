/** Pointer long-press detector. Never calls preventDefault, so scrolling is untouched. */
export class LongPress {
    private timer: ReturnType<typeof setTimeout> | null = null;
    private x = 0;
    private y = 0;
    /** True once a press fired; the owner swallows the click that follows. */
    fired = false;

    constructor(private onLongPress: () => void, private delayMs = 500, private slop = 10) {}

    start(x: number, y: number): void {
        this.cancel();
        this.fired = false;
        this.x = x;
        this.y = y;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.fired = true;
            this.onLongPress();
        }, this.delayMs);
    }

    move(x: number, y: number): void {
        if (this.timer && Math.hypot(x - this.x, y - this.y) > this.slop) this.cancel();
    }

    cancel(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    /** Returns true (once) if the click that follows a long press should be ignored. */
    consumeClick(): boolean {
        const was = this.fired;
        this.fired = false;
        return was;
    }
}
