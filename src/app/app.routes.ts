import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    // Dev-only benchmark; its commands exist only with the `ipc-bench` cargo feature.
    path: 'dev/ipc-bench',
    loadComponent: () => import('./features/dev-tools/ipc-bench/ipc-bench').then((m) => m.IpcBench),
  },
];
