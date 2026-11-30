import type { CommandRow } from '../data/types';
import { commandStatusLabel } from '../data/commands';

export const KIND_LABELS: Record<string, string> = {
  'comanda.crear': 'Comanda',
  'comanda.cancelar': 'Cancelar comanda',
  'caja.entrada': 'Entrada de efectivo',
  'caja.salida': 'Salida de efectivo',
  'caja.cerrar': 'Cerrar corte',
};

/** Estado de un comando: pendiente, aplicado o rechazado con su motivo. */
export function CommandLine({ command }: { readonly command: CommandRow }) {
  const tone = command.status === 'rechazado' ? 'm-error' : command.status === 'aplicado' ? 'm-ok' : 'm-muted';
  return (
    <p className={tone} role="status" data-status={command.status}>
      <strong>{KIND_LABELS[command.kind] ?? command.kind}:</strong>{' '}
      {command.status === 'pendiente' ? 'Pendiente. ' : command.status === 'aplicado' ? 'Aplicado. ' : 'Rechazado. '}
      {command.status === 'pendiente' ? '' : commandStatusLabel(command)}
    </p>
  );
}
