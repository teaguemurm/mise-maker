import React, { useId } from 'react';

export type MiseMood = 'default' | 'live' | 'approve' | 'inspect' | 'redo' | 'wrap' | 'alarm';

export interface MiseMascotProps {
  mood?: MiseMood;
  size?: number;
  title?: string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Mise — Mise Maker's refined, subtly fussy stage-director mouse mascot.
 * Hand-crafted 3/4-profile mid-century screenprint SVG across 6 contextual moods,
 * with an automatic simplified cut-down below 20px for crisp micro/favicon rendering.
 */
export const MiseMascot: React.FC<MiseMascotProps> = ({
  mood = 'default',
  size = 32,
  title,
  className,
  style,
}) => {
  const clipId = useId();
  const isTiny = size <= 20;

  if (isTiny) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        data-mise-mood={mood}
        className={className}
        style={{ display: 'block', flexShrink: 0, ...style }}
        role={title ? 'img' : undefined}
        aria-label={title}
        aria-hidden={title ? undefined : true}
      >
        {title && <title>{title}</title>}
        <rect x="2" y="2" width="60" height="60" rx="14" fill="#1e1f24" />
        <path d="M36 16 C39 8.5, 49.5 9.5, 48.5 18.5 C48 22.5, 44 25.5, 40 24.5 Z" fill="#ebe4d6" />
        <path
          d="M19 26 C20 18.5, 36 17.5, 42 24.5 C45 27.8, 49.5 30.5, 52.8 33.2 C54.2 34.5, 53.5 37.2, 50.8 38.2 C46.5 39.8, 42 42.2, 37 45.2 C30.5 48.5, 20.5 46.8, 18.5 38.5 C17 33.5, 18 29, 19 26 Z"
          fill="#f4efe6"
        />
        <path d="M22.5 25 C17 12, 5.5 16, 7.8 27.5 C9.2 34.2, 16 37.5, 21.8 34.5 Z" fill="#f4efe6" />
        <path
          d="M17.5 20 C20 10.5, 37 8.5, 45.5 16 C47 17.8, 45.5 21, 41 21.8 C33.5 23, 22 23.5, 17.5 20 Z"
          fill="#e63946"
        />
        <circle cx="31.5" cy="31" r="2.8" fill="#141416" />
        <circle cx="40.5" cy="30.8" r="2.6" fill="#141416" />
        <ellipse cx="52.4" cy="34.6" rx="4.5" ry="3.4" fill="#e63946" />
      </svg>
    );
  }

  const borderStroke =
    mood === 'approve'
      ? 'rgba(82, 196, 125, 0.52)'
      : mood === 'wrap'
        ? 'rgba(78, 205, 196, 0.45)'
        : mood === 'inspect'
          ? 'rgba(244, 196, 48, 0.5)'
          : mood === 'redo' || mood === 'alarm'
            ? 'rgba(230, 57, 70, 0.58)'
            : 'rgba(244, 239, 230, 0.16)';

  const bodyTransform =
    mood === 'redo'
      ? 'translate(-5, 0) scale(0.94)'
      : mood === 'wrap'
        ? 'translate(-5, 0) scale(0.95)'
        : mood === 'alarm'
          ? 'translate(-2, 1) scale(0.96)'
          : undefined;

  const beretTransform = mood === 'alarm' ? 'rotate(-8 31 18)' : undefined;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      data-mise-mood={mood}
      className={className}
      style={{ display: 'block', flexShrink: 0, ...style }}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {title && <title>{title}</title>}
      <rect x="2" y="2" width="60" height="60" rx="14" fill="#1e1f24" stroke={borderStroke} strokeWidth="1.6" />
      <clipPath id={clipId}>
        <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="13.25" />
      </clipPath>

      <g clipPath={`url(#${clipId})`}>
        {/* Background mood accents */}
        {mood === 'live' && <circle cx="53" cy="12" r="4.5" fill="#e63946" className="mise-on-air-dot" />}
        {mood === 'approve' && (
          <polygon
            points="52,9 54,14 59,13.5 55,17 56.8,22 52.2,19.2 48.5,22.2 49.4,17.4 45.5,14.2 50.4,14"
            fill="#f4c430"
          />
        )}
        {mood === 'alarm' && (
          <>
            <polygon points="52,9 56.5,9 55.2,21 53.3,21" fill="#e63946" />
            <circle cx="54.2" cy="25" r="2.2" fill="#e63946" />
          </>
        )}

        <g transform={bodyTransform}>
          {/* Director Jacket + Signal-Red Turtleneck */}
          <path
            d="M10 66 L15 48 L24 45 L39 45 L47 50 L50 66 Z"
            fill="#f4efe6"
            stroke="#141416"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M24 45 L30.5 59 L38 46 Z"
            fill="#e63946"
            stroke="#141416"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            d="M20 47 L27 60 L21.5 58 L17.5 51.5 Z"
            fill="#f4efe6"
            stroke="#141416"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path
            d="M40 47 L34.5 60 L40 58 L43 51.5 Z"
            fill="#f4efe6"
            stroke="#141416"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />

          {/* Back Ear */}
          <path
            d="M36 16 C39 8.5, 49.5 9.5, 48.5 18.5 C48 22.5, 44 25.5, 40 24.5 Z"
            fill="#ebe4d6"
            stroke="#141416"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />

          {/* 3/4 Head & Snout */}
          <path
            d="M19 26 C20 18.5, 36 17.5, 42 24.5 C45 27.8, 49.5 30.5, 52.8 33.2 C54.2 34.5, 53.5 37.2, 50.8 38.2 C46.5 39.8, 42 42.2, 37 45.2 C30.5 48.5, 20.5 46.8, 18.5 38.5 C17 33.5, 18 29, 19 26 Z"
            fill="#f4efe6"
            stroke="#141416"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />

          {/* Front Ear */}
          <path
            d="M22.5 25 C17 12, 5.5 16, 7.8 27.5 C9.2 34.2, 16 37.5, 21.8 34.5 Z"
            fill="#f4efe6"
            stroke="#141416"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path
            d="M18.5 27.5 C15.2 24.5, 12.2 26, 13.8 29.5 C15 31.8, 18 31.8, 19.5 30.2"
            stroke="#141416"
            strokeWidth="1.6"
            strokeLinecap="round"
            fill="none"
          />

          {/* Signal-Red Beret + Stem */}
          <g transform={beretTransform}>
            <path d="M29.5 12.8 L31 8.5" stroke="#e63946" strokeWidth="2.6" strokeLinecap="round" />
            <path
              d="M18.5 19.8 C20.5 11.5, 36.5 9.5, 44.5 16.2 C46.2 17.8, 45 20.8, 41 21.4 C33.8 22.5, 22.5 23.2, 18.5 19.8 Z"
              fill="#e63946"
              stroke="#141416"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <path d="M21.8 20.2 C29 19.2, 37 18.8, 43 19.6" stroke="#141416" strokeWidth="1.2" fill="none" />
          </g>

          {/* Facial Expressions by Mood */}
          {(mood === 'default' || mood === 'live') && (
            <>
              <ellipse cx="30.2" cy="30.8" rx="3.3" ry="3.6" fill="#ffffff" stroke="#141416" strokeWidth="1.5" />
              <circle cx="31.6" cy="30.2" r="1.65" fill="#141416" />
              <circle cx="32.2" cy="29.4" r="0.6" fill="#ffffff" />
              <ellipse cx="39.8" cy="30.6" rx="2.9" ry="3.2" fill="#ffffff" stroke="#141416" strokeWidth="1.5" />
              <circle cx="41.1" cy="30" r="1.5" fill="#141416" />
              <circle cx="41.6" cy="29.3" r="0.55" fill="#ffffff" />
              <path d="M26 25.4 Q29.8 22.8 33.8 25.2" stroke="#141416" strokeWidth="1.7" strokeLinecap="round" fill="none" />
              <path d="M36.8 26.4 Q39.8 25.2 42.6 26.2" stroke="#141416" strokeWidth="1.5" strokeLinecap="round" fill="none" />
              <path d="M37 39.8 C40 41.2, 44 40.4, 46.5 38.6" stroke="#141416" strokeWidth="1.6" strokeLinecap="round" fill="none" />
            </>
          )}

          {mood === 'approve' && (
            <>
              <path d="M27.5 31.2 C29.2 28.2, 33.2 28.2, 34.8 31.2" stroke="#141416" strokeWidth="2.1" strokeLinecap="round" fill="none" />
              <path d="M37.2 30.8 C38.8 28, 42.2 28, 43.5 30.8" stroke="#141416" strokeWidth="2.1" strokeLinecap="round" fill="none" />
              <path d="M36 40 C39.8 42.2, 44.2 41.2, 46.8 38.8" stroke="#141416" strokeWidth="1.7" strokeLinecap="round" fill="none" />
              <path d="M51 37.6 L58.5 36.2 M50 39.8 L57.5 41.2" stroke="#f4efe6" strokeOpacity="0.72" strokeWidth="1.3" strokeLinecap="round" />
            </>
          )}

          {mood === 'inspect' && (
            <>
              <ellipse cx="42.5" cy="30.6" rx="2.1" ry="2.5" fill="#141416" />
              <circle cx="43.1" cy="29.8" r="0.75" fill="#ffffff" />
              <path d="M39.8 26.6 Q42.4 25.6 44.6 26.8" stroke="#141416" strokeWidth="1.4" strokeLinecap="round" fill="none" />
              <path d="M38.5 40.4 Q41.5 39.8 44.5 40.6" stroke="#141416" strokeWidth="1.5" strokeLinecap="round" fill="none" />
            </>
          )}

          {mood === 'redo' && (
            <>
              <path d="M26 28.2 L32.5 31 L27 32.5" stroke="#141416" strokeWidth="2" strokeLinecap="round" fill="none" />
              <path d="M40.5 27.8 L35.5 30.8 L40.5 32" stroke="#141416" strokeWidth="2" strokeLinecap="round" fill="none" />
              <ellipse cx="41.5" cy="39" rx="3.2" ry="3.8" fill="#141416" />
              <ellipse cx="41.5" cy="40.8" rx="1.9" ry="1.5" fill="#e63946" />
            </>
          )}

          {mood === 'wrap' && (
            <>
              <path d="M27.5 30.5 C29.2 32.5, 33 32.5, 34.6 30.5" stroke="#141416" strokeWidth="2" strokeLinecap="round" fill="none" />
              <path d="M37.2 30.2 C38.8 32.2, 42.2 32.2, 43.5 30.2" stroke="#141416" strokeWidth="2" strokeLinecap="round" fill="none" />
              <path d="M37 39.5 C40.5 41.2, 44 40.2, 46 38.6" stroke="#141416" strokeWidth="1.6" strokeLinecap="round" fill="none" />
            </>
          )}

          {mood === 'alarm' && (
            <>
              <path d="M27.5 31.5 C29.5 33.2, 33 33.2, 34.5 31.5" stroke="#141416" strokeWidth="1.9" strokeLinecap="round" fill="none" />
              <path d="M37.5 31.2 C39.5 32.8, 42.5 32.8, 43.8 31.2" stroke="#141416" strokeWidth="1.9" strokeLinecap="round" fill="none" />
              <path d="M38.5 40.5 Q42 38.8 45.8 40.8" stroke="#141416" strokeWidth="1.7" strokeLinecap="round" fill="none" />
            </>
          )}

          {/* Signal-Red Cherry Nose */}
          <ellipse cx="52.4" cy="34.6" rx="3" ry="2.3" fill="#e63946" stroke="#141416" strokeWidth="1.5" />

          {/* Default / Live Thoughtful Chin-Tap Paw */}
          {(mood === 'default' || mood === 'live') && (
            <>
              <path d="M33 64 L36 49 L43 49 L41 64 Z" fill="#f4efe6" stroke="#141416" strokeWidth="1.7" />
              <path
                d="M34 45.2 C34.5 42.2, 42.2 42.4, 43.2 45.8 C43.8 48.2, 40.5 50.4, 36.8 49.4 C34.4 48.8, 33.8 47, 34 45.2 Z"
                fill="#f4efe6"
                stroke="#141416"
                strokeWidth="1.6"
              />
              <path d="M37.5 43.2 L38 46.8 M40.4 43.4 L40.6 47" stroke="#141416" strokeWidth="1.15" strokeLinecap="round" />
            </>
          )}

          {/* Alarm — Director Facepalm Paw */}
          {mood === 'alarm' && (
            <>
              <path
                d="M17 64 L22 44 L29 33 L36 35 L27 64 Z"
                fill="#f4efe6"
                stroke="#141416"
                strokeWidth="1.7"
                strokeLinejoin="round"
              />
              <path
                d="M26 28 C26 24.5, 36.5 24, 37.5 28.2 C38.2 31.5, 34.5 34.5, 29.5 33.5 C26.2 32.8, 26 30.2, 26 28 Z"
                fill="#f4efe6"
                stroke="#141416"
                strokeWidth="1.6"
              />
              <path
                d="M29 25.5 L29.5 29.5 M32.5 25.2 L32.8 29.2 M35.4 26 L35.2 29.5"
                stroke="#141416"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </>
          )}
        </g>

        {/* Inspect — Left-Eye Teal Loupe & Paw Holding Handle */}
        {mood === 'inspect' && (
          <>
            <line x1="25.8" y1="37.5" x2="22" y2="51.5" stroke="#4ecdc4" strokeWidth="3.8" strokeLinecap="round" />
            <line x1="25.8" y1="37.5" x2="22" y2="51.5" stroke="#141416" strokeWidth="1.2" strokeLinecap="round" />
            <circle cx="30" cy="31" r="7.8" fill="#d9f7f4" stroke="#4ecdc4" strokeWidth="2.5" />
            <circle cx="30" cy="31" r="6.3" stroke="#141416" strokeWidth="1.3" fill="none" />
            <ellipse cx="30.2" cy="31.1" rx="4.7" ry="5.1" fill="#ffffff" stroke="#141416" strokeWidth="1.3" />
            <circle cx="31.2" cy="31.1" r="2.7" fill="#141416" />
            <circle cx="32.1" cy="29.8" r="1.1" fill="#ffffff" />
            <path d="M25.6 26.8 L28.2 24.4" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" opacity="0.8" />
            <path
              d="M13 64 L17 49 L25 50 L22 64 Z"
              fill="#f4efe6"
              stroke="#141416"
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
            <path
              d="M19.5 45.6 C19.5 42.8, 25.8 42.8, 26.6 46 C27.2 48.8, 24.5 51.4, 21.5 51 C19.5 50.6, 19.5 48.2, 19.5 45.6 Z"
              fill="#f4efe6"
              stroke="#141416"
              strokeWidth="1.6"
            />
            <path d="M21.8 46.2 L26 46.6 M21.6 48.6 L25.6 49" stroke="#141416" strokeWidth="1.2" strokeLinecap="round" />
          </>
        )}

        {/* Redo — Paw Holding Canary Megaphone */}
        {mood === 'redo' && (
          <>
            <rect x="46" y="42" width="4" height="8" rx="1.2" fill="#141416" />
            <polygon
              points="40,38 57,28 58,48 40,43"
              fill="#f4c430"
              stroke="#141416"
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
            <ellipse cx="57.5" cy="38" rx="2.1" ry="9.6" fill="#141416" />
            <path d="M42 63 L43 50 L50 51 L49 63 Z" fill="#f4efe6" stroke="#141416" strokeWidth="1.6" />
            <ellipse cx="47.5" cy="48.8" rx="4.2" ry="3.2" fill="#f4efe6" stroke="#141416" strokeWidth="1.6" />
          </>
        )}

        {/* Wrap — Paw Holding Left-Handled Steaming Espresso Cup */}
        {mood === 'wrap' && (
          <>
            <path
              d="M31 63 L36 50 L44 52 L41 63 Z"
              fill="#f4efe6"
              stroke="#141416"
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
            <path d="M44.5 43.5 C40 43.5, 40 50, 45 50" stroke="#f4efe6" strokeWidth="2.2" fill="none" />
            <path d="M44.5 43.5 C40 43.5, 40 50, 45 50" stroke="#141416" strokeWidth="0.9" fill="none" />
            <path
              d="M44.5 41 H58.5 L56.5 53.5 H46.5 Z"
              fill="#f4efe6"
              stroke="#141416"
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
            <ellipse cx="51.5" cy="41.2" rx="6.8" ry="1.8" fill="#5c3a21" stroke="#141416" strokeWidth="1.4" />
            <path
              d="M38.2 46.8 C38.2 44.2, 44.2 44.4, 44.8 47.4 C45.2 50.4, 42.2 52.4, 39.5 51.2 C38 50.4, 38.2 48.5, 38.2 46.8 Z"
              fill="#f4efe6"
              stroke="#141416"
              strokeWidth="1.6"
            />
            <path d="M40.4 47 L44.2 47.2 M40.4 49.2 L44 49.4" stroke="#141416" strokeWidth="1.2" strokeLinecap="round" />
            <path
              d="M49.5 37.5 C49 35.5, 51.2 34.5, 50.6 32.5 M54 37.5 C53.5 35.5, 55.6 34.5, 55 32.5"
              stroke="#f4c430"
              strokeWidth="1.5"
              strokeLinecap="round"
              fill="none"
            />
          </>
        )}
      </g>
    </svg>
  );
};
