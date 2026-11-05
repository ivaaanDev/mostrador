// Catálogo de permisos. El admin puede todo. A cada cajero se le activan permisos uno por uno,
// excepto los marcados 'nunca': esos no se pueden otorgar a un cajero aunque alguien edite la base.

export type Role = 'admin' | 'cajero';

type CashierRule = 'siempre' | 'configurable' | 'nunca';

interface PermissionDef {
  readonly label: string;
  readonly group: 'Venta' | 'Caja' | 'Inventario' | 'Administración';
  readonly cajero: CashierRule;
  readonly defaultForCashier?: boolean;
}

export const PERMISSIONS = {
  'venta.cobrar': { label: 'Vender y cobrar', group: 'Venta', cajero: 'siempre' },
  'venta.mayoreo': { label: 'Cobrar con precio de mayoreo', group: 'Venta', cajero: 'configurable', defaultForCashier: true },
  'venta.descuento': { label: 'Aplicar descuentos', group: 'Venta', cajero: 'configurable' },
  'venta.articuloComun': { label: 'Vender un artículo no registrado con precio manual', group: 'Venta', cajero: 'configurable' },
  'venta.cancelar': { label: 'Cancelar una venta ya cobrada', group: 'Venta', cajero: 'configurable' },
  'venta.devolucion': { label: 'Hacer devoluciones', group: 'Venta', cajero: 'configurable' },

  'caja.gasto': { label: 'Pagar gastos y proveedores con dinero de la caja', group: 'Caja', cajero: 'configurable' },
  'caja.retiro': { label: 'Hacer retiros de efectivo', group: 'Caja', cajero: 'configurable' },
  'caja.corte': { label: 'Hacer el corte de caja', group: 'Caja', cajero: 'configurable', defaultForCashier: true },
  'caja.verReportes': { label: 'Ver reportes de ventas', group: 'Caja', cajero: 'configurable' },

  'inventario.ver': { label: 'Consultar existencias', group: 'Inventario', cajero: 'configurable', defaultForCashier: true },
  'inventario.editar': { label: 'Modificar productos, precios y existencias', group: 'Inventario', cajero: 'nunca' },
  'inventario.importar': { label: 'Importar catálogo desde Excel', group: 'Inventario', cajero: 'nunca' },

  'admin.usuarios': { label: 'Crear y editar usuarios y permisos', group: 'Administración', cajero: 'nunca' },
  'admin.configuracion': { label: 'Cambiar la configuración del sistema', group: 'Administración', cajero: 'nunca' },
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
