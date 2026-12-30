'use client';

const LONGEST = 2000;
/** The host refuses bigger uploads, and phones make bigger photos than that. */
const BIGGEST = 4 * 1024 * 1024;

/** Makes a phone photo small enough to send quickly, the right way up. Pictures that are already small go as they are. */
async function shrink(file: File): Promise<Blob> {
  if (file.size <= 900_000 || (file.type === 'image/png' && file.size < BIGGEST)) return file;
  try {
    const picture = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, LONGEST / Math.max(picture.width, picture.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(picture.width * scale);
    canvas.height = Math.round(picture.height * scale);
    const paint = canvas.getContext('2d')!;
    paint.fillStyle = '#fff';
    paint.fillRect(0, 0, canvas.width, canvas.height);
    paint.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    const small = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.87));
    return small && small.size < file.size ? small : file;
  } catch {
    // A kind of picture this browser can't open; the server may still know it.
    return file;
  }
}

/** Sends one photo and gives back its address. A photo that did not arrive is an error, never a pretend success. */
export async function uploadPhoto(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('That is not a photo.');
  const photo = await shrink(file);
  if (photo.size > BIGGEST) throw new Error('That photo is too big. Take a screenshot of it and send that.');
  const form = new FormData();
  form.append('file', photo, file.name.replace(/\.\w+$/, '') + (photo.type === 'image/jpeg' ? '.jpg' : ''));
  let response: Response;
  try {
    response = await fetch('/api/admin/upload', { method: 'POST', body: form });
  } catch {
    throw new Error('No connection. The photo was not sent.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.url) throw new Error(response.status === 401 ? 'You are signed out. Sign in again.' : data?.error || 'The photo was not sent. Try again.');
  return data.url;
}
