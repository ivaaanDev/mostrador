// Opciones de impresión y de PDF: en «auto» nunca se manda tamaño de papel.

import { describe, expect, it } from 'vitest';
import type { PrintConfig } from '@pos/contracts';
import { PAPERS } from './layout';
import { pdfOptions, webPrintOptions } from './print-options';
import { renderSaleTicket, sampleReceipt } from './tickets';

const ticket = (patch: Partial<PrintConfig> = {}) => renderSaleTicket(sampleReceipt('2026-11-24T18:05:00Z'), {
  deviceName: 'T', paperWidthMm: 80, paperMode: 'auto', margins: 'driver', printOnCharge: true, footer: '',
  header: { storeName: 'Abarrotes Mary', address: '', phone: '' }, ...patch,
});

describe('modo automático', () => {
  it('nunca lleva pageSize, con márgenes del driver ni con ninguno, en 58 y en 80', () => {
    for (const paperWidthMm of [58, 80] as const) for (const margins of ['driver', 'none'] as const) {
      const t = ticket({ paperWidthMm, margins });
      expect(webPrintOptions(t, 'T')).not.toHaveProperty('pageSize');
      expect(pdfOptions(t)).not.toHaveProperty('pageSize');
      expect(pdfOptions(t)).not.toHaveProperty('preferCSSPageSize');
    }
  });

  it('«del driver» usa printableArea y «ninguno» usa none', () => {
    expect(webPrintOptions(ticket({ margins: 'driver' }), 'T')).toEqual({ silent: true, deviceName: 'T', margins: { marginType: 'printableArea' } });
    expect(webPrintOptions(ticket({ margins: 'none' }), 'T')).toEqual({ silent: true, deviceName: 'T', margins: { marginType: 'none' } });
  });

  it('en el PDF, «del driver» deja los márgenes de Chromium y «ninguno» los pone en cero', () => {
    expect(pdfOptions(ticket({ margins: 'driver' }))).not.toHaveProperty('margins');
    expect(pdfOptions(ticket({ margins: 'none' }))).toMatchObject({ margins: { top: 0, bottom: 0, left: 0, right: 0 } });
  });
});

describe('modo exacto', () => {
  it('manda el ancho del rollo y el alto del ticket, sin márgenes, sin importar el ajuste de márgenes', () => {
    for (const margins of ['driver', 'none'] as const) {
      const t = ticket({ paperMode: 'exact', margins });
      expect(PAPERS[80].widthMm).toBe(80);
      expect(webPrintOptions(t, 'T')).toEqual({
        silent: true, deviceName: 'T', margins: { marginType: 'none' },
        pageSize: { width: 80_000, height: Math.ceil(t.heightMm * 1000) },
      });
      expect(pdfOptions(t)).toMatchObject({ preferCSSPageSize: true, pageSize: { width: 80 / 25.4, height: t.heightMm / 25.4 } });
    }
  });
});
