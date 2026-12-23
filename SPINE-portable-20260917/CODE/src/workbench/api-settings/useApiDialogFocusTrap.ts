import { useLayoutEffect, useRef, type RefObject } from 'react';

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

interface DialogStackEntry {
  id: symbol;
  element: HTMLElement;
}

const dialogStack: DialogStackEntry[] = [];
const returnTargetByDialog = new WeakMap<HTMLElement, HTMLElement | null>();

function topDialog(): DialogStackEntry | undefined {
  return dialogStack.at(-1);
}

function focusableElements(dialog: HTMLElement): HTMLElement[] {
  return [...dialog.querySelectorAll<HTMLElement>(focusableSelector)].filter((element) => {
    if (element.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
    const style = window.getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

/**
 * Owns the keyboard lifecycle for one API settings modal. A small stack keeps
 * nested dialogs from sharing Escape or Tab with the dialog beneath them.
 */
export function useApiDialogFocusTrap<T extends HTMLElement>(
  onClose: () => void,
  returnFocus?: () => HTMLElement | null,
): RefObject<T | null> {
  const dialogRef = useRef<T>(null);
  const closeRef = useRef(onClose);
  const returnFocusRef = useRef(returnFocus);
  closeRef.current = onClose;
  returnFocusRef.current = returnFocus;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const priorFocus = returnTargetByDialog.has(dialog)
      ? returnTargetByDialog.get(dialog) ?? null
      : activeElement && !dialog.contains(activeElement)
        ? activeElement
        : null;
    returnTargetByDialog.set(dialog, priorFocus);
    const entry: DialogStackEntry = { id: Symbol('api-dialog'), element: dialog };
    dialogStack.push(entry);

    const focusInitial = () => {
      if (topDialog()?.id !== entry.id || !dialog.isConnected) return;
      const preferred = dialog.querySelector<HTMLElement>('[data-dialog-initial-focus]');
      (preferred ?? focusableElements(dialog)[0] ?? dialog).focus();
    };
    focusInitial();

    const onKeyDown = (event: KeyboardEvent) => {
      if (topDialog()?.id !== entry.id) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = focusableElements(dialog);
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable.at(-1)!;
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const index = dialogStack.findIndex((candidate) => candidate.id === entry.id);
      if (index >= 0) dialogStack.splice(index, 1);
      queueMicrotask(() => {
        const target = returnFocusRef.current?.() ?? priorFocus;
        const currentTop = topDialog();
        if (target?.isConnected && (!currentTop || currentTop.element.contains(target))) target.focus();
      });
    };
  }, []);

  return dialogRef;
}
