import { useEffect, useRef, type RefObject } from 'react';

const NAMES: Record<number, string> = { 0: 'N', 45: 'NØ', 90: 'Ø', 135: 'SØ', 180: 'S', 225: 'SV', 270: 'V', 315: 'NV' };

/** A strip of compass directions that lines up with the picture below it. Tapping it turns to north. */
export function Compass({ draw, onNorth }: { draw: RefObject<(az: number, fov: number) => void>; onNorth: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let last: [number, number] = [0, 45];
    const paint = (az: number, fov: number) => {
      last = [az, fov];
      const c = canvas.current;
      if (!c) return;
      const dpr = Math.min(3, devicePixelRatio);
      const [w, h] = [c.clientWidth, c.clientHeight];
      if (c.width !== Math.round(w * dpr)) c.width = Math.round(w * dpr);
      if (c.height !== Math.round(h * dpr)) c.height = Math.round(h * dpr);
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const perDeg = innerWidth / fov;
      const half = w / 2 / perDeg;
      const every = perDeg > 14 ? 5 : perDeg > 6 ? 10 : 45;
      const small = perDeg > 14 ? 1 : 5;
      for (let d = Math.ceil((az - half) / small) * small; d <= az + half; d += small) {
        const x = w / 2 + (d - az) * perDeg;
        const deg = ((d % 360) + 360) % 360;
        const name = NAMES[deg];
        g.globalAlpha = Math.max(0, 1 - ((x - w / 2) / (w / 2)) ** 4);
        g.fillStyle = name === 'N' ? '#ff8a6b' : '#fff';
        if (name || deg % every === 0) {
          g.font = name ? '700 15px system-ui, sans-serif' : '500 12px system-ui, sans-serif';
          g.fillText(name ?? `${deg}°`, x, 14);
          g.fillRect(x - 0.75, 26, 1.5, 8);
        } else g.fillRect(x - 0.5, 29, 1, 5);
      }
      g.globalAlpha = 1;
      button.current?.setAttribute('aria-label', `Retning ${Math.round(az) % 360} grader. Trykk for å se mot nord`);
    };
    draw.current = paint;
    paint(...last);
    return () => {
      draw.current = () => {};
    };
  }, [draw]);
  return (
    <button ref={button} className="compass" onClick={onNorth}>
      <canvas ref={canvas} />
      <i />
    </button>
  );
}
