// Catálogo de permisos. El admin puede todo. A cada cajero se le activan permisos uno por uno,
// excepto los marcados 'nunca': esos no se pueden otorgar a un cajero aunque alguien edite la base.
//
// Es la única fuente. `has_permission()` en SQL (semana E) debe coincidir con este catálogo
// y habrá una prueba que lo verifica.

export type Role = 'admin' | 'cajero';

type CashierRule = 'siempre' | 'configurable' | 'nunca';

interface PermissionDef {
  readonly label: string;
  readonly group: 'Venta' | 'Caja' | 'Reportes' | 'Inventario' | 'Administración';
  readonly cajero: CashierRule;
  readonly defaultForCashier?: boolean;
}

export const PERMISSIONS = {
  'venta.cobrar': { label: 'Vender y cobrar', group: 'Venta', cajero: 'siempre' },
  'venta.mayoreo': { label: 'Cobrar con precio de mayoreo', group: 'Venta', cajero: 'configurable', defaultForCashier: true },
  'venta.borrarRenglon': { label: 'Borrar renglones del ticket', group: 'Venta', cajero: 'configurable', defaultForCashier: true },
  'venta.eliminarTicket': { label: 'Eliminar un ticket completo sin cobrar', group: 'Venta', cajero: 'configurable' },
  'venta.articuloComun': { label: 'Vender un artículo común con precio a mano', group: 'Venta', cajero: 'configurable' },
  'venta.descuento': { label: 'Aplicar descuentos', group: 'Venta', cajero: 'configurable' },
  'venta.verDelDia': { label: 'Consultar las ventas del día y reimprimir tickets', group: 'Venta', cajero: 'configurable', defaultForCashier: true },
  'venta.cancelar': { label: 'Cancelar una venta ya cobrada', group: 'Venta', cajero: 'configurable' },
  'venta.devolucion': { label: 'Devolver artículos', group: 'Venta', cajero: 'configurable' },

  'caja.abrir': { label: 'Abrir la caja con el efectivo inicial', group: 'Caja', cajero: 'siempre' },
  'caja.entrada': { label: 'Registrar entradas de efectivo', group: 'Caja', cajero: 'configurable', defaultForCashier: true },
  'caja.salida': { label: 'Registrar salidas de efectivo', group: 'Caja', cajero: 'configurable' },
  'caja.corte': { label: 'Hacer y cerrar el corte de caja', group: 'Caja', cajero: 'configurable', defaultForCashier: true },

  'reportes.ver': { label: 'Ver reportes de ventas y ganancia', group: 'Reportes', cajero: 'configurable' },
  'reportes.bitacora': { label: 'Ver la bitácora de tickets (escaneado y no cobrado)', group: 'Reportes', cajero: 'nunca' },

  // Regla de negocio: buscar con F10 y ver la existencia en el ticket NO requieren `inventario.ver`.
  // Este permiso y los demás de inventario solo gobiernan las pantallas de Productos e Inventario.
  'inventario.ver': { label: 'Consultar productos y existencias en la pantalla de Productos', group: 'Inventario', cajero: 'nunca' },
  'inventario.editar': { label: 'Dar de alta y editar productos y precios', group: 'Inventario', cajero: 'nunca' },
  'inventario.ajustar': { label: 'Agregar a inventario y hacer ajustes', group: 'Inventario', cajero: 'nunca' },
  'inventario.importar': { label: 'Importar el catálogo desde Excel', group: 'Inventario', cajero: 'nunca' },

  'admin.usuarios': { label: 'Crear y editar usuarios y permisos', group: 'Administración', cajero: 'nunca' },
  'admin.configuracion': { label: 'Cambiar la configuración y los respaldos', group: 'Administración', cajero: 'nunca' },
} as const satisfies Record<string, PermissionDef>;

export type Permission = keyof typeof PERMISSIONS;

export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const isPermission = (value: string): value is Permission => Object.hasOwn(PERMISSIONS, value);

export interface Operator {
  readonly role: Role;
  /** Permisos activados por el admin (solo aplica a cajeros). */
  readonly permissions: readonly string[];
}

export function can(operator: Operator, permission: Permission): boolean {
  if (operator.role === 'admin') return true;
  const rule: CashierRule = PERMISSIONS[permission].cajero;
  if (rule === 'siempre') return true;
  if (rule === 'nunca') return false;
  return operator.permissions.includes(permission);
}

/** Permisos que la pantalla de usuarios puede mostrar como interruptores para un cajero. */
export const grantableToCashier = (): Permission[] => ALL_PERMISSIONS.filter((p) => PERMISSIONS[p].cajero === 'configurable');

/** Limpia una lista antes de guardarla: quita desconocidos y los que un cajero nunca puede tener. */
export const sanitizeCashierPermissions = (list: readonly string[]): Permission[] => [
  ...new Set(list.filter(isPermission).filter((p) => PERMISSIONS[p].cajero === 'configurable')),
];

export const defaultCashierPermissions = (): Permission[] => ALL_PERMISSIONS.filter(
  (p) => PERMISSIONS[p].cajero === 'configurable' && 'defaultForCashier' in PERMISSIONS[p],
);
