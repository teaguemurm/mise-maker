import React from 'react';
import type { ProjectsApi } from './useProjects.ts';

export interface WelcomeScreenProps {
  projectsApi: ProjectsApi;
  onOpenNewGame: () => void;
  onOpenAttachProject: () => void;
  onSwitchProject: (gameDir: string) => Promise<void>;
}

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  projectsApi,
  onOpenNewGame,
  onOpenAttachProject,
  onSwitchProject,
}) => {
  return (
    <div
      style={{
        minHeight: '100vh',
        background: 'var(--bg-base)',
        color: 'var(--text-primary)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        style={{
          width: 760,
          maxWidth: '100%',
          display: 'flex',
          flexDirection: 'column',
          gap: 20,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                display: 'inline-block',
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: 'var(--accent)',
              }}
            />
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Director&apos;s Console
            </span>
          </div>
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 700, letterSpacing: '-0.02em' }}>
            Agent-Native Game Studio
          </h1>
          <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.55, maxWidth: 640 }}>
            Works with any coding agent — <strong>Claude Code</strong>, <strong>Cursor</strong>,{' '}
            <strong>Codex</strong>, or <strong>Antigravity</strong>. Create a new project or attach an existing repo
            to scaffold baseline <span className="mono">AGENTS.md</span> / <span className="mono">CLAUDE.md</span>{' '}
            files, review assets &amp; playtest captures, and evolve custom studio tabs per game.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 12 }}>
          <button
            type="button"
            onClick={onOpenNewGame}
            style={{
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 8,
              padding: 18,
              textAlign: 'left',
              background: 'var(--bg-panel)',
              border: '1px solid rgba(240, 136, 62, 0.5)',
              borderRadius: 'var(--radius-lg)',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
              <strong style={{ fontSize: 15, color: 'var(--accent)' }}>+ Create New Game</strong>
              <span className="pill pill-approved" style={{ fontSize: 10 }}>TS + Phaser / Bevy</span>
            </div>
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Scaffold <span className="mono">studio.config.json</span>, <span className="mono">AGENTS.md</span>,{' '}
              <span className="mono">CLAUDE.md</span>, optional local asset library inventory, and copy a kickoff prompt
              into your coding agent.
            </span>
          </button>

          <button
            type="button"
            onClick={onOpenAttachProject}
            style={{
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 8,
              padding: 18,
              textAlign: 'left',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-strong)',
              borderRadius: 'var(--radius-lg)',
              cursor: 'pointer',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
              <strong style={{ fontSize: 15, color: 'var(--text-primary)' }}>Attach Existing Project</strong>
              <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Non-destructive</span>
            </div>
            <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
              Point at an existing game folder to auto-detect engine, assets, and data, add non-destructive docs, and
              get a tailored integration prompt.
            </span>
          </button>
        </div>

        {projectsApi.projects.length > 0 && (
          <div
            style={{
              padding: 14,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <strong style={{ fontSize: 12, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Recent Projects
            </strong>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {projectsApi.projects.map((p) => (
                <button
                  key={p.gameDir}
                  type="button"
                  className="ghost"
                  onClick={() => void onSwitchProject(p.gameDir)}
                  style={{
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm)',
                    textAlign: 'left',
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <strong style={{ fontSize: 13 }}>{p.title}</strong>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {p.gameDir}
                    </span>
                  </div>
                  <span className="mono" style={{ fontSize: 11, color: 'var(--accent-cyan)' }}>
                    Open →
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {projectsApi.unattachedSiblings.length > 0 && (
          <div
            style={{
              padding: 14,
              borderRadius: 'var(--radius-md)',
              background: 'var(--bg-panel)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <strong style={{ fontSize: 12, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Detected Folders Nearby (Click Attach Above)
            </strong>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {projectsApi.unattachedSiblings.map((sib) => (
                <span
                  key={sib.gameDir}
                  className="mono"
                  style={{
                    fontSize: 11,
                    padding: '4px 8px',
                    borderRadius: 'var(--radius-sm)',
                    background: 'var(--bg-elevated)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {sib.name} ({sib.detectedEngine})
                </span>
              ))}
            </div>
          </div>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 10,
            paddingTop: 4,
          }}
        >
          {[
            ['1. Scaffold', 'Create or attach a folder to write studio.config.json & AGENTS.md / CLAUDE.md.'],
            ['2. Paste Prompt', 'Copy the tailored kickoff or integration prompt into your coding harness.'],
            ['3. Mutate Tabs', 'Ask your agent to build per-game tabs in .director/tabs/*.tsx — live hot-reloaded.'],
          ].map(([title, desc]) => (
            <div
              key={title}
              style={{
                padding: '10px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <strong style={{ fontSize: 12 }}>{title}</strong>
              <span style={{ fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.4 }}>{desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
