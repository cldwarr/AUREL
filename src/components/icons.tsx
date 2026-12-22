import type { SVGProps } from "react";

/**
 * The view icons of the toolbar, drawn as one set: a 20×20 box, one line width, the same optical size.
 * (Icons picked one by one from a library differ in weight, and one of them always stands out.)
 */
function Line({ children, size = 18, ...rest }: SVGProps<SVGSVGElement> & { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...rest}>
      {children}
    </svg>
  );
}

export const IconsGlyph = () => (
  <Line>
    <rect x="3" y="3" width="5.6" height="5.6" rx="1.3" />
    <rect x="11.4" y="3" width="5.6" height="5.6" rx="1.3" />
    <rect x="3" y="11.4" width="5.6" height="5.6" rx="1.3" />
    <rect x="11.4" y="11.4" width="5.6" height="5.6" rx="1.3" />
  </Line>
);

export const ListGlyph = () => (
  <Line>
    <path d="M7 4.6h10.2M7 10h10.2M7 15.4h10.2M3.2 4.6h.01M3.2 10h.01M3.2 15.4h.01" />
  </Line>
);

export const ColumnsGlyph = () => (
  <Line>
    <rect x="2.2" y="3.6" width="15.6" height="12.8" rx="2.2" />
    <path d="M7.4 3.6v12.8M12.6 3.6v12.8" />
  </Line>
);

export const GalleryGlyph = () => (
  <Line>
    <rect x="2.2" y="3.2" width="15.6" height="9.4" rx="2.2" />
    <path d="M3.4 16.4h1.3M7.5 16.4h1.3M11.3 16.4h1.3M15.4 16.4h1.3" />
  </Line>
);

/** Sort and arrange. */
export const ArrangeGlyph = () => (
  <Line>
    <path d="M3 3.6h14M3 11h14" />
    <rect x="3" y="6" width="2.6" height="2.4" rx=".7" />
    <rect x="8.7" y="6" width="2.6" height="2.4" rx=".7" />
    <rect x="14.4" y="6" width="2.6" height="2.4" rx=".7" />
    <rect x="3" y="13.6" width="2.6" height="2.4" rx=".7" />
    <rect x="8.7" y="13.6" width="2.6" height="2.4" rx=".7" />
    <rect x="14.4" y="13.6" width="2.6" height="2.4" rx=".7" />
  </Line>
);

/** Eject a drive. */
export const EjectGlyph = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden>
    <path d="M6 1.8c.3 0 .5.1.7.3l3.6 4c.4.5.1 1.2-.5 1.2H2.2c-.6 0-.9-.7-.5-1.2l3.6-4c.2-.2.4-.3.7-.3z" />
    <rect x="1.5" y="8.7" width="9" height="1.5" rx=".6" />
  </svg>
);
