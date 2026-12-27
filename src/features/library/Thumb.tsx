import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { Spinner } from '../../components/ui';
import { cleaningOf, thumbFailed } from '../../lib/storage';
import type { Shot } from '../../types';

export function useBlobUrl(blob?: Blob) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!blob) return setUrl(undefined);
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

export function Thumb({ shot }: { shot: Shot }) {
  const url = useBlobUrl(shot.thumb);
  return url ? <><img src={url} alt={shot.name} className="h-full w-full object-cover" draggable={false} />{cleaningOf(shot.id) && <span className="absolute right-1 bottom-1 flex rounded-full bg-black/60 p-1"><Spinner /></span>}</> : <span className="flex h-full w-full items-center justify-center bg-zinc-900">{thumbFailed(shot.id) ? <ImageOff size={22} className="text-zinc-500" aria-hidden /> : <Spinner />}</span>;
}
