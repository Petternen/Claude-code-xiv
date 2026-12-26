import { useCallback, useState } from 'react';

/** A short message that disappears by itself, unless a newer one has replaced it. */
export function useNotice(ms: number): [notice: string, say: (s: string) => void] {
  const [notice, setNotice] = useState('');
  const say = useCallback(
    (s: string) => {
      setNotice(s);
      setTimeout(() => setNotice((n) => (n === s ? '' : n)), ms);
    },
    [ms],
  );
  return [notice, say];
}
