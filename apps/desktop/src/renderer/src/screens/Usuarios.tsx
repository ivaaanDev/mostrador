// Usuarios de la caja (solo admin). Aquí no se decide nada: main valida cada acción y cada permiso.
// Un usuario nunca se borra, se desactiva. La tienda siempre conserva un admin activo.

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { PERMISSIONS, grantableToCashier, defaultCashierPermissions, type Permission } from '@pos/core';
import type { CurrentOperator, UserSummary } from '@pos/contracts';
import { AppDialog, Button, ConfirmDialog, TextField } from '@pos/ui';
import { call, errorMessage } from '../lib/ipc';
import { useToast } from '../lib/toast';

type Editing = { kind: 'nuevo' } | { kind: 'editar'; user: UserSummary } | null;

const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' });

export function Usuarios({ operator }: { operator: CurrentOperator }) {
  const toast = useToast();
  const [users, setUsers] = useState<UserSummary[] | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [passwordFor, setPasswordFor] = useState<UserSummary | null>(null);
  const [deactivating, setDeactivating] = useState<UserSummary | null>(null);

  const reload = useCallback(() => {
    call('users.list').then(setUsers).catch((err: unknown) => toast.show(errorMessage(err), 'error'));
  }, [toast]);
  useEffect(reload, [reload]);

  const act = (work: Promise<unknown>, done: string) => {
    work.then(() => { toast.show(done); reload(); }).catch((err: unknown) => { toast.show(errorMessage(err), 'error'); reload(); });
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Usuarios</h1>
        <p className="muted">Quién puede usar la caja y qué puede hacer. Un usuario no se borra: se desactiva.</p>
      </header>
      <div className="actions">
        <Button variant="primary" onPress={() => setEditing({ kind: 'nuevo' })}>Nuevo usuario</Button>
      </div>

      <ul className="users" aria-label="Usuarios">
        {(users ?? []).map((u) => (
          <li key={u.id} className="user-row" data-inactive={u.active ? undefined : ''}>
            <div className="user-main">
              <strong>{u.name}</strong>
              <span className="badge">{u.role === 'admin' ? 'Administrador' : 'Cajero'}</span>
              {!u.active ? <span className="badge" data-tone="warn">Desactivado</span> : null}
              {u.lockedUntil ? <span className="badge" data-tone="error">Bloqueado hasta las {timeLabel(u.lockedUntil)}</span> : null}
              {u.mustChangePassword ? <span className="badge">Contraseña temporal</span> : null}
              {u.mobileAccess && u.mobileLinked ? <span className="badge">Celular</span> : null}
              {u.mobileAccess && !u.mobileLinked ? <span className="badge" data-tone="warn">Falta la contraseña del celular</span> : null}
              {u.mobilePending ? <span className="badge" data-tone="warn">Pendiente de enviar al celular</span> : null}
            </div>
            <div className="actions">
              <Button onPress={() => setEditing({ kind: 'editar', user: u })}>Editar</Button>
              <Button onPress={() => setPasswordFor(u)}>Contraseña</Button>
              {u.lockedUntil ? (
                <Button onPress={() => act(call('users.unlock', { id: u.id }), `${u.name} ya puede entrar.`)}>Desbloquear</Button>
              ) : null}
              {u.id === operator.id ? null : u.active ? (
                <Button variant="danger" onPress={() => setDeactivating(u)}>Desactivar</Button>
              ) : (
                <Button onPress={() => act(call('users.setActive', { id: u.id, active: true }), `${u.name} está activo otra vez.`)}>Activar</Button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {editing ? (
        <UserDialog
          key={editing.kind === 'editar' ? editing.user.id : 'nuevo'}
          editing={editing}
          isSelf={editing.kind === 'editar' && editing.user.id === operator.id}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); reload(); }}
        />
      ) : null}
      {passwordFor ? (
        <PasswordDialog
          key={passwordFor.id}
          user={passwordFor}
          isSelf={passwordFor.id === operator.id}
          onClose={() => setPasswordFor(null)}
          onSaved={() => { setPasswordFor(null); toast.show('Contraseña guardada.'); reload(); }}
        />
      ) : null}
      <ConfirmDialog
        isOpen={deactivating !== null}
        title="Desactivar usuario"
        message={<>{deactivating?.name} ya no podrá entrar a la caja. Su historial se conserva y podrás activarlo otra vez.</>}
        confirmLabel="Desactivar"
        tone="danger"
        onCancel={() => setDeactivating(null)}
        onConfirm={() => {
          const target = deactivating;
          setDeactivating(null);
          if (target) act(call('users.setActive', { id: target.id, active: false }), `${target.name} quedó desactivado.`);
        }}
      />
    </div>
  );
}

function UserDialog({ editing, isSelf, onClose, onSaved }: {
  editing: NonNullable<Editing>;
  isSelf: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const user = editing.kind === 'editar' ? editing.user : null;
  const [name, setName] = useState(user?.name ?? '');
  const [role, setRole] = useState<'admin' | 'cajero'>(user?.role ?? 'cajero');
  const [password, setPassword] = useState('');
  const toast = useToast();
  const [mobile, setMobile] = useState(user?.mobileAccess ?? false);
  const [mobilePassword, setMobilePassword] = useState('');
  const [granted, setGranted] = useState<ReadonlySet<Permission>>(
    new Set(user ? (user.permissions as Permission[]) : defaultCashierPermissions()),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const groups = [...new Set(grantableToCashier().map((p) => PERMISSIONS[p].group))];
  const toggle = (p: Permission, on: boolean) => setGranted((prev) => {
    const next = new Set(prev);
    if (on) next.add(p); else next.delete(p);
    return next;
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const permissions = role === 'cajero' ? [...granted] : [];
      let id: string;
      if (user) {
        await call('users.update', { id: user.id, name, ...(isSelf ? {} : { role }), permissions });
        id = user.id;
      } else {
        id = (await call('users.create', { name, role, password, permissions })).id;
      }
      // El acceso desde el celular es aparte: pide contraseña y nube. Si falla, lo demás ya quedó guardado.
      const grantMobile = mobile && (user === null || !user.mobileAccess);
      const revokeMobile = !mobile && user?.mobileAccess === true;
      if (grantMobile || revokeMobile) {
        try {
          await call('users.setMobileAccess', grantMobile ? { id, enabled: true, password: user ? mobilePassword : password } : { id, enabled: false });
        } catch (err) {
          if (user === null) {
            // El usuario ya se creó: se cierra el diálogo y se avisa qué falta.
            toast.show(`Se creó a ${name.trim()}, pero no se pudo dar acceso desde el celular: ${errorMessage(err)}`, 'error');
            onSaved();
            return;
          }
          setError(`Se guardaron los cambios, pero no el acceso desde el celular: ${errorMessage(err)}`);
          setBusy(false);
          return;
        }
      }
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <AppDialog
      title={user ? `Editar a ${user.name}` : 'Nuevo usuario'}
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      actions={(
        <>
          <Button onPress={onClose} isDisabled={busy}>Cancelar</Button>
          <Button type="submit" form="user-form" variant="primary" isDisabled={busy}>Guardar</Button>
        </>
      )}
    >
      <form id="user-form" className="user-form" onSubmit={(e) => { void submit(e); }} noValidate>
        <TextField label="Nombre" value={name} onChange={setName} autoFocus />
        {user ? null : (
          <TextField
            label={mobile ? 'Contraseña' : 'Contraseña temporal'}
            description={mobile
              ? 'De 8 a 64 caracteres. Sirve en la caja y en el celular. Para cambiarla después hace falta internet.'
              : 'De 6 a 64 caracteres. La persona la cambia al entrar.'}
            type="password"
            value={password}
            onChange={setPassword}
          />
        )}
        <label className="pos-field">
          <span className="pos-label">Rol</span>
          <select className="pos-input" value={role} disabled={isSelf} onChange={(e) => setRole(e.target.value === 'admin' ? 'admin' : 'cajero')}>
            <option value="cajero">Cajero</option>
            <option value="admin">Administrador</option>
          </select>
        </label>

        {role === 'admin' ? (
          <p className="muted">El administrador puede hacerlo todo.</p>
        ) : (
          <fieldset className="perm-groups">
            <legend className="pos-label">Qué puede hacer</legend>
            <p className="muted small">Todos los cajeros pueden vender, cobrar y abrir la caja. Productos, inventario, bitácora y usuarios son solo del administrador.</p>
            {groups.map((group) => (
              <div key={group} className="perm-group">
                <strong>{group}</strong>
                {grantableToCashier().filter((p) => PERMISSIONS[p].group === group).map((p) => (
                  <label key={p} className="check">
                    <input type="checkbox" checked={granted.has(p)} onChange={(e) => toggle(p, e.target.checked)} />
                    <span>{PERMISSIONS[p].label}</span>
                  </label>
                ))}
              </div>
            ))}
          </fieldset>
        )}

        <label className="check">
          <input type="checkbox" checked={mobile} onChange={(e) => setMobile(e.target.checked)} />
          <span>Acceso desde el celular</span>
        </label>
        {mobile && user && !user.mobileAccess ? (
          <TextField
            label="Contraseña para el celular"
            description="De 8 a 64 caracteres. Será también su contraseña de la caja. Hace falta internet."
            type="password"
            value={mobilePassword}
            onChange={setMobilePassword}
          />
        ) : null}
        {!mobile && user?.mobileAccess ? (
          <p className="muted small">Dejará de entrar desde el celular. Si no hay internet, se aplica en cuanto vuelva.</p>
        ) : null}
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </form>
    </AppDialog>
  );
}

function PasswordDialog({ user, isSelf, onClose, onSaved }: {
  user: UserSummary;
  isSelf: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await call('users.setPassword', { id: user.id, password });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <AppDialog
      title={`Contraseña de ${user.name}`}
      isOpen
      onOpenChange={(open) => { if (!open) onClose(); }}
      actions={(
        <>
          <Button onPress={onClose} isDisabled={busy}>Cancelar</Button>
          <Button type="submit" form="password-form" variant="primary" isDisabled={busy}>Guardar contraseña</Button>
        </>
      )}
    >
      <form id="password-form" className="user-form" onSubmit={(e) => { void submit(e); }} noValidate>
        <TextField
          label="Contraseña nueva"
          description={user.mobileAccess
            ? 'De 8 a 64 caracteres. Se cambia en la caja y en el celular, y hace falta internet.'
            : isSelf ? 'De 6 a 64 caracteres.' : 'De 6 a 64 caracteres. Será temporal: la persona la cambia al entrar.'}
          type="password"
          value={password}
          onChange={setPassword}
          autoFocus
        />
        {error ? <p className="form-error" role="alert">{error}</p> : null}
      </form>
    </AppDialog>
  );
}
