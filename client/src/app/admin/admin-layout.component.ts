import { Component, OnInit, OnDestroy, ViewChild, ElementRef, AfterViewChecked, Inject, PLATFORM_ID, ChangeDetectorRef, HostListener } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService } from '../services/auth.service';
import { ApiService } from '../services/api.service';
import { SseService } from '../services/sse.service';
import { ToastService } from '../services/toast.service';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';

import { LucideAngularModule } from 'lucide-angular';
import { ThemeMenuComponent } from '../shared/theme-menu.component';
import { LanguageMenuComponent } from '../shared/language-menu.component';
import { I18nService } from '../i18n/i18n.service';
import { TranslatePipe } from '../i18n/translate.pipe';

@Component({
    selector: 'app-admin-layout',
    standalone: true,
    imports: [CommonModule, RouterOutlet, RouterLink, RouterLinkActive, FormsModule, LucideAngularModule, ThemeMenuComponent, LanguageMenuComponent, TranslatePipe],
    templateUrl: './admin-layout.component.html',
    styleUrl: './admin-layout.component.css'
})
export class AdminLayoutComponent implements OnInit, OnDestroy, AfterViewChecked {
    isAuthenticated = false;
    password = '';
    loginError = '';
    sidebarOpen = true;
    isMobile = false;
    themePickerOpen = false;

    @HostListener('window:resize')
    onResize(): void {
        const mobile = window.innerWidth <= 768;
        if (mobile !== this.isMobile) this.sidebarOpen = !mobile;
        this.isMobile = mobile;
    }

    @HostListener('window:keydown.escape')
    closeDrawer(): void {
        if (this.isMobile) this.sidebarOpen = false;
    }

    private subscriptions: Subscription[] = [];
    private isBrowser: boolean;

    constructor(
        public auth: AuthService,
        private api: ApiService,
        private sse: SseService,
        public toast: ToastService,
        private cdr: ChangeDetectorRef,
        public i18n: I18nService,
        @Inject(PLATFORM_ID) platformId: Object
    ) {
        this.isBrowser = isPlatformBrowser(platformId);
    }

    ngOnInit(): void {
        if (this.isBrowser) {
            this.onResize();
        }

        // Track the session for the life of the shell, not just at startup.
        // Snapshotting it once meant an expiry mid-session left the admin UI
        // rendered as if still signed in, with every panel quietly empty.
        this.subscriptions.push(
            this.auth.isAuthenticated.subscribe(ok => {
                const wasAuthenticated = this.isAuthenticated;
                this.isAuthenticated = ok;
                if (ok && this.isBrowser) {
                    this.loginError = '';
                    this.sse.connect();
                } else if (!ok) {
                    if (this.auth.sessionExpiredNotice) {
                        this.loginError = this.i18n.t('login.expired');
                    }
                    if (wasAuthenticated && this.isBrowser) {
                        this.sse.disconnect();
                    }
                }
                this.cdr.detectChanges();
            })
        );

        this.subscriptions.push(
            this.auth.checkAuth().subscribe()
        );
    }

    ngOnDestroy(): void {
        this.subscriptions.forEach(s => s.unsubscribe());
        if (this.isBrowser) {
            this.sse.disconnect();
        }
    }

    ngAfterViewChecked(): void {
    }

    login(): void {
        this.loginError = '';
        this.subscriptions.push(
            this.auth.login(this.password).subscribe({
                next: ok => {
                    if (ok) {
                        this.isAuthenticated = true;
                        this.password = '';
                        this.sse.connect();
                    } else {
                        this.loginError = this.i18n.t('login.invalid');
                    }
                    this.cdr.detectChanges();
                },
                error: (err) => {
                    this.loginError = err?.error?.error || this.i18n.t('login.failed');
                    this.cdr.detectChanges();
                }
            })
        );
    }

    logout(): void {
        this.sse.disconnect();
        this.auth.logout();
        this.isAuthenticated = false;
    }

    toggleSidebar(): void {
        this.sidebarOpen = !this.sidebarOpen;
    }

    toggleThemePicker(): void {
        this.themePickerOpen = !this.themePickerOpen;
    }
}
