// Infraestructura IPC. Cada canal pasa por los mismos filtros, en este orden:
//   origen confiable → solo-desarrollo → validación zod → sesión → permiso → handler → sobre de resultado.
// Por omisión todo canal exige sesión; los públicos lo declaran explícitamente.

import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import type { z } from 'zod';
import { can, type Permission } from '@pos/core';
import { contract, type Channel, type CurrentOperator, type ErrorCode, type IpcResult, type Output } from '@pos/contracts';
import { PosError } from './errors';
import type { Logger } from './log';

type ParsedInput<C extends Channel> = z.output<(typeof contract)[C]['input']>;

export interface HandlerSpec<C extends Channel> {
  /** 'publico': no requiere sesión (pantallas de configuración e inicio de sesión). */
  readonly auth?: 'publico' | 'sesion';
  readonly permission?: Permission;
  /** Solo en desarrollo (diagnóstico). En la app instalada responde SIN_PERMISO. */
  readonly devOnly?: boolean;
  readonly run: (input: ParsedInput<C>) => Output<C> | Promise<Output<C>>;
}

/** El compilador obliga a implementar todos los canales del contrato. */
export type HandlerMap = { readonly [C in Channel]: HandlerSpec<C> };

export interface IpcDeps {
  readonly log: Logger;
  readonly isPackaged: boolean;
  readonly isTrustedSender: (event: IpcMainInvokeEvent) => boolean;
  readonly currentOperator: () => CurrentOperator | null;
  readonly onDenied: (channel: Channel, permission: Permission, operator: CurrentOperator | null) => void;
}

const fail = (code: ErrorCode, message: string): IpcResult<never> => ({ ok: false, error: { code, message } });

export function registerIpc(handlers: HandlerMap, deps: IpcDeps): void {
  for (const channel of Object.keys(handlers) as Channel[]) {
    const spec = handlers[channel] as unknown as HandlerSpec<Channel>;
    const schema = contract[channel].input as z.ZodType;

    ipcMain.handle(channel, async (event, raw: unknown): Promise<IpcResult<unknown>> => {
      if (!deps.isTrustedSender(event)) return fail('SIN_PERMISO', 'Origen no permitido.');
      if (spec.devOnly && deps.isPackaged) return fail('SIN_PERMISO', 'Solo disponible en desarrollo.');

      const parsed = schema.safeParse(raw);
      if (!parsed.success) return fail('VALIDACION', parsed.error.issues[0]?.message ?? 'Datos inválidos.');

      const operator = deps.currentOperator();
      if ((spec.auth ?? 'sesion') === 'sesion' && !operator) return fail('SIN_SESION', 'Inicia sesión para continuar.');
      if (spec.permission && (!operator || !can(operator, spec.permission))) {
        deps.onDenied(channel, spec.permission, operator);
        return fail('SIN_PERMISO', 'Tu usuario no tiene permiso para hacer esto.');
      }

      try {
        return { ok: true, data: await spec.run(parsed.data as never) };
      } catch (err) {
        if (err instanceof PosError) return fail(err.code, err.message);
        deps.log.error(`[ipc] ${channel}`, err);
        return fail('INTERNO', 'Ocurrió un error inesperado. Quedó registrado en el log.');
      }
    });
  }
}
