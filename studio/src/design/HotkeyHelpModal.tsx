import React from 'react';
import { ModalShell } from './ModalShell.tsx';
import { useHotkeys } from './useHotkeys.ts';

export interface HotkeyHelpModalProps {
  open: boolean;
  onClose: () => void;
}

const SECTIONS = [
  {
    title: 'Navigation',
    rows: [
      ['0', 'Open Project Home (Dailies Feed)'],
      ['Q', 'Open Review & Notes (Director Triage Desk)'],
      ['1 – 9', 'Switch active workspaces (Assets, Tuning, World & Scene, Labs, Captures)'],
      [',', 'Open Studio & Asset Settings'],
      ['/', 'Focus search / filter input'],
      ['?', 'Toggle this shortcuts guide'],
      ['Esc', 'Close drawers, popovers, or fullscreen preview'],
    ],
  },
  {
    title: 'Review & Verdicts',
    rows: [
      ['J / ↓', 'Next item'],
      ['K / ↑', 'Previous item'],
      ['A', 'Mark Approved (or Resolved in Captures)'],
      ['E', 'Mark Edit (or Flag Open in Captures)'],
      ['R', 'Mark Redo (Assets, Tuning & Labs)'],
      ['D', 'Mark Deferred (Assets, Tuning & Labs)'],
    ],
  },
  {
    title: 'Visual, Audio & Timelines',
    rows: [
      ['F', 'Toggle fullscreen Lightbox'],
      ['T', 'Toggle 2×2 tile-seam preview'],
      ['C', 'Cycle stage backdrop (checker / dark / crypt / light)'],
      ['Space', 'Play / pause audio, sprite clip, or combat scrubber'],
      ['← / →', 'Step single animation or combat frame'],
      ['L', 'Toggle seamless loop playback'],
    ],
  },
  {
    title: 'Captures & Cropping',
    rows: [
      ['X / H', 'Switch between Crop & Comment tool and Pan tool'],
      ['Space + Drag', 'Temporarily pan canvas while in Crop tool'],
      ['Cmd/Ctrl + Enter', 'Save active crop annotation comment'],
      ['\\ / F10', 'Trigger live capture (\\ silent, F10 pause + snap; customizable in Captures → Hotkeys)'],
    ],
  },
];

export const HotkeyHelpModal: React.FC<HotkeyHelpModalProps> = ({ open, onClose }) => {
  useHotkeys({ Escape: onClose, '?': onClose }, open);
  if (!open) return null;

  return (
    <ModalShell
      onClose={onClose}
      ariaLabelledBy="hotkey-help-title"
      width={540}
      maxWidth="92vw"
      zIndex={100}
      panelStyle={{ padding: 18, display: 'block' }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <strong id="hotkey-help-title" style={{ fontSize: 15 }}>Mise Maker Keyboard Shortcuts</strong>
        <button onClick={onClose}>Close <span className="kbd">Esc</span></button>
      </div>
      <div style={{ color: 'var(--text-muted)', fontSize: 12, marginBottom: 14 }}>
        All shortcuts automatically pause while typing inside text inputs or notes.
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {SECTIONS.map((sec) => (
          <div key={sec.title}>
            <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--accent-text)', marginBottom: 6 }}>
              {sec.title}
            </div>
              <div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', rowGap: 5, columnGap: 10 }}>
                {sec.rows.map(([k, desc]) => (
                  <React.Fragment key={k}>
                    <span><span className="kbd">{k}</span></span>
                    <span style={{ color: 'var(--text-secondary)' }}>{desc}</span>
                  </React.Fragment>
                ))}
              </div>
            </div>
          ))}
      </div>
    </ModalShell>
  );
};
