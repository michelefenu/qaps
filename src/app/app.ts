import { Component, inject, OnInit, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { AppIpc, AppVersion } from './core/ipc/app.ipc';

@Component({
  imports: [RouterOutlet],
  selector: 'app-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App implements OnInit {
  private readonly ipc = inject(AppIpc);

  protected readonly version = signal<AppVersion | null>(null);
  protected readonly backendError = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    try {
      this.version.set(await this.ipc.appVersion());
    } catch (err) {
      this.backendError.set(String(err));
    }
  }
}
