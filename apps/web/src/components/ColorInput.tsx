import { cssColor, fromHex, type RGB } from '@roofline/shared';

export function ColorInput({ value, onChange, id, label = 'Color' }: { value: RGB; onChange: (c: RGB) => void; id?: string; label?: string }) {
  return <input id={id} type="color" value={cssColor(value)} onChange={(e) => onChange(fromHex(e.target.value))} aria-label={label} />;
}
