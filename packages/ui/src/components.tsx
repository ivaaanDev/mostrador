import { useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import {
  Button as RacButton, Dialog, FieldError, Heading, Input, Label, Modal, ModalOverlay, Text,
  TextField as RacTextField, type ButtonProps as RacButtonProps, type TextFieldProps as RacTextFieldProps,
} from 'react-aria-components';

// ------------------------------------------------------------ Kbd

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="pos-kbd">{children}</kbd>;
}

// ------------------------------------------------------------ Button

export interface ButtonProps extends Omit<RacButtonProps, 'className' | 'children' | 'style'> {
  readonly variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  readonly size?: 'md' | 'lg';
  /** Atajo que se muestra en el botón, como en los POS de mostrador ("F12"). No registra la tecla. */
  readonly shortcut?: string;
  readonly children: ReactNode;
}

export function Button({ variant = 'secondary', size = 'md', shortcut, children, ...rest }: ButtonProps) {
  return (
    <RacButton {...rest} className="pos-button" data-variant={variant} data-size={size}>
      {children}
      {shortcut ? <Kbd>{shortcut}</Kbd> : null}
    </RacButton>
  );
}

// ------------------------------------------------------------ TextField

export interface TextFieldProps extends Omit<RacTextFieldProps, 'className' | 'children' | 'style'> {
  readonly label: string;
  readonly description?: string;
  readonly errorMessage?: string;
  readonly placeholder?: string;
  readonly inputMode?: 'text' | 'numeric' | 'decimal' | 'search';
  /** Campo donde el escáner puede escribir (búsqueda, código de barras). Ver docs/decisiones. */
  readonly scanTarget?: boolean;
  readonly inputRef?: Ref<HTMLInputElement>;
}

export function TextField({
  label, description, errorMessage, placeholder, inputMode, scanTarget, inputRef, ...rest
}: TextFieldProps) {
  return (
    <RacTextField {...rest} isInvalid={Boolean(errorMessage) || rest.isInvalid} className="pos-field">
      <Label className="pos-label">{label}</Label>
      <Input
        ref={inputRef}
        className="pos-input"
        placeholder={placeholder}
        inputMode={inputMode}
        data-scan={scanTarget ? 'field' : rest.type === 'password' ? 'off' : undefined}
        autoComplete="off"
        spellCheck={false}
      />
      {description ? <Text slot="description" className="pos-description">{description}</Text> : null}
      <FieldError className="pos-error">{errorMessage}</FieldError>
    </RacTextField>
  );
}

// ------------------------------------------------------------ Dialog
// Única forma de mostrar una ventana emergente. alert(), confirm() y prompt() están prohibidos
// (rompen el foco de la ventana en Windows). React Aria atrapa el foco adentro y lo regresa al cerrar.

export interface AppDialogProps {
  readonly title: string;
  readonly isOpen: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  /** Cerrar con clic afuera. Esc siempre cierra salvo que se desactive. */
  readonly isDismissable?: boolean;
  readonly isKeyboardDismissDisabled?: boolean;
  readonly role?: 'dialog' | 'alertdialog';
}

export function AppDialog({
  title, isOpen, onOpenChange, children, actions, isDismissable = false, isKeyboardDismissDisabled = false, role = 'dialog',
}: AppDialogProps) {
  return (
    <ModalOverlay
      className="pos-overlay"
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable={isDismissable}
      isKeyboardDismissDisabled={isKeyboardDismissDisabled}
    >
      <Modal className="pos-modal">
        <Dialog className="pos-dialog" role={role}>
          <div className="pos-dialog-body">
            <Heading slot="title" className="pos-dialog-title">{title}</Heading>
            {children}
          </div>
          {actions ? <div className="pos-dialog-actions">{actions}</div> : null}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export interface ConfirmDialogProps {
  readonly isOpen: boolean;
  readonly title: string;
  readonly message: ReactNode;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  readonly tone?: 'primary' | 'danger';
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/** Reemplazo de confirm(). El botón dice exactamente lo que hace ("Cancelar venta", no "Aceptar"). */
export function ConfirmDialog({
  isOpen, title, message, confirmLabel, cancelLabel = 'Volver', tone = 'primary', onConfirm, onCancel,
}: ConfirmDialogProps) {
  return (
    <AppDialog
      title={title}
      isOpen={isOpen}
      onOpenChange={(open) => { if (!open) onCancel(); }}
      role="alertdialog"
      actions={(
        <>
          <Button onPress={onCancel}>{cancelLabel}</Button>
          <Button variant={tone} onPress={onConfirm} autoFocus>{confirmLabel}</Button>
        </>
      )}
    >
      <div>{message}</div>
    </AppDialog>
  );
}

// ------------------------------------------------------------ PinPad

export interface PinPadProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: (value: string) => void;
  readonly maxLength?: number;
  readonly label: string;
  readonly isDisabled?: boolean;
}

export function PinPad({ value, onChange, onSubmit, maxLength = 6, label, isDisabled = false }: PinPadProps) {
  // Valor al instante: si llegan varias teclas antes de que React vuelva a renderizar (PC lenta, ráfaga),
  // `value` sigue viejo y se perderían dígitos. La referencia se adelanta en cada tecla y se alinea al renderizar.
  const current = useRef(value);
  useEffect(() => { current.current = value; }, [value]);
  const change = (next: string) => { current.current = next; onChange(next); };

  // Teclado físico: dígitos, Retroceso y Enter mientras el teclado de PIN esté en pantalla.
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (isDisabled || e.ctrlKey || e.altKey || e.metaKey) return;
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      if (current.current.length < maxLength) change(current.current + e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      change(current.current.slice(0, -1));
    } else if (e.key === 'Enter' && current.current.length >= 4) {
      e.preventDefault();
      onSubmit(current.current);
    }
  });
  // useLayoutEffect: el listener ya existe cuando el teclado se ve en pantalla. Con useEffect corre después de pintar
  // y, en una PC lenta, las primeras teclas de una ráfaga se perdían.
  useLayoutEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const press = (digit: string) => { if (current.current.length < maxLength) change(current.current + digit); };

  return (
    <div className="pos-pin" role="group" aria-label={label} data-scan="off">
      <div className="pos-pin-dots" aria-label={`${value.length} dígitos escritos`}>
        {Array.from({ length: Math.max(4, value.length) }, (_, i) => (
          <span key={i} data-filled={i < value.length ? '' : undefined} />
        ))}
      </div>
      <div className="pos-pin-grid">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <Button key={d} onPress={() => press(d)} isDisabled={isDisabled} excludeFromTabOrder>{d}</Button>
        ))}
        <Button onPress={() => change(current.current.slice(0, -1))} isDisabled={isDisabled} aria-label="Borrar" excludeFromTabOrder>←</Button>
        <Button onPress={() => press('0')} isDisabled={isDisabled} excludeFromTabOrder>0</Button>
        <Button variant="primary" onPress={() => onSubmit(value)} isDisabled={isDisabled || value.length < 4}>Entrar</Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ StatusBar

export function StatusBar({ children }: { children: ReactNode }) {
  return <footer className="pos-statusbar">{children}</footer>;
}

export function StatusItem({ tone = 'neutral', children }: { tone?: 'ok' | 'warn' | 'error' | 'neutral'; children: ReactNode }) {
  return <span className="pos-status" data-tone={tone}>{children}</span>;
}

export function StatusSpacer() {
  return <span className="pos-statusbar-spacer" />;
}
