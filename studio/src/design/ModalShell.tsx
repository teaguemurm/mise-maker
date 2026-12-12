import React from 'react';

export interface ModalShellProps {
  onClose: () => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  width?: number;
  maxWidth?: string;
  maxHeight?: string;
  zIndex?: number;
  padding?: number;
  dataTestId?: string;
  panelStyle?: React.CSSProperties;
  children: React.ReactNode;
}

/**
 * Shared accessible modal overlay + dialog container for studio modals.
 * Standardizes role="dialog", aria-modal="true", theme-aware scrim/shadow,
 * and backdrop click dismissal.
 */
export const ModalShell: React.FC<ModalShellProps> = ({
  onClose,
  ariaLabel,
  ariaLabelledBy,
  width = 540,
  maxWidth = '94vw',
  maxHeight,
  zIndex = 110,
  padding = 16,
  dataTestId,
  panelStyle,
  children,
}) => {
  return (
    <div
      data-testid={dataTestId}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex,
        background: 'var(--backdrop-scrim)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding,
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onClick={(e) => e.stopPropagation()}
        style={{
          width,
          maxWidth,
          maxHeight,
          background: 'var(--bg-panel)',
          border: '1px solid var(--border-strong)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: 'var(--shadow-modal)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          ...panelStyle,
        }}
      >
        {children}
      </div>
    </div>
  );
};
