// Puente mínimo entre la ventana y main. La ventana no tiene Node ni ipcRenderer:
// solo window.pos.invoke(canal, entrada) y window.pos.on(evento, fn), con lista blanca de nombres.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { isChannel, isEventName } from '@pos/contracts/channels';
import type { PosBridge } from '@pos/contracts';

const bridge: PosBridge = {
  invoke: (channel, ...args) => {
    if (!isChannel(channel)) return Promise.reject(new Error(`Canal no permitido: ${String(channel)}`));
    return ipcRenderer.invoke(channel, args[0]);
  },
  on: (event, listener) => {
    if (!isEventName(event)) throw new Error(`Evento no permitido: ${String(event)}`);
    const wrapped = (_e: IpcRendererEvent, payload: unknown) => listener(payload as never);
    ipcRenderer.on(event, wrapped);
    return () => { ipcRenderer.removeListener(event, wrapped); };
  },
};

contextBridge.exposeInMainWorld('pos', bridge);
