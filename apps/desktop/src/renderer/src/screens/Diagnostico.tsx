// Diagnóstico — solo en desarrollo. Pruebas manuales de los tres problemas de Koko's
// y del escáner. Hazlas en Windows: el problema del foco solo existe ahí.

import { useEffect, useRef, useState } from 'react';
import { can } from '@pos/core';
import type { BackupInfo, CurrentOperator } from '@pos/contracts';
import { Button, TextField } from '@pos/ui';
import { useAppState } from '../lib/app-state';
import { call, errorMessage } from '../lib/ipc';
import { useScanHandler } from '../lib/scanner';
import { useToast } from '../lib/toast';

export function Diagnostico({ operator }: { operator: CurrentOperator }) {
  const { devices } = useAppState();
  const toast = useToast();
  const [text, setText] = useState('');
  const [scan, setScan] = useState<{ code: string; avgGapMs: number } | null>(null);
  const [backups, setBackups] = useState<BackupInfo[] | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const isAdmin = can(operator, 'admin.configuracion');

  useScanHandler((code, info) => setScan({ code, avgGapMs: info.avgGapMs }));

  useEffect(() => {
    if (isAdmin) call('backup.list').then(setBackups).catch(() => setBackups([]));
  }, [isAdmin]);

  const nativeDialog = async () => {
    await call('diag.nativeDialog');
    fieldRef.current?.focus(); // como una operación real que deja el foco en un campo
  };

  const simulateScan = () => {
    // Eventos sintéticos muy seguidos: prueban el enrutador sin escáner físico.
    for (const key of [...'7501055300846', 'Enter']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    }
  };

  const calibrate = async () => {
    if (!scan) return;
    try {
      const status = await call('devices.reportTestScan', scan);
      toast.show(`Escáner calibrado: ${status.scanner.maxGapMs} ms entre teclas como máximo.`);
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    }
  };

  const backupNow = async () => {
    try {
      const info = await call('backup.now');
      toast.show(`Respaldo creado (${Math.round(info.bytes / 1024)} KB).`);
      setBackups(await call('backup.list'));
    } catch (err) {
      toast.show(errorMessage(err), 'error');
    }
  };

  return (
    <div className="page diag">
      <header className="page-head">
        <h1>Diagnóstico</h1>
        <p className="muted">Solo aparece en desarrollo. Cada prueba corresponde a un problema que no debe repetirse.</p>
      </header>

      <section className="card">
        <h2>Foco después de un diálogo nativo</h2>
        <p className="muted">Abre el diálogo, ciérralo y escribe de inmediato. Debe escribir sin presionar Alt ni minimizar.</p>
        <div className="row-2 align-end">
          <TextField label="Escribe aquí al cerrar el diálogo" value={text} onChange={setText} inputRef={fieldRef} />
          <Button onPress={() => { void nativeDialog(); }}>Abrir diálogo nativo</Button>
        </div>
      </section>

      <section className="card">
        <h2>Recarga y caída de la ventana</h2>
        <p className="muted">Ctrl+R y F5 no hacen nada. Si la ventana se cae, se recarga sola con la sesión y la venta en curso.</p>
        <Button variant="danger" onPress={() => { void call('diag.crashRenderer'); }}>Forzar caída de la ventana</Button>
      </section>

      <section className="card">
        <h2>Escáner</h2>
        <p className="muted">
          Umbral actual: {devices.scanner.maxGapMs} ms entre teclas.
          {scan ? ` Última lectura: ${scan.code} (${scan.avgGapMs.toFixed(1)} ms promedio).` : ' Escanea un producto con el foco fuera de los campos.'}
        </p>
        <div className="actions">
          <Button onPress={simulateScan}>Simular lectura</Button>
          <Button variant="primary" isDisabled={!scan} onPress={() => { void calibrate(); }}>Calibrar con la última lectura</Button>
        </div>
      </section>

      {isAdmin ? (
        <section className="card">
          <h2>Respaldos</h2>
          <div className="actions"><Button onPress={() => { void backupNow(); }}>Respaldar ahora</Button></div>
          <ul className="backups">
            {(backups ?? []).slice(0, 5).map((b) => (
              <li key={b.file}><code>{b.file}</code> <span className="muted">{Math.round(b.bytes / 1024)} KB</span></li>
            ))}
            {backups?.length === 0 ? <li className="muted">Sin respaldos todavía.</li> : null}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
