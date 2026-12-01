// Respaldos (solo admin): último respaldo, carpeta y «Respaldar ahora».
// Restaurar NO se hace aquí: el procedimiento manual está en el README (cerrar, reemplazar, abrir; la A2 revisa la base).

import { useEffect, useState } from 'react';
import type { BackupStatus } from '@pos/contracts';
import { Button } from '@pos/ui';
import { call, errorMessage, onEvent } from '../lib/ipc';
import { useToast } from '../lib/toast';

const REASON: Record<string, string> = { manual: 'a mano', auto: 'automático del día', corte: 'al cerrar el corte', cierre: 'al cerrar el corte desde el celular' };

const when = (iso: string): string =>
  new Date(iso).toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City' });

export function Respaldos() {
  const toast = useToast();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    call('backup.status').then((s) => { if (alive) setStatus(s); }).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
    const off = onEvent('backup.changed', (s) => setStatus(s));
    return () => { alive = false; off(); };
  }, [toast]);

  const run = async (channel: 'backup.now' | 'backup.pickFolder' | 'backup.useDefaultFolder', done?: string) => {
    setBusy(true);
    try {
      setStatus(await call(channel));
      if (done) toast.show(done);
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!status) return <div className="page"><p className="muted">Cargando…</p></div>;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Respaldos</h1>
        <p className="muted">Mostrador respalda solo cada día y cada vez que se cierra el corte. Se guardan los últimos 30.</p>
      </header>

      <section className="card" aria-label="Último respaldo">
        <h2>Último respaldo</h2>
        {status.last ? (
          <p data-testid="backup-last">
            <strong>{when(status.last.createdAt)}</strong>{' '}
            <span className="muted">· {Math.max(1, Math.round(status.last.bytes / 1024))} KB · {REASON[status.last.reason] ?? status.last.reason}</span>
          </p>
        ) : (
          <p className="muted" data-testid="backup-last">Todavía no hay respaldos.</p>
        )}
        {status.warning ? <p role="status" className="warn-text" data-testid="backup-warning">{status.warning}</p> : null}
        <div className="actions">
          <Button variant="primary" isDisabled={busy} onPress={() => { void run('backup.now', 'Respaldo listo.'); }}>Respaldar ahora</Button>
        </div>
      </section>

      <section className="card" aria-label="Carpeta de respaldos">
        <h2>Carpeta</h2>
        <p data-testid="backup-folder"><code>{status.folder}</code></p>
        <p className="muted">
          {status.customFolder
            ? 'Es la carpeta que elegiste. Si no está disponible (por ejemplo, una USB desconectada), se respalda en la carpeta por omisión y se avisa.'
            : 'Es la carpeta por omisión. Puedes elegir otra, por ejemplo una USB o una carpeta de OneDrive.'}
        </p>
        <div className="actions">
          <Button isDisabled={busy} onPress={() => { void run('backup.pickFolder'); }}>Cambiar carpeta</Button>
          {status.customFolder ? (
            <Button variant="ghost" isDisabled={busy} onPress={() => { void run('backup.useDefaultFolder'); }}>Usar la carpeta por omisión</Button>
          ) : null}
        </div>
      </section>
    </div>
  );
}
