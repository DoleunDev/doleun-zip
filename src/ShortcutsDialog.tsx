import { useEffect, useRef, type KeyboardEvent } from 'react';
import { SHORTCUT_GROUPS } from './shortcuts';

interface ShortcutsDialogProps {
  onClose: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ShortcutsDialog({ onClose }: ShortcutsDialogProps) {
  const dialogRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === dialog || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
      return;
    }
    if (active === last || active === dialog || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      className="dialog-backdrop shortcuts-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="conflict-dialog shortcuts-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-title"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <div className="shortcuts-header">
          <h1 id="shortcuts-title">단축키</h1>
          <button type="button" className="secondary-button" onClick={onClose}>
            닫기
          </button>
        </div>
        {SHORTCUT_GROUPS.map((group) => (
          <div
            key={group.id}
            className="shortcuts-group"
            role="group"
            aria-label={`${group.title} 단축키`}
          >
            <h2>{group.title}</h2>
            <ul className="shortcuts-list">
              {group.items.map((item, itemIndex) => (
                <li key={`${group.id}-${itemIndex}`} className="shortcuts-item">
                  <span className="shortcut-keys">
                    {item.keys.map((key) => (
                      <kbd key={key} className="shortcut-key">
                        {key}
                      </kbd>
                    ))}
                  </span>
                  <span className="shortcut-description">{item.description}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </div>
  );
}
