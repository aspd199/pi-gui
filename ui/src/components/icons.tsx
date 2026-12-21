import type { SVGProps } from 'react';

type Props = SVGProps<SVGSVGElement> & { size?: number };

function Glyph({ size = 16, children, ...rest }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const PanelLeft = (props: Props) => (
  <Glyph {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
  </Glyph>
);

export const PanelLeftClose = (props: Props) => (
  <Glyph {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M9 4v16" />
    <path d="M16 9l-3 3 3 3" />
  </Glyph>
);

export const PanelRight = (props: Props) => (
  <Glyph {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M15 4v16" />
  </Glyph>
);

export const PanelRightClose = (props: Props) => (
  <Glyph {...props}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M15 4v16" />
    <path d="M8 9l3 3-3 3" />
  </Glyph>
);

export const Rocket = (props: Props) => (
  <Glyph {...props}>
    <path d="M12 3c3.5 1.2 5.5 4.2 5.5 8 0 1.6-.4 3-1.1 4.3H7.6A9.4 9.4 0 0 1 6.5 11c0-3.8 2-6.8 5.5-8z" />
    <circle cx="12" cy="10" r="1.6" />
    <path d="M9 15.3V19l3-1.6 3 1.6v-3.7" />
  </Glyph>
);

export const Session = (props: Props) => (
  <Glyph {...props}>
    <path d="M20 14a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z" />
    <path d="M8 8h8M8 11.5h5" />
  </Glyph>
);

export const UpdateBadge = (props: Props) => (
  <Glyph {...props}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 16.5V8M8.5 11.5 12 8l3.5 3.5" />
  </Glyph>
);

export const Plus = (props: Props) => (
  <Glyph {...props}>
    <path d="M12 5v14M5 12h14" />
  </Glyph>
);

export const Refresh = (props: Props) => (
  <Glyph {...props}>
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </Glyph>
);

export const Search = (props: Props) => (
  <Glyph {...props}>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.6-3.6" />
  </Glyph>
);

export const Sort = (props: Props) => (
  <Glyph {...props}>
    <path d="M4 6h9M4 12h6M4 18h3" />
    <path d="M17 5v14M13.5 15.5 17 19l3.5-3.5" />
  </Glyph>
);

export const FolderOpen = (props: Props) => (
  <Glyph {...props}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H5.6a2 2 0 0 0-1.9 1.4L3 19z" />
    <path d="M3 19l1.7-6.6A1 1 0 0 1 5.6 12H21l-2 6.4a1 1 0 0 1-1 .6H3" />
  </Glyph>
);

export const FolderPlus = (props: Props) => (
  <Glyph {...props}>
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <path d="M12 11v5M9.5 13.5h5" />
  </Glyph>
);

export const ChatNew = (props: Props) => (
  <Glyph {...props}>
    <path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.1A8 8 0 1 1 20 12z" />
    <path d="M12 9v6M9 12h6" />
  </Glyph>
);

export const ScrollText = (props: Props) => (
  <Glyph {...props}>
    <path d="M8 4h9a2 2 0 0 1 2 2v11a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7" />
    <path d="M8 4v12a3 3 0 0 1-3 3" />
    <path d="M11 8h5M11 12h5" />
  </Glyph>
);

export const ArrowUp = (props: Props) => (
  <Glyph {...props}>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </Glyph>
);

/** 上下文编辑：分层堆叠 */
export const ContextEdit = (props: Props) => (
  <Glyph {...props}>
    <path d="M4 7.5 12 4l8 3.5-8 3.5z" />
    <path d="M4 12l8 3.5 8-3.5" />
    <path d="M4 16.5 12 20l8-3.5" />
  </Glyph>
);

export const Stop = (props: Props) => (
  <Glyph {...props}>
    <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none" />
  </Glyph>
);

export const Spinner = (props: Props) => (
  <Glyph {...props}>
    <path d="M21 12a9 9 0 1 1-6.22-8.56" />
  </Glyph>
);

export const ChevronRight = (props: Props) => (
  <Glyph {...props}>
    <path d="M9 5l7 7-7 7" />
  </Glyph>
);

export const ChevronDown = (props: Props) => (
  <Glyph {...props}>
    <path d="M5 9l7 7 7-7" />
  </Glyph>
);

export const X = (props: Props) => (
  <Glyph {...props}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Glyph>
);

export const Check = (props: Props) => (
  <Glyph {...props}>
    <path d="M5 12.5l4.5 4.5L19 7" />
  </Glyph>
);

export const Copy = (props: Props) => (
  <Glyph {...props}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
  </Glyph>
);

export const Gear = (props: Props) => (
  <Glyph {...props}>
    <circle cx="12" cy="12" r="3.1" />
    <path d="M19.6 14.4a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.56-1.1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.56 1.03z" />
  </Glyph>
);

export const More = (props: Props) => (
  <Glyph {...props}>
    <circle cx="12" cy="5" r="1.15" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.15" fill="currentColor" stroke="none" />
    <circle cx="12" cy="19" r="1.15" fill="currentColor" stroke="none" />
  </Glyph>
);

export const Paperclip = (props: Props) => (
  <Glyph {...props}>
    <path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8l-8.5 8.5a1.8 1.8 0 0 1-2.5-2.5l7.8-7.8" />
  </Glyph>
);

export const FileText = (props: Props) => (
  <Glyph {...props}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
    <path d="M9 13h6M9 17h4" />
  </Glyph>
);

export const Terminal = (props: Props) => (
  <Glyph {...props}>
    <path d="M5 7l4 5-4 5" />
    <path d="M12 17h7" />
  </Glyph>
);

/** 上下文占用环：percent 为 null 时只画底环，不假装 0% */
export const ContextRing = ({ percent, size = 18 }: { percent: number | null; size?: number }) => {
  const radius = 8.5;
  const circumference = 2 * Math.PI * radius;
  const ratio = percent === null ? 0 : Math.max(0, Math.min(100, percent)) / 100;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r={radius} stroke="currentColor" strokeOpacity={0.22} strokeWidth={2} />
      {ratio > 0 && (
        <circle
          cx="12"
          cy="12"
          r={radius}
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeDasharray={`${(circumference * ratio).toFixed(2)} ${circumference.toFixed(2)}`}
          transform="rotate(-90 12 12)"
        />
      )}
    </svg>
  );
};
