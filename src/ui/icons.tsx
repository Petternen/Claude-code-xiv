const PATHS = {
  back: 'M15 5l-7 7 7 7',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13M15.5 15.5L20 20',
  close: 'M6 6l12 12M18 6L6 18',
  locate: 'M12 3v3M12 18v3M3 12h3M18 12h3M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10',
  layers: 'M12 4l9 5-9 5-9-5zM4 14l8 4.5 8-4.5',
  motion: 'M8 4h8v16H8zM4 8v8M20 8v8',
  map: 'M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2zM9 4v14M15 6v14',
  model: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  height: 'M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4',
  tree: 'M12 3l5 7h-2.5l4 6H5.5l4-6H7zM12 16v5',
  share: 'M12 15V4M8 7.5L12 4l4 3.5M5 12v8h14v-8',
} as const;

export const Icon = ({ name }: { name: keyof typeof PATHS }) => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
