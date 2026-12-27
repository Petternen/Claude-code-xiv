import { useEffect, useRef, useState } from 'react';
import type { LatLon } from '../geo/projection';
import type { Engine } from '../render/engine';
import type { LocalTrees } from '../render/labels';
import { Icon, TreeOutline } from './icons';
import { loadCatalogue, metres, municipalityAt, photoNear, SPECIES, type Municipality, type Photo } from './trees';

interface Props {
  engine: Engine;
  at: LatLon;
  ready: boolean;
  /** False when the terrain was made without a connection and no tree here has been measured. */
  measured: boolean;
  onClose: () => void;
}

export function TreePanel({ engine, at, ready, measured, onClose }: Props) {
  const [all, setAll] = useState<Municipality[]>([]);
  const [here, setHere] = useState('');
  const [chosen, setChosen] = useState('');
  const [local, setLocal] = useState<(LocalTrees | null)[] | null>(null);
  const [photos, setPhotos] = useState<(Photo | null)[]>([null, null, null]);
  const [failed, setFailed] = useState('');
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    let gone = false;
    loadCatalogue().then(
      (t) => !gone && setAll(t),
      () => !gone && setFailed('Kartoteket kunne ikke hentes. Lukk og prøv igjen.'),
    );
    municipalityAt(at).then(
      (n) => {
        if (gone) return;
        setHere(n);
        setChosen((c) => c || n);
      },
      () => {}, // Outside Norway or offline: the list still works.
    );
    SPECIES.forEach(({ latin }, i) =>
      photoNear(at, latin).then(
        (p) => !gone && setPhotos((old) => old.map((o, k) => (k === i ? p : o))),
        () => {},
      ),
    );
    return () => {
      gone = true;
    };
  }, [at]);
  useEffect(() => {
    if (!ready || !measured) return;
    let gone = false;
    engine.localTrees().then(
      (t) => !gone && setLocal(t),
      () => !gone && setLocal([null, null, null]),
    );
    return () => {
      gone = true;
    };
  }, [engine, ready, measured]);

  const row = all.find((m) => m[0] === chosen);
  return (
    <section className="panel trees" role="dialog" aria-label="Trekartotek">
      <header>
        <h2>Trær i området</h2>
        <button ref={close} onClick={onClose} aria-label="Lukk trekartoteket">
          <Icon name="close" />
        </button>
      </header>
      <label>
        Kommune
        <select value={chosen} onChange={(e) => setChosen(e.target.value)}>
          {!chosen && <option value="">Velg kommune</option>}
          {all.map((m) => (
            <option key={m[0]} value={m[0]}>
              {m[1]}
              {m[0] === here ? ' (her)' : ''}
            </option>
          ))}
        </select>
      </label>
      {failed && <p role="alert">{failed}</p>}
      <ul>
        {SPECIES.map(({ name, latin }, i) => {
          const m = row?.[3][i];
          const l = local?.[i];
          const photo = photos[i];
          return (
            <li key={name}>
              {photo ? (
                <figure>
                  <a href={photo.page} target="_blank" rel="noreferrer">
                    <img src={photo.url} alt={`${name} fotografert i området`} loading="lazy" />
                  </a>
                  <figcaption>{photo.credit}</figcaption>
                </figure>
              ) : (
                <figure data-empty>
                  <TreeOutline kind={i} />
                </figure>
              )}
              <div>
                <h3>
                  {name} <i>{i === 2 ? 'oftest bjørk' : latin}</i>
                </h3>
                <dl>
                  <dt>Målt her</dt>
                  <dd>
                    {!measured ? (
                      'Krever nett'
                    ) : !local ? (
                      'Måler …'
                    ) : l ? (
                      <>
                        Vanlig <b>{metres(l.median)}</b>, høyeste <b>{metres(l.highest)}</b>
                      </>
                    ) : (
                      'Få eller ingen trær'
                    )}
                  </dd>
                  <dt>{row ? row[1] : 'Kommunen'}</dt>
                  <dd>
                    {m ? (
                      <>
                        Vanlig <b>{metres(m[1])}</b>, høy skog <b>{metres(m[3])}</b>
                        <span>{m[0] < 1 ? 'Under 1' : m[0]} % av skogen</span>
                      </>
                    ) : row ? (
                      'Nesten ikke registrert'
                    ) : (
                      '–'
                    )}
                  </dd>
                </dl>
              </div>
            </li>
          );
        })}
      </ul>
      <p className="fine">
        «Målt her» er trekroner over 3 m innen 1 km, målt med laser fra fly (Kartverket). Skog har vokst eller blitt hogd siden målingen.
        Kommunetallene er overhøyde i skogen fra NIBIO SR16: de høyeste trærne per dekar, ikke gjennomsnittet av alle. Foto: iNaturalist.
      </p>
    </section>
  );
}
