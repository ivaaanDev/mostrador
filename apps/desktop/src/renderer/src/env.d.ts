import type { PosBridge } from '@pos/contracts';

declare global {
  interface Window {
    /** Puente expuesto por el preload. Es lo único que la ventana puede usar para hablar con main. */
    readonly pos: PosBridge;
  }
}

export {};
