import { raw, type Html } from './html';

const svg = (body: string, size = 20): Html =>
  raw(
    `<svg class="icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`,
  );

export const icons = {
  refresh: () => svg('<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>'),
  sun: () => svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/>'),
  moon: () => svg('<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>'),
  settings: () => svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
  github: () => svg('<path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22"/>', 20),
  chevron: () => svg('<path d="M6 9l6 6 6-6"/>'),
  copy: () => svg('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  check: () => svg('<path d="M20 6L9 17l-5-5"/>'),
  trash: () => svg('<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>'),
  close: () => svg('<path d="M18 6L6 18M6 6l12 12"/>'),
  key: () => svg('<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.5 12.5L21 2m-4 4l3 3m-6 0l3 3"/>'),
  chevronRight: () => svg('<path d="M9 6l6 6-6 6"/>'),
  external: () => svg('<path d="M15 3h6v6"/><path d="M10 14L21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/>'),
  logout: () => svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>'),
  laptop: () => svg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>'),
  plus: () => svg('<path d="M12 5v14M5 12h14"/>'),
  cloud: () => svg('<path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>'),
  warning: () => svg('<path d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>'),
};

/**
 * The UsageBox mark: a 3x3 grid of rounded squares in the brand palette.
 * No background plate, so the grid floats on either theme. Dark tiles use the
 * teal-forest green (`--mark-dark`) to stay vivid on near-black.
 */
export function logo(size = 28): Html {
  const cells: Array<[number, number, 'deep' | 'mid' | 'lime']> = [
    [1, 1, 'deep'],
    [2, 1, 'deep'],
    [3, 1, 'mid'],
    [1, 2, 'deep'],
    [2, 2, 'lime'],
    [3, 2, 'mid'],
    [1, 3, 'mid'],
    [2, 3, 'mid'],
    [3, 3, 'lime'],
  ];
  const square = 8;
  const gap = 2;
  const start = 3;
  const body = cells
    .map(([col, row, tone]) => {
      const x = start + (col - 1) * (square + gap);
      const y = start + (row - 1) * (square + gap);
      return `<rect class="logo-tile" data-tone="${tone}" x="${x}" y="${y}" width="${square}" height="${square}" rx="2.2" fill="currentColor"/>`;
    })
    .join('');
  return raw(
    `<svg class="logo" viewBox="0 0 32 32" width="${size}" height="${size}" aria-hidden="true" focusable="false" fill="none">${body}</svg>`,
  );
}
