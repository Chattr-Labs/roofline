import { useState } from 'react';
import { paletteCss, type BuiltinPalette } from '@roofline/shared';
import { Dialog } from './Dialog.tsx';

/** Every WLED built-in palette with a star; starred ones join the palette lists. */
export function BrowsePalettes({
  builtins,
  favorites,
  onToggle: toggle,
  onClose,
  onUse,
}: {
  builtins: BuiltinPalette[];
  /** Starred palette ids. */
  favorites: number[];
  onToggle: (id: number) => void;
  onClose: () => void;
  onUse?: (id: number) => void;
}) {
  const [q, setQ] = useState('');
  const list = builtins.filter((b) => b.id >= 6 && !b.slotBased && b.stops && b.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Dialog title="WLED palettes" onClose={onClose}>
      <p className="hint">Star the ones you like to show them in every palette list.{onUse ? ' Tap a palette to use it now.' : ''}</p>
      <input type="search" className="input" placeholder="Search palettes" aria-label="Search palettes" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="pal-tiles browse">
        {list.map((b) => {
          const on = favorites.includes(b.id);
          return (
            <div key={b.id} className="pal-tile starrable">
              {onUse ? (
                <button className="pal-use" onClick={() => onUse(b.id)}>
                  <span className="sw" style={{ background: paletteCss(b.stops!) }} />
                  {b.name}
                </button>
              ) : (
                <span className="pal-use">
                  <span className="sw" style={{ background: paletteCss(b.stops!) }} />
                  {b.name}
                </span>
              )}
              <button className={`star ${on ? 'on' : ''}`} onClick={() => toggle(b.id)} aria-label={on ? `Unstar ${b.name}` : `Star ${b.name}`} aria-pressed={on}>
                {on ? '★' : '☆'}
              </button>
            </div>
          );
        })}
        {list.length === 0 && <p className="hint">{builtins.length ? 'No palettes match.' : 'The palette list loads once the controller has been reached.'}</p>}
      </div>
    </Dialog>
  );
}
