import { useState, type CSSProperties } from 'react';
import { Cat } from 'lucide-react';
import type { WardrobeId } from '../../contracts/wardrobe';
import { garmentURL } from './assets';

// Only look.png is a display-ready image. The portrait and stage are packed shader inputs.
export function GarmentLook({ id, className, style }: {
  id: WardrobeId;
  className?: string;
  style?: CSSProperties;
}) {
  const url = garmentURL(id, 'look.png');
  const [failed, setFailed] = useState<string>();
  if (!url || failed === url) {
    return <Cat aria-hidden="true" data-garment-look="icon" className={className} strokeWidth={1.5}
      style={{ ...style, padding: style?.backgroundColor ? '12%' : '24%',
        color: style?.backgroundColor ? '#445064' : 'var(--text-secondary)' }} />;
  }
  return <img key={id} data-garment-look="image" className={className} style={{ ...style, objectFit: 'contain' }}
    src={url} alt="" draggable={false} onError={() => setFailed(url)} />;
}
