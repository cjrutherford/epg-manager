import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import type { Socket } from 'socket.io-client';
import { ViewerSession } from './viewer-session.service';

interface Message {
    id: string;
    name: string;
    text: string;
    divider?: boolean;
}
interface Member {
    id: string;
    name: string;
}
interface Room {
    messages: Message[];
    members: Member[];
    moderator: boolean;
}

@Injectable()
export class OtRoom {
    private http = inject(HttpClient);
    private viewer = inject(ViewerSession);
    private socket?: Socket;
    private generation = 0;
    private timer?: ReturnType<typeof setInterval>;
    private renewing = false;
    readonly room = signal<Room | null>(null);
    readonly status = signal('');
    channel = '';
    draft = '';
    expanded = false;

    private async proof(channel: string) {
        const result = await firstValueFrom(
            this.http.post<{ proof: string }>('/api/viewer/playback-proof', { channel })
        );
        return result.proof;
    }
    async join(channel: string) {
        const session = this.viewer.session;
        if (!session?.chat || !session.issuer || !channel || this.channel) return;
        this.channel = channel;
        this.expanded = true;
        this.status.set('Joining chat…');
        const generation = ++this.generation;
        try {
            const [{ io }, proof] = await Promise.all([import('socket.io-client'), this.proof(channel)]);
            if (this.generation !== generation) return;
            const socket = (this.socket = io(session.issuer + '/chat', {
                withCredentials: true,
                reconnection: false,
                forceNew: true,
                timeout: 8000,
            }));
            socket.on('disconnect', () => this.leave('Chat disconnected. Join again to resume.'));
            socket.on('tuner:closed', () => this.leave('Your room access ended.'));
            socket.on('tuner:roster', (members: Member[]) => this.room.update((r) => r && { ...r, members }));
            socket.on('tuner:remove', (id: string) =>
                this.room.update((r) => r && { ...r, messages: r.messages.filter((m) => m.id !== id) })
            );
            socket.on('tuner:message', (message: Message) =>
                this.room.update((r) =>
                    r && !r.messages.some((m) => m.id === message.id)
                        ? { ...r, messages: [...r.messages, message] }
                        : r
                )
            );
            const room: Room = await socket.timeout(10000).emitWithAck('tuner:join', { proof });
            if (this.generation !== generation) return;
            if (!Array.isArray(room?.messages) || !Array.isArray(room.members)) throw new Error();
            this.room.set(room);
            this.status.set('');
            this.timer = setInterval(async () => {
                if (this.renewing) return;
                this.renewing = true;
                try {
                    const fresh = await this.proof(channel);
                    if (this.generation === generation) socket.emit('tuner:renew', { proof: fresh });
                } catch {
                    if (this.generation === generation) this.leave('Live playback is required to chat.');
                } finally {
                    this.renewing = false;
                }
            }, 15000);
        } catch {
            if (this.generation === generation)
                this.leave('Chat unavailable. Check live playback and try again.');
        }
    }
    async send() {
        const text = this.draft.trim();
        if (!text || !this.socket || !this.room()) return;
        const generation = this.generation;
        try {
            const result = await this.socket.timeout(6000).emitWithAck('tuner:send', { text });
            if (generation !== this.generation) return;
            if (!result?.ok) throw new Error();
            if (this.draft.trim() === text) this.draft = '';
            this.status.set('');
        } catch {
            if (generation === this.generation) this.status.set('Message could not be confirmed.');
        }
    }
    action(action: 'report' | 'remove' | 'timeout' | 'ban', id: string) {
        this.socket?.emit('tuner:action', { action, id });
    }
    leave(reason = '') {
        ++this.generation;
        clearInterval(this.timer);
        this.socket?.removeAllListeners();
        this.socket?.disconnect();
        this.socket = undefined;
        this.channel = this.draft = '';
        this.expanded = !!reason;
        this.room.set(null);
        this.status.set(reason);
    }
    ngOnDestroy() {
        this.leave();
    }
}
