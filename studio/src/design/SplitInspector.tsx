import React from 'react';

export interface SplitInspectorProps {
  left: React.ReactNode;
  center: React.ReactNode;
  right?: React.ReactNode;
  leftWidth?: number;
  rightWidth?: number;
}

export const SplitInspector: React.FC<SplitInspectorProps> = ({
  left,
  center,
  right,
  leftWidth = 300,
  rightWidth = 330,
}) => {
  const trackVars = {
    '--split-left': `${leftWidth}px`,
    '--split-right': `${rightWidth}px`,
  } as React.CSSProperties;

  return (
    <div
      className={right ? 'split-inspector' : 'split-inspector no-right'}
      style={trackVars}
    >
      <aside
        style={{
          borderRight: '1px solid var(--border-subtle)',
          background: 'var(--bg-panel)',
          overflowY: 'auto',
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {left}
      </aside>
      <main
        style={{
          minWidth: 0,
          minHeight: 0,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          background: 'var(--bg-app)',
        }}
      >
        {center}
      </main>
      {right && (
        <aside
          style={{
            borderLeft: '1px solid var(--border-subtle)',
            background: 'var(--bg-panel)',
            overflowY: 'auto',
            minWidth: 0,
            minHeight: 0,
          }}
        >
          {right}
        </aside>
      )}
    </div>
  );
};
