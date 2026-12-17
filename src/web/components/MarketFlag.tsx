import React from 'react';
import type { Market } from '../../shared/types.js';

interface Props {
  market: Market;
  className?: string;
}

/**
 * Crisp inline SVG colored flags for CN / HK / US.
 * Guarantees true colored flag display on Windows Chrome/Edge (where Segoe UI Emoji omits flag glyphs).
 */
export const MarketFlag: React.FC<Props> = ({ market, className = 'h-3.5 w-5' }) => {
  if (market === 'CN') {
    return (
      <span title="中国A股 (CN)" aria-label="中国" className="inline-flex shrink-0 items-center">
        <svg viewBox="0 0 30 20" className={`${className} rounded-[2px] ring-1 ring-black/10`}>
          <rect width="30" height="20" fill="#DE2910" />
          <polygon
            fill="#FFDE00"
            points="5,2.2 5.7,4.3 7.9,4.3 6.1,5.6 6.8,7.7 5,6.4 3.2,7.7 3.9,5.6 2.1,4.3 4.3,4.3"
          />
          <circle cx="10" cy="2.3" r="0.85" fill="#FFDE00" />
          <circle cx="11.8" cy="4.1" r="0.85" fill="#FFDE00" />
          <circle cx="11.8" cy="6.6" r="0.85" fill="#FFDE00" />
          <circle cx="10" cy="8.4" r="0.85" fill="#FFDE00" />
        </svg>
      </span>
    );
  }

  if (market === 'HK') {
    return (
      <span title="中国香港 (HK)" aria-label="中国香港特别行政区" className="inline-flex shrink-0 items-center">
        <svg viewBox="0 0 30 20" className={`${className} rounded-[2px] ring-1 ring-black/10`}>
          <rect width="30" height="20" fill="#DE2910" />
          <g transform="translate(15,10)" fill="#FFFFFF">
            <path d="M0,0 C-1.6,-2.2 -1.2,-5.4 0.8,-6.2 C2.1,-5.1 2.2,-2.2 0,0 Z" transform="rotate(0)" />
            <path d="M0,0 C-1.6,-2.2 -1.2,-5.4 0.8,-6.2 C2.1,-5.1 2.2,-2.2 0,0 Z" transform="rotate(72)" />
            <path d="M0,0 C-1.6,-2.2 -1.2,-5.4 0.8,-6.2 C2.1,-5.1 2.2,-2.2 0,0 Z" transform="rotate(144)" />
            <path d="M0,0 C-1.6,-2.2 -1.2,-5.4 0.8,-6.2 C2.1,-5.1 2.2,-2.2 0,0 Z" transform="rotate(216)" />
            <path d="M0,0 C-1.6,-2.2 -1.2,-5.4 0.8,-6.2 C2.1,-5.1 2.2,-2.2 0,0 Z" transform="rotate(288)" />
            <circle cx="0" cy="0" r="1" fill="#DE2910" />
          </g>
        </svg>
      </span>
    );
  }

  return (
    <span title="美股 (US)" aria-label="美国" className="inline-flex shrink-0 items-center">
      <svg viewBox="0 0 30 20" className={`${className} rounded-[2px] ring-1 ring-black/10`}>
        <rect width="30" height="20" fill="#FFFFFF" />
        <rect y="0" width="30" height="1.54" fill="#B22234" />
        <rect y="3.08" width="30" height="1.54" fill="#B22234" />
        <rect y="6.15" width="30" height="1.54" fill="#B22234" />
        <rect y="9.23" width="30" height="1.54" fill="#B22234" />
        <rect y="12.31" width="30" height="1.54" fill="#B22234" />
        <rect y="15.38" width="30" height="1.54" fill="#B22234" />
        <rect y="18.46" width="30" height="1.54" fill="#B22234" />
        <rect width="12.5" height="10.77" fill="#3C3B6E" />
        <g fill="#FFFFFF">
          <circle cx="2.2" cy="2" r="0.65" />
          <circle cx="5.2" cy="2" r="0.65" />
          <circle cx="8.2" cy="2" r="0.65" />
          <circle cx="10.8" cy="2" r="0.65" />
          <circle cx="3.7" cy="4" r="0.65" />
          <circle cx="6.7" cy="4" r="0.65" />
          <circle cx="9.7" cy="4" r="0.65" />
          <circle cx="2.2" cy="6" r="0.65" />
          <circle cx="5.2" cy="6" r="0.65" />
          <circle cx="8.2" cy="6" r="0.65" />
          <circle cx="10.8" cy="6" r="0.65" />
          <circle cx="3.7" cy="8.2" r="0.65" />
          <circle cx="6.7" cy="8.2" r="0.65" />
          <circle cx="9.7" cy="8.2" r="0.65" />
        </g>
      </svg>
    </span>
  );
};
