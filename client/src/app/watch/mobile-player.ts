import { registerPlugin } from '@capacitor/core';

export const mobilePlayer = registerPlugin<{
    openSignIn(options: {url: string}): Promise<void>;
    play(options: {url: string; live: boolean; muted: boolean; session?: string; origin?: string}): Promise<void>;
    bounds(options: {x: number; y: number; width: number; height: number; viewport: number; hidden: boolean}): Promise<void>;
    control(options: {action: 'mute' | 'pause' | 'resume' | 'fullscreen' | 'stop'; muted?: boolean}): Promise<void>;
    enter(): Promise<void>;
}>('MiniPlayer');
