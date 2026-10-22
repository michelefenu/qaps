import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { routes } from './app.routes';
import { PreferencesStore } from './core/preferences/preferences.store';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes),
    // Stored preferences (theme, layout) before the first render: no theme flash.
    provideAppInitializer(() => inject(PreferencesStore).load()),
  ],
};
