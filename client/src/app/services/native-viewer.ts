import { Capacitor } from '@capacitor/core';
import { serverUrl } from './server-url';

export const nativeViewer = () => Capacitor.getPlatform() === 'android';
const key = (origin: string) => 'td_viewer:' + origin;

export function viewerToken(origin = serverUrl()): string {
    if (!nativeViewer() || !origin) return '';
    try {
        const saved = JSON.parse(localStorage.getItem(key(origin)) || 'null');
        if (saved && saved.expires > Date.now()) return saved.token || '';
        localStorage.removeItem(key(origin));
    } catch { localStorage.removeItem(key(origin)); }
    return '';
}

export function saveViewerToken(token: string, expires: number, origin: string) {
    if (!nativeViewer() || origin !== serverUrl() || !token || expires <= Date.now()) throw new Error('Sign-in expired');
    localStorage.setItem(key(origin), JSON.stringify({ token, expires }));
}

export function clearViewerToken() {
    localStorage.removeItem(key(serverUrl()));
}
