import { Capacitor } from '@capacitor/core';

// The native shell's origin serves bundled assets. It is not a Tuner server.
export function serverUrl(): string {
    if (typeof window === 'undefined') return '';
    const saved = localStorage.getItem('tuner_daemon_server_url');
    if (saved) return saved;
    if (Capacitor.getPlatform() === 'android') return '';
    if (Capacitor.getPlatform() === 'ios') return 'https://teevee.christopherrutherford.net';
    return location.origin.includes(':4200') ? 'http://localhost:3000' : location.origin;
}
