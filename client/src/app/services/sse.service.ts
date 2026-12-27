import { AuthService } from './auth.service';
import { readProgressStream } from './progress-stream';
import { Injectable, NgZone } from '@angular/core';
import { Subject, Observable, BehaviorSubject } from 'rxjs';

export interface SseLogEvent {
    message: string;
    level: string;
}

export interface SseProgressEvent {
    phase: string;
    message: string;
    current: number;
    total: number;
    label?: string;
    completed?: boolean;
}

export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

@Injectable({ providedIn: 'root' })
export class SseService {
    private connection: AbortController | null = null;
    private logs$ = new Subject<SseLogEvent>();
    private progress$ = new Subject<SseProgressEvent>();
    private report$ = new Subject<any>();
    private connectionStatus$ = new BehaviorSubject<ConnectionStatus>('disconnected');
    private reconnectAttempt = 0;
    private reconnectTimer: any = null;

    constructor(private zone: NgZone, private auth: AuthService) { }

    get logEvents(): Observable<SseLogEvent> { return this.logs$.asObservable(); }
    get progressEvents(): Observable<SseProgressEvent> { return this.progress$.asObservable(); }
    get reportEvents(): Observable<any> { return this.report$.asObservable(); }
    get status(): Observable<ConnectionStatus> { return this.connectionStatus$.asObservable(); }

    connect(): void {
        if (this.connection || this.reconnectTimer) return;
        const token = this.auth.getToken();
        if (!token) return;
        const controller = new AbortController();
        this.connection = controller;
        this.zone.runOutsideAngular(() => {
            const reconnect = () => {
                if (this.connection !== controller) return;
                this.connection = null;
                this.zone.run(() => this.connectionStatus$.next('reconnecting'));
                const delay = Math.min(30000, 1000 * 2 ** Math.min(++this.reconnectAttempt, 5) + Math.random() * 500);
                this.reconnectTimer = setTimeout(() => {
                    this.reconnectTimer = null;
                    this.connect();
                }, delay);
            };
            readProgressStream(token, controller.signal, () => {
                if (this.connection !== controller) return;
                this.reconnectAttempt = 0;
                this.zone.run(() => this.connectionStatus$.next('connected'));
            }, (event, data) => {
                if (this.connection !== controller) return;
                this.zone.run(() => {
                    if (event === 'log') this.logs$.next({ message: data.message ?? '', level: data.level ?? data.type ?? 'info' });
                    if (event === 'progress') this.progress$.next(data);
                    if (event === 'report') this.report$.next(data);
                });
            }).then(reconnect, reconnect);
        });
    }

    disconnect(): void {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.connection?.abort();
        this.connection = null;
        this.connectionStatus$.next('disconnected');
    }
}
