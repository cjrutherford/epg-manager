import { AfterViewInit, Component, ElementRef, EventEmitter, OnDestroy, Output, ViewChild } from '@angular/core';
import { LucideAngularModule } from 'lucide-angular';
import { ThemeService } from '../services/theme.service';
import { colorPattern, Palette, readable, validPalette } from '../services/palette';

@Component({
    selector: 'app-theme-menu',
    standalone: true,
    imports: [LucideAngularModule],
    templateUrl: './theme-menu.component.html',
    styleUrl: './theme-menu.component.css'
})
export class ThemeMenuComponent implements AfterViewInit, OnDestroy {
    @Output() selected = new EventEmitter<string>();
    @Output() closed = new EventEmitter<void>();
    @ViewChild('panel') panel!: ElementRef<HTMLDialogElement>;
    readonly fields = ['accent', 'complement'] as const;
    readonly modes = ['dark','light'] as const;
    readonly swatches = ['#ff9766','#ffcf55','#a4e66d','#46dcb6','#60caff','#8497ff','#c397ff','#ff85b2'];
    field: 'accent' | 'complement' = 'accent';
    draft: Palette;
    private previewing = false;
    readonly valid = validPalette;
    readonly pattern = colorPattern;

    constructor(public themes: ThemeService) {
        this.draft = themes.getCustom();
    }

    ngAfterViewInit() { this.panel.nativeElement.showModal(); }
    ngOnDestroy() {
        if (this.previewing) this.themes.restore();
        this.panel.nativeElement.close();
    }

    get adjusted() {
        return validPalette(this.draft) && this.fields.some(k => readable(this.draft[k], this.draft.mode) !== this.draft[k].toLowerCase());
    }

    update(change: Partial<Palette>) {
        this.draft = {...this.draft, ...change};
        if (validPalette(this.draft)) {
            this.previewing = true;
            this.themes.preview(this.draft);
        }
    }

    color(field: 'accent' | 'complement', value: string) {
        this.field = field;
        this.update({[field]: value});
    }

    choose(key: string) {
        if (key === 'custom' && !validPalette(this.draft)) return;
        this.previewing = false;
        this.themes.setTheme(key, this.draft);
        this.panel.nativeElement.close();
        this.selected.emit(key);
    }

    cancel() {
        this.panel.nativeElement.close();
        this.closed.emit();
    }
}
