import { Directive, EventEmitter, HostListener, Input, Output } from '@angular/core';

/** The handle is inside the panel, on its left or top edge. */
@Directive({
    selector: '[guideResize]',
    standalone: true,
    host: { '[style.touch-action]': '"none"', '[style.user-select]': '"none"' },
})
export class GuideResizeDirective {
    @Input() guideResize: 'side' | 'overlay' | 'guide-only' = 'side';
    @Output() guideSize = new EventEmitter<number>();
    private drag?: { id: number; edge: number; size: number };

    // Suppress the browser's fling gesture, which can consume the next tap.
    @HostListener('touchstart', ['$event'])
    preventScroll(event: TouchEvent) {
        if (event.cancelable) event.preventDefault();
    }

    @HostListener('pointerdown', ['$event'])
    start(event: PointerEvent) {
        if (!event.isPrimary || event.button !== 0) return;
        const handle = event.currentTarget as HTMLElement;
        const panel = handle.parentElement!;
        const side = this.guideResize === 'side';
        handle.setPointerCapture(event.pointerId);
        this.drag = {
            id: event.pointerId,
            edge: side ? event.clientX : event.clientY,
            size: side ? panel.offsetWidth : panel.offsetHeight,
        };
    }

    @HostListener('pointermove', ['$event'])
    move(event: PointerEvent) {
        if (!this.drag || event.pointerId !== this.drag.id) return;
        const edge = this.guideResize === 'side' ? event.clientX : event.clientY;
        this.guideSize.emit(this.drag.size + this.drag.edge - edge);
    }

    @HostListener('lostpointercapture')
    end() { this.drag = undefined; }
}
