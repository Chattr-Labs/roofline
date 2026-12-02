import { useEffect, useState } from 'react';
import { fxPreview } from './fxPreview.ts';

/** A block of LEDs on the shared WebAssembly strip, for as long as the component is mounted. */
export function useFxSlot(leds: number) {
  const [id, setId] = useState(0);
  const [ready, setReady] = useState(fxPreview.ready);
  useEffect(() => {
    const slotId = fxPreview.register(leds);
    setId(slotId);
    const off = fxPreview.onReady(() => setReady(true));
    return () => {
      off();
      fxPreview.unregister(slotId);
    };
  }, [leds]);
  return { id, ready };
}
