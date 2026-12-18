import { HttpClient } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ToastService } from './toast.service';

export interface Position {
    revision: string;
    server: string;
    editedAt: number;
    seconds: number;
}
interface Entry {
    item: string;
    value: { title: string; at?: number; active?: boolean; seconds?: number; choices?: Position[] };
}
@Injectable()
export class ViewerLibrary {
    private http = inject(HttpClient);
    private toast = inject(ToastService);
    private alerts = new Set<string>();
    private lastEvent = '';
    readonly reminders = signal<Entry[]>([]);
    readonly history = signal<Entry[]>([]);
    readonly positions = signal<Entry[]>([]);
    async refresh() {
        try {
            const [reminders, history, positions] = await Promise.all(
                ['reminder', 'history', 'progress'].map((kind) =>
                    firstValueFrom(this.http.get<Entry[]>('/api/viewer/state/' + kind))
                )
            );
            this.reminders.set(reminders.filter((r) => r.value.active));
            this.history.set(history);
            this.positions.set(positions);
            for (const { item, value } of this.reminders()) {
                const key = item + '@' + value.at;
                if (
                    value.at &&
                    value.at <= Date.now() &&
                    value.at > Date.now() - 60000 &&
                    !this.alerts.has(key)
                ) {
                    this.alerts.add(key);
                    this.toast.show(value.title + ' is starting now');
                }
            }
        } catch {
            /* Keep the last successful snapshot during a connection loss. */
        }
    }
    write(kind: string, item: string, title: string, data: object = {}) {
        return firstValueFrom(this.http.post('/api/viewer/state/' + kind, { item, title, ...data }));
    }
    watched(item: string, title: string) {
        if (this.lastEvent === item) return;
        this.lastEvent = item;
        void this.write('history', item, title).catch(() => {
            this.lastEvent = '';
        });
    }
    async reminder(item: string, title: string, at: number) {
        const active = !this.reminders().some((r) => r.item === item);
        try {
            await this.write('reminder', item, title, { active, at });
            await this.refresh();
            this.toast.show(active ? 'Reminder set for the start of this program' : 'Reminder canceled');
        } catch {
            this.toast.show('Could not update reminder', 'warning');
        }
    }
    async share(id: number, recipient: string, allow: boolean) {
        try {
            await firstValueFrom(
                this.http.post('/api/viewer/recordings/' + id + '/share', {
                    recipient: recipient.trim(),
                    allow,
                })
            );
            this.toast.show(allow ? 'Recording access granted' : 'Recording access revoked');
        } catch {
            this.toast.show('Check the member code and recording ownership', 'warning');
        }
    }
}
