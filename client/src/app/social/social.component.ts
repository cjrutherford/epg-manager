import { ConfirmService } from '../services/confirm.service';
import { Component, Input, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ViewerSession } from '../services/viewer-session.service';
import type { Channel, WatchComponent } from '../watch/watch.component';

type Page = 'inbox' | 'feed' | 'watching';
interface Post {
    id: string;
    name: string;
    title: string;
    url?: string;
}

@Component({
    selector: 'app-social',
    standalone: true,
    imports: [FormsModule],
    templateUrl: './social.component.html',
    styleUrl: './social.component.css',
})
export class SocialComponent {
    @Input({ required: true }) watch!: WatchComponent;
    @Input() channel: Channel | null = null;
    @Input() program?: { title: string; start: string };
    private confirm = inject(ConfirmService);
    private viewer = inject(ViewerSession);
    page: Page = 'inbox';
    posts = signal<Post[]>([]);
    status = signal('');
    recipient = '';
    followers = false;
    sending = false;
    private sequence = 0;
    ngOnInit() {
        void this.load('inbox');
    }
    async load(page: Page) {
        const seq = ++this.sequence;
        this.page = page;
        this.posts.set([]);
        this.status.set('Loading…');
        try {
            const data = (await (await this.viewer.social(page)).json()) as { items: Post[] };
            if (seq !== this.sequence) return;
            this.posts.set(
                data.items.map((p) => ({ ...p, url: p.url?.startsWith('https://') ? p.url : undefined }))
            );
            this.status.set(data.items.length ? '' : 'Nothing here yet.');
        } catch {
            if (seq === this.sequence) this.status.set('Social is unavailable. Select a tab to retry.');
        }
    }
    async share() {
        if (this.sending || !this.channel || !this.program || (!this.followers && !this.recipient.trim()))
            return;
        this.sending = true;
        const post = {
            audience: this.followers ? 'followers' : 'private',
            recipient: this.followers ? undefined : this.recipient.trim(),
            channel: this.channel.id,
            title: this.program.title,
            start: this.program.start,
        };
        try {
            // OT owns listing changes. A conflict means nothing was sent and disclosure needs consent.
            try {
                await this.viewer.social('recommendations', { ...post, confirmedUnlisted: false });
            } catch (error) {
                if (!(error instanceof Response) || error.status !== 409) throw error;
                if (
                    !(await this.confirm.ask({
                        title: 'Share an unlisted address?',
                        message: 'Anyone with the address and an OT account can watch.',
                        confirmLabel: 'Share address',
                    }))
                )
                    return;
                await this.viewer.social('recommendations', { ...post, confirmedUnlisted: true });
            }
            this.status.set('Recommendation sent.');
            this.followers = false;
            this.recipient = '';
        } catch {
            this.status.set('Could not share. Check OT availability and recipient privacy settings.');
        } finally {
            this.sending = false;
        }
    }
}
