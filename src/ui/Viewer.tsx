import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import type { XY } from '../geo/projection';

export interface ViewerHandle {
  centre: () => XY;
  scale: () => number;
  /** Moves without reporting it as the user's own movement. */
  show: (at: XY, scale?: number) => void;
  nudge: (dx: number, dy: number, zoom?: number) => void;
}

export interface Mark {
  at: XY;
  text: string;
  bad?: boolean;
}

interface Props {
  handle: Ref<ViewerHandle>;
  source: CanvasImageSource | null;
  width: number;
  height: number;
  marks: Mark[];
  label: string;
  cross?: boolean;
  onTap?: (at: XY) => void;
  onMove?: () => void;
}

/** A picture that can be dragged and zoomed, with numbered marks on it. */
export function Viewer({ handle, source, width, height, marks, label, cross, onTap, onMove }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const view = useRef({ x: width / 2, y: height / 2, k: 0 });
  const latest = useRef({ onTap, onMove, paint: () => {} });

  const paint = () => {
    const c = canvas.current;
    if (!c || !c.clientWidth) return;
    const dpr = Math.min(3, devicePixelRatio);
    const [w, h] = [c.clientWidth, c.clientHeight];
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) [c.width, c.height] = [Math.round(w * dpr), Math.round(h * dpr)];
    const v = view.current;
    v.k ||= Math.min(w / width, h / height);
    c.dataset.view = [v.x, v.y, v.k].map((n) => n.toFixed(3)).join();
    const g = c.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    g.imageSmoothingEnabled = v.k < 3;
    const at = ([x, y]: XY): XY => [w / 2 + (x - v.x) * v.k, h / 2 + (y - v.y) * v.k];
    if (source) g.drawImage(source, ...at([0, 0]), width * v.k, height * v.k);
    g.font = '600 12px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const m of marks) {
      const [x, y] = at(m.at);
      const half = Math.max(11, g.measureText(m.text).width / 2 + 6);
      g.fillStyle = m.bad ? '#c93a17' : '#16222b';
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x - 5, y - 9);
      g.lineTo(x + 5, y - 9);
      g.fill();
      g.beginPath();
      g.roundRect(x - half, y - 29, half * 2, 21, 8);
      g.fill();
      g.fillStyle = '#fff';
      g.fillText(m.text, x, y - 18);
    }
  };
  latest.current = { onTap, onMove, paint };
  useEffect(paint);

  const clamp = () => {
    const v = view.current;
    v.x = Math.min(width, Math.max(0, v.x));
    v.y = Math.min(height, Math.max(0, v.y));
    v.k = Math.min(12, Math.max(0.03, v.k));
  };

  useImperativeHandle(handle, () => ({
    centre: () => [view.current.x, view.current.y],
    scale: () => view.current.k,
    show: ([x, y], k) => {
      view.current = { x, y, k: k ?? view.current.k };
      clamp();
      latest.current.paint();
    },
    nudge: (dx, dy, zoom = 1) => {
      const v = view.current;
      view.current = { x: v.x + dx / v.k, y: v.y + dy / v.k, k: v.k * zoom };
      clamp();
      latest.current.paint();
      latest.current.onMove?.();
    },
  }));

  useEffect(() => {
    const c = canvas.current!;
    const stop = new AbortController();
    const on = <K extends keyof HTMLElementEventMap>(t: K, f: (e: HTMLElementEventMap[K]) => void) => c.addEventListener(t, f, { signal: stop.signal, passive: false });
    const down = new Map<number, XY>();
    let moved = 0;
    const local = (e: MouseEvent): XY => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const zoomAt = ([px, py]: XY, f: number) => {
      const v = view.current;
      const [dx, dy] = [px - c.clientWidth / 2, py - c.clientHeight / 2];
      const k = Math.min(12, Math.max(0.03, v.k * f));
      view.current = { x: v.x + dx / v.k - dx / k, y: v.y + dy / v.k - dy / k, k };
    };
    const done = () => {
      clamp();
      latest.current.paint();
    };
    on('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      if (!down.size) moved = 0;
      down.set(e.pointerId, local(e));
    });
    on('pointermove', (e) => {
      const from = down.get(e.pointerId);
      if (!from) return;
      const to = local(e);
      const v = view.current;
      const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
      moved += Math.hypot(dx, dy);
      const other = [...down].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const [a, b] = [Math.hypot(from[0] - other[0], from[1] - other[1]), Math.hypot(to[0] - other[0], to[1] - other[1])];
        zoomAt([(to[0] + other[0]) / 2, (to[1] + other[1]) / 2], b / Math.max(1, a));
        moved += 20;
      }
      const part = other ? 0.5 : 1;
      view.current.x -= (dx * part) / v.k;
      view.current.y -= (dy * part) / v.k;
      down.set(e.pointerId, to);
      done();
    });
    const up = (e: PointerEvent) => {
      if (!down.delete(e.pointerId) || down.size) return;
      if (moved > 6) return latest.current.onMove?.();
      const [x, y] = local(e);
      const v = view.current;
      if (e.type === 'pointerup') latest.current.onTap?.([v.x + (x - c.clientWidth / 2) / v.k, v.y + (y - c.clientHeight / 2) / v.k]);
    };
    on('pointerup', up);
    on('pointercancel', up);
    let quiet = 0;
    on('wheel', (e) => {
      e.preventDefault();
      zoomAt(local(e), Math.exp(-e.deltaY * 0.0015));
      done();
      clearTimeout(quiet);
      quiet = window.setTimeout(() => latest.current.onMove?.(), 150);
    });
    const size = new ResizeObserver(() => latest.current.paint());
    size.observe(c);
    return () => {
      clearTimeout(quiet);
      stop.abort();
      size.disconnect();
    };
  }, [width, height]);

  return (
    <div className="viewer">
      <canvas ref={canvas} aria-label={label} />
      {cross && <div className="aim" aria-hidden="true" />}
    </div>
  );
}
