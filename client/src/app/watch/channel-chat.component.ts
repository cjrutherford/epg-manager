import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { OtRoom } from '../services/ot-room.service';

@Component({
    selector: 'app-channel-chat',
    standalone: true,
    imports: [FormsModule],
    template: ` <header>
            <strong>Channel chat</strong>
            <button (click)="chat.expanded = false">Collapse</button>
            @if (chat.channel) { <button (click)="chat.leave()">Leave</button> }
        </header>
        @if (chat.status()) {
        <p role="status">{{ chat.status() }}</p>
        } @if (chat.room(); as room) {
        <details>
            <summary>{{ room.members.length }} in chat</summary>
            @for (member of room.members; track member.id) {
            <div>
                {{ member.name }}
                @if (room.moderator) {
                <button (click)="chat.action('timeout', member.id)">Time out</button>
                <button (click)="chat.action('ban', member.id)">Ban</button>
                }
            </div>
            }
        </details>
        <div class="messages" role="log" aria-label="Channel messages">
            @for (m of room.messages; track m.id) { @if (m.divider) {
            <h4>{{ m.text }}</h4>
            } @else {
            <article>
                <strong>{{ m.name }}</strong> {{ m.text }}
                <button (click)="chat.action('report', m.id)">Report</button>
                @if (room.moderator) { <button (click)="chat.action('remove', m.id)">Remove</button> }
            </article>
            } }
        </div>
        <form (ngSubmit)="chat.send()">
            <input
                name="message"
                aria-label="Message"
                placeholder="Message the room"
                maxlength="1000"
                [(ngModel)]="chat.draft"
            />
            <button type="submit" [disabled]="!chat.draft.trim()">Send</button>
        </form>
        }`,
    styles: [
        `
            :host {
                position: absolute;
                inset: 0;
                display: flex;
                flex-direction: column;
                z-index: 5;
                background: var(--bg-deep);
                padding: 10px;
                overflow: auto;
            }
            header,
            form {
                display: flex;
                align-items: center;
                gap: 8px;
            }
            header strong,
            input {
                flex: 1;
                min-width: 0;
            }
            .messages {
                overflow: auto;
                flex: 1;
                min-height: 65px;
            }
            article,
            details,
            h4 {
                padding: 8px;
                overflow-wrap: anywhere;
                border-bottom: 1px solid var(--edge);
            }
            details {
                max-height: 30%;
                overflow: auto;
            }
            h4 {
                text-align: center;
                color: var(--accent);
            }
            input,
            button {
                background: var(--tint);
                color: inherit;
                border: 0;
                border-radius: 8px;
                padding: 10px;
                font: inherit;
            }
            button,
            summary {
                cursor: pointer;
                color: var(--accent);
            }
            article button {
                font-size: 12px;
                padding: 6px;
            }
        `,
    ],
})
export class ChannelChatComponent {
    chat = inject(OtRoom);
}
