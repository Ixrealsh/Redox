'use client';

/* eslint-disable @next/next/no-img-element -- previews of photos that are still on this phone */
import Image from 'next/image';
import { useRef, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from '@/components/ui/Icons';
import { CameraIcon } from '../../_ui/icons';
import { cx, ui } from '../../_ui/kit';
import { toast } from '../../_ui/toast';
import { uploadPhoto } from '../../_ui/upload';
import styles from './Product.module.css';

type Going = { id: string; file: File; preview: string; failed: boolean };
const MOST = 20;

/** The photos of one colour: add many at once, move, remove, and choose the one on the shop card. */
export function Photos({ photos, cover, onChange, onCover, onBusy }: { photos: string[]; cover: string; onChange: (update: (photos: string[]) => string[]) => void; onCover: (photo: string) => void; onBusy: (by: 1 | -1) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [going, setGoing] = useState<Going[]>([]);

  const drop = (id: string) => setGoing((current) => current.filter((entry) => { if (entry.id === id) URL.revokeObjectURL(entry.preview); return entry.id !== id; }));
  const send = async (entry: Going) => {
    setGoing((current) => current.map((other) => (other.id === entry.id ? { ...other, failed: false } : other)));
    onBusy(1);
    try {
      const url = await uploadPhoto(entry.file);
      onChange((current) => [...current, url]);
      drop(entry.id);
    } catch (error) {
      toast.bad(error);
      setGoing((current) => current.map((other) => (other.id === entry.id ? { ...other, failed: true } : other)));
    } finally {
      onBusy(-1);
    }
  };
  const add = async (files: File[]) => {
    const room = MOST - photos.length - going.length;
    if (files.length > room) toast.bad(`A colour can have up to ${MOST} photos.`);
    const fresh = files.slice(0, Math.max(0, room)).map((file): Going => ({ id: crypto.randomUUID(), file, preview: URL.createObjectURL(file), failed: false }));
    setGoing((current) => [...current, ...fresh]);
    // One after the other, so they land in the order they were picked.
    for (const entry of fresh) await send(entry);
  };
  const move = (index: number, by: -1 | 1) => onChange((current) => {
    const next = [...current];
    const [photo] = next.splice(index, 1);
    next.splice(index + by, 0, photo!);
    return next;
  });

  return (
    <>
      <ul className={styles.photos}>
        {photos.map((photo, index) => (
          <li key={photo}>
            <span className={cx(styles.shot, photo === cover && styles.shotOn)}>
              <Image alt={`Photo ${index + 1}`} fill sizes="120px" src={photo} />
              <button aria-label={`Remove photo ${index + 1}`} className={styles.off} onClick={() => onChange((current) => current.filter((_, at) => at !== index))} type="button"><XIcon size={13} weight="bold" /></button>
              {photo === cover ? <b className={styles.coverTag}>Cover</b> : <button className={styles.makeCover} onClick={() => onCover(photo)} type="button">Make cover</button>}
            </span>
            {photos.length > 1 && (
              <span className={styles.arrows}>
                <button aria-label={`Move photo ${index + 1} left`} disabled={index === 0} onClick={() => move(index, -1)} type="button"><ChevronLeftIcon size={15} /></button>
                <button aria-label={`Move photo ${index + 1} right`} disabled={index === photos.length - 1} onClick={() => move(index, 1)} type="button"><ChevronRightIcon size={15} /></button>
              </span>
            )}
          </li>
        ))}
        {going.map((entry) => (
          <li key={entry.id}>
            <span className={styles.shot}>
              <img alt="" src={entry.preview} style={{ opacity: entry.failed ? 1 : 0.45 }} />
              {entry.failed ? (
                <>
                  <button aria-label="Leave this photo out" className={styles.off} onClick={() => drop(entry.id)} type="button"><XIcon size={13} weight="bold" /></button>
                  <button className={styles.again} onClick={() => void send(entry)} type="button">Not sent. Try again</button>
                </>
              ) : <span aria-label="Sending" className={cx(ui.spin, styles.sending)} role="status" />}
            </span>
          </li>
        ))}
        {photos.length + going.length < MOST && <li><button className={styles.addPhoto} onClick={() => input.current?.click()} type="button"><CameraIcon size={23} />Add photos</button></li>}
      </ul>
      <input accept="image/*" hidden multiple onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ''; void add(files); }} ref={input} type="file" />
    </>
  );
}
