import { ATTACHMENT_LIMITS } from '@chronos/contracts/chat';
import type { PhotoFile } from './engine';

/** The approved limit for a chosen photo, before it is re-saved (ADR-0032). */
export const MAX_CHOSEN_PHOTO_BYTES = 10 * 1024 * 1024;

export class PhotoTooBig extends Error {
  constructor() {
    super('photo too big');
  }
}

/** Longest side at most `max`, keeping the shape. */
export function fitWithin(width: number, height: number, max: number) {
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Re-saves a chosen photo as a JPEG drawn from its pixels (ADR-0032 b): what is sent has no EXIF,
 * no location and no camera details, because only pixels are copied. The photo is turned the way
 * its EXIF says first, so it looks the same.
 */
export async function reencodePhoto(file: Blob): Promise<PhotoFile> {
  if (file.size > MAX_CHOSEN_PHOTO_BYTES) throw new PhotoTooBig();
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const { width, height } = fitWithin(
      bitmap.width,
      bitmap.height,
      ATTACHMENT_LIMITS.maxPhotoPixels,
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no canvas');
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/jpeg', 0.85);
    });
    if (!blob) throw new Error('could not save photo');
    if (blob.size > MAX_CHOSEN_PHOTO_BYTES) throw new PhotoTooBig();
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
  } finally {
    bitmap.close();
  }
}
