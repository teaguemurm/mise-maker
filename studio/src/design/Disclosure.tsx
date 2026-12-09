import React, { useState } from 'react';

export interface DisclosureProps {
  title?: string;
  defaultOpen?: boolean;
  children: React.ReactNode;
}

export const Disclosure: React.FC<DisclosureProps> = ({
  title = 'Technical Details',
  defaultOpen = false,
  children,
}) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: 8 }}>
      <button
        className="ghost"
        onClick={() => setOpen((v) => !v)}
        style={{
          width: '100%',
          justifyContent: 'space-between',
          padding: '4px 2px',
          fontSize: 11,
          color: 'var(--text-muted)',
        }}
      >
        <span>{title}</span>
        <span>{open ? '▾' : '▸'}</span>
      </button>
      {open && <div style={{ marginTop: 8 }}>{children}</div>}
    </div>
  );
};
