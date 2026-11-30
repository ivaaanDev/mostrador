import type { MonitorSource } from '../data/source';
import type { Profile } from '../data/types';

export interface ScreenCtx {
  readonly source: MonitorSource;
  readonly profile: Profile;
  /** Último latido de la caja (hora del servidor). */
  readonly lastSeenAt: string | null;
  readonly online: boolean;
  readonly now: number;
}
