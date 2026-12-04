import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, BellOff, Check, ClipboardCheck, Landmark, UserMinus, Wallet } from 'lucide-react';
import { get, post } from '../lib/api';
import { Drawer } from './ui';

type Notif = { id: number; kind: string; title: string; body: string | null; link: string | null; createdAt: string; readAt: string | null };

/** Notifikasi yang menunggu keputusan: tetap belum dibaca sampai pengajuannya diputuskan (sama dengan ACTION_KINDS di API). */
const ACTION_KINDS = ['rekening_diajukan', 'pengajuan_masuk', 'bayar_menunggu'];
const TONE: Record<string, string> = {
  rekening_diajukan: 'bg-lilac-bg text-lilac-fg',
  rekening_disetujui: 'bg-mint-bg text-mint-fg',
  rekening_ditolak: 'bg-rose-bg text-rose-fg',
  rekening_diubah: 'bg-butter-bg text-butter-fg',
  pengajuan_masuk: 'bg-lilac-bg text-lilac-fg',
  pengajuan_disetujui: 'bg-mint-bg text-mint-fg',
  pengajuan_ditolak: 'bg-rose-bg text-rose-fg',
  pengajuan_ditarik: 'bg-rose-bg text-rose-fg',
  santri_keluar: 'bg-butter-bg text-butter-fg',
  santri_pindah_keluar: 'bg-butter-bg text-butter-fg',
  santri_pindah_masuk: 'bg-mint-bg text-mint-fg',
  bayar_menunggu: 'bg-lilac-bg text-lilac-fg',
  bayar_masuk: 'bg-lilac-bg text-lilac-fg',
  bayar_terverifikasi: 'bg-mint-bg text-mint-fg',
  bayar_ditolak: 'bg-rose-bg text-rose-fg',
  bayar_dibatalkan: 'bg-rose-bg text-rose-fg',
};
const icon = (kind: string) => (kind.startsWith('rekening_') ? Landmark : kind.startsWith('bayar_') ? Wallet : kind === 'santri_keluar' ? UserMinus : kind.startsWith('santri_pindah') ? ArrowLeftRight : ClipboardCheck);

const waktu = (d: string) => {
  const m = Math.floor((Date.now() - new Date(d).getTime()) / 60_000);
  if (m < 1) return 'Baru saja';
  if (m < 60) return `${m} menit lalu`;
  if (m < 24 * 60) return `${Math.floor(m / 60)} jam lalu`;
  if (m < 7 * 24 * 60) return `${Math.floor(m / 1440)} hari lalu`;
  return new Date(d).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
};

/** Lonceng (opsi B): panel kanan di desktop, sheet bawah di HP. Kunci query di bawah 'notif-summary' agar ikut segar setiap kali badge di-invalidate. */
export default function NotifDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notif-summary', 'list'], queryFn: () => get<{ items: Notif[]; unread: number }>('/notifications'), enabled: open });
  const refresh = () => qc.invalidateQueries({ queryKey: ['notif-summary'] });
  const read = useMutation({ mutationFn: (ids?: number[]) => post('/notifications/read', ids ? { ids } : {}), onSuccess: refresh });

  const items = q.data?.items ?? [];
  const baru = items.filter((n) => !n.readAt);
  const lama = items.filter((n) => n.readAt);
  const bisaDibaca = baru.some((n) => !ACTION_KINDS.includes(n.kind));

  const buka = (n: Notif) => {
    if (!n.readAt && !ACTION_KINDS.includes(n.kind)) read.mutate([n.id]);
    onClose();
    if (n.link) nav(n.link);
  };

  const Row = (n: Notif) => {
    const Icon = icon(n.kind);
    const aksi = !n.readAt && ACTION_KINDS.includes(n.kind);
    return (
      <li key={n.id}>
        <button onClick={() => buka(n)} className={`w-full text-left flex gap-3 p-4 min-h-[44px] rounded-card transition hover:-translate-y-0.5 ${n.readAt ? 'bg-white/60' : 'bg-white shadow-soft'}`}>
          <span className={`w-10 h-10 rounded-[14px] flex items-center justify-center shrink-0 ${TONE[n.kind] ?? 'bg-n-100 text-n-700'}`}><Icon size={18} aria-hidden /></span>
          <span className="flex-1 min-w-0">
            <span className="flex items-start gap-2">
              <span className={`flex-1 text-sm ${n.readAt ? 'font-semibold text-n-700' : 'font-extrabold'}`}>{n.title}</span>
              {!n.readAt && <span className="mt-1.5 w-2 h-2 rounded-full bg-brand-600 shrink-0" aria-label="Belum dibaca" />}
            </span>
            {n.body && <span className="block text-[13px] text-n-600 mt-0.5 break-words">{n.body}</span>}
            <span className="flex items-center gap-2 mt-1.5 text-xs text-n-500">
              {waktu(n.createdAt)}
              {aksi && <span className="pill bg-lilac-bg text-lilac-fg">Perlu tindakan</span>}
            </span>
          </span>
        </button>
      </li>
    );
  };

  return (
    <Drawer open={open} onClose={onClose} title="Notifikasi"
      sub={baru.length ? `${baru.length} belum dibaca` : 'Semua sudah dibaca'}
      footer={bisaDibaca ? <button className="btn-secondary w-full" disabled={read.isPending} onClick={() => read.mutate(undefined)}><Check size={16} /> Tandai semua dibaca</button> : undefined}>
      {q.isLoading ? <p className="text-sm text-n-600">Memuat…</p>
        : q.isError ? <p className="text-sm text-danger-fg">Notifikasi gagal dimuat. Coba tutup lalu buka lagi.</p>
        : !items.length ? (
          <div className="flex flex-col items-center text-center gap-3 py-12 text-n-600">
            <span className="w-14 h-14 rounded-full bg-n-100 flex items-center justify-center"><BellOff size={22} aria-hidden /></span>
            <p className="text-sm">Belum ada notifikasi.</p>
          </div>
        ) : (
          <>
            {baru.length > 0 && <section><h3 className="label mb-2">Belum dibaca</h3><ul className="space-y-3">{baru.map(Row)}</ul></section>}
            {lama.length > 0 && <section><h3 className="label mb-2">Sebelumnya</h3><ul className="space-y-3">{lama.map(Row)}</ul></section>}
            {baru.some((n) => ACTION_KINDS.includes(n.kind)) && <p className="text-xs text-n-500">Notifikasi bertanda <b>Perlu tindakan</b> hilang sendiri setelah pengajuannya disetujui, ditolak, atau ditarik.</p>}
          </>
        )}
    </Drawer>
  );
}
