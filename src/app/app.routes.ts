import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    loadComponent: () =>
      import('./features/workspace/workspace-shell').then((m) => m.WorkspaceShell),
  },
  {
    // Dev-only component gallery for checking both themes (B08).
    path: 'dev/ui',
    loadComponent: () =>
      import('./features/dev-tools/ui-gallery/ui-gallery').then((m) => m.UiGallery),
  },
  {
    // Dev-only benchmark; its commands exist only with the `ipc-bench` cargo feature.
    path: 'dev/ipc-bench',
    loadComponent: () => import('./features/dev-tools/ipc-bench/ipc-bench').then((m) => m.IpcBench),
  },
  {
    // Dev-only editor/grid spike (B06); streams need the `ipc-bench` cargo feature.
    path: 'dev/editor-grid',
    loadComponent: () =>
      import('./features/dev-tools/editor-grid-lab/editor-grid-lab').then((m) => m.EditorGridLab),
  },
  {
    // Dev-only IPC end-to-end check (B10); needs the `ipc-bench` cargo feature.
    path: 'dev/e2e',
    loadComponent: () => import('./features/dev-tools/e2e/e2e-page').then((m) => m.E2ePage),
  },
  {
    // Dev-only visual tour of the real shell (B25); needs the `ipc-bench` cargo feature.
    path: 'dev/tour',
    loadComponent: () => import('./features/dev-tools/tour/tour-page').then((m) => m.TourPage),
  },
  { path: '**', redirectTo: '' },
];
