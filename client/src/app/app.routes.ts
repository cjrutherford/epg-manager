import { viewerGuard } from './services/viewer-session.service';
import { Routes } from '@angular/router';

export const routes: Routes = [
    { path: '', redirectTo: 'watch', pathMatch: 'full' },
    {
        path: 'sign-in',
        loadComponent: () => import('./watch/viewer-login.component').then(m => m.ViewerLoginComponent)
    },
    {
        path: 'access',
        loadComponent: () => import('./watch/access-pending.component').then(m => m.AccessPendingComponent)
    },
    {
        path: 'watch/link',
        loadComponent: () => import('./watch/device-link.component').then(m => m.DeviceLinkComponent)
    },
    {
        path: 'watch',
        canActivate: [viewerGuard],
        loadComponent: () => import('./watch/watch.component').then(m => m.WatchComponent)
    },
    {
        path: 'admin',
        loadComponent: () => import('./admin/admin-layout.component').then(m => m.AdminLayoutComponent),
        children: [
            { path: '', redirectTo: 'dashboard', pathMatch: 'full' },
            { path: 'dashboard', loadComponent: () => import('./admin/dashboard/dashboard.component').then(m => m.DashboardComponent) },
            { path: 'channels', loadComponent: () => import('./admin/channels/channel-manager.component').then(m => m.ChannelManagerComponent) },
            { path: 'sources', loadComponent: () => import('./admin/sources/sources.component').then(m => m.SourcesComponent) },
            { path: 'dvr', loadComponent: () => import('./admin/dvr/dvr.component').then(m => m.DvrComponent) },
            { path: 'diagnostics', loadComponent: () => import('./admin/diagnostics/diagnostics.component').then(m => m.DiagnosticsComponent) },
            { path: 'settings', loadComponent: () => import('./admin/settings/settings.component').then(m => m.SettingsComponent) },
        ]
    },
    { path: '**', redirectTo: 'watch' }
];
