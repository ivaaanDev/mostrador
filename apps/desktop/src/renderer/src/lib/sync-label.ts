// Textos de la barra de estado para la sincronización con la nube.
import type { SyncStatus } from '@pos/contracts';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function syncLabel(sync: SyncStatus): string {
  switch (sync.state) {
    case 'sin_nube': return 'sin nube';
    case 'reconectar': return 'Reconecta la nube';
    case 'sin_internet': return `Sin internet (${plural(sync.pending, 'pendiente', 'pendientes')})`;
    case 'enviando': return `Enviando ${plural(sync.pending, 'cambio', 'cambios')}`;
    case 'al_dia': return sync.stuck > 0 ? `${plural(sync.stuck, 'cambio atorado', 'cambios atorados')}` : 'al día';
  }
}

export const syncTone = (sync: SyncStatus): 'ok' | 'warn' | 'error' | 'neutral' =>
  sync.state === 'sin_nube' ? 'neutral'
  : sync.state === 'reconectar' ? 'error'
  : sync.state === 'sin_internet' || sync.stuck > 0 ? 'warn'
  : 'ok';

