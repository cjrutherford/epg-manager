export interface Palette {
    accent: string;
    complement: string;
    mode: 'light' | 'dark';
}

export const colorPattern = /^#[0-9a-f]{6}$/i;

export function validPalette(p: unknown): p is Palette {
    if (!p || typeof p !== 'object') return false;
    const {accent, complement, mode} = p as Palette;
    return typeof accent === 'string' && colorPattern.test(accent)
        && typeof complement === 'string' && colorPattern.test(complement)
        && (mode === 'dark' || mode === 'light');
}

function rgb(hex: string) {
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

function mix(hex: string, target: number, amount: number) {
    return '#' + rgb(hex).map(n => Math.round(n + (target - n) * amount).toString(16).padStart(2, '0')).join('');
}

function luminance(hex: string) {
    const [r,g,b] = rgb(hex).map(n => n / 255).map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
    return .2126 * r + .7152 * g + .0722 * b;
}

// Keep the original choices for editing. Shift only the rendered shades when
// the selected hue would disappear on surfaces or behind button labels.
export function readable(hex: string, mode: Palette['mode']) {
    const light = mode === 'light';
    for (let step = 0; step <= 100; step++) {
        const shade = mix(hex, light ? 0 : 255, step / 100);
        if (light ? luminance(shade) <= .115 : luminance(shade) >= .31) return shade;
    }
    return hex;
}

export function paletteTokens(p: Palette): Record<string,string> {
    const light = p.mode === 'light';
    const primary = readable(p.accent, p.mode);
    const secondary = readable(p.complement, p.mode);
    const a = rgb(primary).join(', ');
    const b = rgb(secondary).join(', ');
    const background = light ? '#f5f6fa' : '#090b11';
    const surface = light ? '255,255,255' : '17,20,29';
    return {
        '--color-primary': primary, '--color-primary-rgb': a,
        '--color-primary-light': readable(mix(primary, 255, .14), p.mode),
        '--color-primary-dark': readable(mix(primary, 0, .12), p.mode),
        '--color-primary-text': light ? '#ffffff' : '#060911',
        '--color-primary-dim': `rgba(${a},.13)`, '--color-primary-glow': `rgba(${a},.34)`,
        '--color-secondary': secondary, '--color-secondary-rgb': b,
        '--bg-deep': background, '--bg-void': background,
        '--bg-gradient': `radial-gradient(ellipse at 12% 0, rgba(${b},.09), transparent 55%), linear-gradient(${background},${background})`,
        '--bg-card': `linear-gradient(135deg,rgba(${a},.035),transparent 68%),rgb(${surface})`,
        '--bg-surface': `rgb(${surface})`, '--bg-surface-hover': `rgba(${a},.08)`,
        '--bg-glass': `rgba(${surface},.92)`, '--bg-glass-strong': `rgba(${surface},.98)`,
        '--bg-inset': `rgba(${surface},.66)`, '--bg-modal': `rgb(${surface})`,
        '--bg-input': background, '--bg-input-focus': `rgb(${surface})`, '--bg-table-head': background,
        '--text-primary': light ? '#151924' : '#f5f7ff',
        '--text-secondary': light ? '#414859' : '#b7bfd0',
        '--text-muted': light ? '#596174' : '#9da8bc',
        '--border-glass': `1px solid rgba(${a},.2)`, '--border-glow': `1px solid rgba(${a},.55)`,
        '--shadow-glow': `0 0 26px rgba(${a},.18)`
    };
}
