const PATHS = {
  back: 'M15 5l-7 7 7 7',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5L20 20',
  close: 'M6 6l12 12M18 6L6 18',
  locate: 'M12 3v3M12 18v3M3 12h3M18 12h3M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10',
  layers: 'M12 4l9 5-9 5-9-5zM4 14l8 4.5 8-4.5',
  motion: 'M8 4h8v16H8zM4 8v8M20 8v8',
  model: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  height: 'M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8M12 2.5v2.5M12 19v2.5M2.5 12h2.5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8',
  route: 'M6 16a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M18 3a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5M8.5 18.5H15a3.5 3.5 0 0 0 0-7H9a3 3 0 0 1 0-6h6.5',
  tree: 'M12 3l5 7h-2.5l4 6H5.5l4-6H7zM12 16v5',
  picture: 'M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2zM9 4v14M15 6v14',
  offline: 'M12 4v11M8 11l4 4 4-4M5 19h14',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  edit: 'M5 19l1-4L16 5l3 3L9 18zM14 7l3 3',
  check: 'M6 12.5l4 4 8-9',
  share: 'M12 15V4M8 7.5L12 4l4 3.5M5 12v8h14v-8',
} as const;

export const Icon = ({ name }: { name: keyof typeof PATHS }) => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Outlines of spruce, pine and birch, in the order of the tree catalogue. */
const TREES = [
  'M24 5l7 10h-4l7 10h-4l8 12H10l8-12h-4l7-10h-4zM24 37v7',
  'M24 44V20M24 28l7-5M24 24l-6-4M15 21c-5 0-6-6-1-7 0-6 7-9 11-6 5-2 9 2 8 6 5 2 3 8-2 8-4 2-6-1-7-2-2 3-6 3-9 1z',
  'M24 44V20M24 32l6-6M24 27l-5-5M24 5c7 0 12 7 12 16s-5 14-12 14-12-5-12-14S17 5 24 5z',
];

export const TreeOutline = ({ kind }: { kind: number }) => (
  <svg viewBox="0 0 48 48" width="56" height="56" aria-hidden="true">
    <path d={TREES[kind]} fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
