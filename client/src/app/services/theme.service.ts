import { Palette, paletteTokens, validPalette } from './palette';
import { Injectable, Inject, PLATFORM_ID } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';

export interface Theme {
    key: string;
    name: string;
    primaryColor: string;
    bgColor: string;
    /** One line explaining what the theme is for, shown in the picker. */
    description?: string;
    palette?: Palette;
}

@Injectable({
    providedIn: 'root'
})
export class ThemeService {
    private isBrowser: boolean;
    private currentTheme = 'cinematic-noir';

    private custom: Palette = {accent:'#6ee7cc', complement:'#b69aff', mode:'dark'};
    private tokenNames: string[] = [];

    readonly themes: Theme[] = [
        { key: 'cinematic-noir', name: 'Cinematic Noir', description: 'Warm amber on near-black — the default', primaryColor: '#e8a854', bgColor: '#050505' },
        { key: 'daylight', name: 'Daylight', description: 'Warm paper and ink for bright rooms', primaryColor: '#955613', bgColor: '#f5efe5' },
        { key: 'high-contrast', name: 'High Contrast', description: 'Brighter borders and text for low vision', primaryColor: '#ffd23f', bgColor: '#000000' },
        { key: 'tuner-daemon', name: 'Tuner Daemon', description: 'Cyber-lime accents on deep navy', primaryColor: '#22c55e', bgColor: '#070a12' },
        { key: 'midnight-forest', name: 'Midnight Forest', description: 'Bioluminescent green and deep woodland', primaryColor: '#3cd070', bgColor: '#08100c' },
        {key:'lagoon', name:'Lagoon', primaryColor:'#58dece', bgColor:'#090b11', palette:{accent:'#58dece', complement:'#81a6ff', mode:'dark'}},
        {key:'ultraviolet', name:'Ultraviolet', primaryColor:'#c59aff', bgColor:'#090b11', palette:{accent:'#c59aff', complement:'#ff91ba', mode:'dark'}},
        {key:'blueprint', name:'Blueprint', primaryColor:'#1746ae', bgColor:'#f5f6fa', palette:{accent:'#1746ae', complement:'#007064', mode:'light'}},
    ];

    constructor(@Inject(PLATFORM_ID) platformId: Object) {
        this.isBrowser = isPlatformBrowser(platformId);
        this.loadAndApplyTheme();
    }

    getThemes(): Theme[] {
        return this.themes;
    }

    getCurrentThemeKey(): string {
        return this.currentTheme;
    }

    getCustom(): Palette { return {...this.custom}; }

    preview(palette: Palette): void {
        if (this.isBrowser && validPalette(palette)) this.applyTheme('custom', palette);
    }

    restore(): void {
        if (this.isBrowser) this.applyTheme(this.currentTheme);
    }

    setTheme(key: string, palette?: Palette): void {
        if (key === 'custom') {
            if (palette && !validPalette(palette)) return;
            if (palette) this.custom = {...palette};
        } else if (!this.themes.some(t => t.key === key)) return;

        this.currentTheme = key;
        if (!this.isBrowser) return;
        this.restore();
        try {
            if (key === 'custom') localStorage.setItem('tuner_daemon_palette', JSON.stringify(this.custom));
            localStorage.setItem('tuner_daemon_theme', key);
        } catch { /* Private browsing may only allow a session preview. */ }
    }

    private loadAndApplyTheme(): void {
        if (!this.isBrowser) return;
        try {
            const saved = localStorage.getItem('tuner_daemon_theme');
            if (saved && this.themes.some(t => t.key === saved)) this.currentTheme = saved;
            const palette = JSON.parse(localStorage.getItem('tuner_daemon_palette') || 'null');
            if (validPalette(palette)) {
                this.custom = palette;
                if (saved === 'custom') this.currentTheme = saved;
            }
        } catch { /* Keep the last valid preset. */ }
        this.restore();
    }

    private applyTheme(key: string, preview?: Palette): void {
        const body = document.body;
        const palette = preview || (key === 'custom' ? this.custom : this.themes.find(t => t.key === key)?.palette);
        this.themes.forEach(t => body.classList.remove('theme-' + t.key));
        body.classList.remove('theme-custom');
        this.tokenNames.forEach(name => body.style.removeProperty(name));
        this.tokenNames = [];
        if (key !== 'cinematic-noir') body.classList.add('theme-' + key);
        if (!palette) return;
        if (palette.mode === 'light') body.classList.add('theme-daylight');
        const tokens = paletteTokens(palette);
        this.tokenNames = Object.keys(tokens);
        for (const [name,value] of Object.entries(tokens)) body.style.setProperty(name,value);
    }
}
