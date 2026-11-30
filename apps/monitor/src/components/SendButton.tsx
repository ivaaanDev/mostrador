// Botón que manda un comando. Si la caja lleva más de 2 minutos sin latido, avisa ahí mismo (sin ventanas)
// y deja mandar igual: el comando espera en la nube hasta que la caja vuelva.

import { useState } from 'react';
import { Button } from '@pos/ui';
import { NO_CASH_WARNING, shouldWarnBeforeSend } from '../data/device';

export function SendButton({ label, busy, disabled, lastSeenAt, now, onSend, variant = 'primary' }: {
  readonly label: string;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly lastSeenAt: string | null;
  readonly now: number;
  readonly onSend: () => void;
  readonly variant?: 'primary' | 'danger' | 'secondary';
}) {
  const [asking, setAsking] = useState(false);
  const go = () => { setAsking(false); onSend(); };
  if (asking) {
    return (
      <div className="m-warn" role="alert">
        <p>{NO_CASH_WARNING}</p>
        <div className="m-row">
          <Button variant={variant} onPress={go}>Mandar igual</Button>
          <Button variant="ghost" onPress={() => setAsking(false)}>Cancelar</Button>
        </div>
      </div>
    );
  }
  return (
    <Button
      variant={variant} size="lg" isDisabled={disabled || busy}
      onPress={() => { if (shouldWarnBeforeSend(lastSeenAt, now)) setAsking(true); else go(); }}
    >
      {busy ? 'Mandando…' : label}
    </Button>
  );
}
