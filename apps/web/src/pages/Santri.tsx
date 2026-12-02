import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { Download, Plus, Upload } from 'lucide-react';
import { can, download, get, post, tgl } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Avatar, Badge, Chips, Dialog, Empty, PageHeader, SearchBox } from '../components/ui';
import { useToast } from '../components/Toast';

const LEVEL: Record<string, string> = {
  JUZ30: 'Juz 30',
  JUZ29: 'Juz 29',
  JUZ28: 'Juz 28',
};
const MASK = 'Disembunyikan';
/** Jumlah santri per muat (infinite scroll); API membatasi maks. 100 */
const SIZE = 50;
const scrollKey = (k: string) => `santri:scroll:${k}`;
const store = {
  get: (k: string) => { try { return Number(sessionStorage.getItem(k) ?? 0); } catch { return 0; } },
  set: (k: string, v: number) => { try { sessionStorage.setItem(k, String(v)); } catch { /* storage diblokir: abaikan */ } },
};
const hidden = (v?: string | null) => (v === MASK ? <span className="text-n-500">{MASK}</span> : v || '—');

export default function Santri() {
  const { user } = useAuth();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const q = sp.get('q') ?? '',
    branchId = sp.get('branchId') ?? '',
    status = sp.get('status') ?? '';
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    v ? n.set(k, v) : n.delete(k);
    n.delete('page'); // sisa tautan lama berhalaman
    setSp(n);
  };
  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => get('/branches'),
  });
  // infinite scroll: halaman berikutnya dimuat saat penanda di bawah daftar terlihat
  const list = useInfiniteQuery({
    queryKey: ['students', q, branchId, status],
    queryFn: ({ pageParam }) => get(`/students?q=${encodeURIComponent(q)}&branchId=${branchId}&status=${status}&page=${pageParam}&size=${SIZE}`),
    initialPageParam: 1,
    getNextPageParam: (last: any, all) => (all.length * SIZE < last.total ? all.length + 1 : undefined),
  });
  const first = list.data?.pages[0];
  const rows: any[] = list.data?.pages.flatMap((p: any) => p.rows) ?? [];
  const total: number = first?.total ?? 0;
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !list.hasNextPage) return;
    const io = new IntersectionObserver((es) => { if (es[0].isIntersecting && !list.isFetchingNextPage && !list.isFetchNextPageError) list.fetchNextPage(); }, { rootMargin: '0px 0px 400px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [list.hasNextPage, list.isFetchingNextPage, list.isFetchNextPageError, rows.length]);
  // kembali dari detail santri: pulihkan posisi gulir (halaman yang sudah dimuat masih di cache)
  const key = `${q}|${branchId}|${status}`;
  const restored = useRef(false);
  const cachedAtMount = useRef(list.data !== undefined); // data baru (bukan kembali dari detail) mulai dari atas
  useEffect(() => {
    if (restored.current || !list.data) return;
    restored.current = true;
    if (!cachedAtMount.current) return;
    const y = store.get(scrollKey(key));
    if (y > 0) requestAnimationFrame(() => window.scrollTo(0, y));
  }, [list.data]);
  useEffect(() => () => store.set(scrollKey(key), window.scrollY), [key]);
  const [term, setTerm] = useState(q);
  const [imp, setImp] = useState(false);
  const [impResult, setImpResult] = useState<any>(null);
  const [file, setFile] = useState<File | null>(null);
  const exportPdf = () => download(`/export/students.pdf?branchId=${branchId}&status=${status}`, 'santri.pdf');
  const doImport = async (dryRun: boolean) => {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      const r = await post(`/import/students?dryRun=${dryRun}`, fd);
      setImpResult(r);
      if (r.ok && !dryRun) {
        toast(`${r.total} santri diimpor`);
        list.refetch();
      }
    } catch (e: any) {
      setImpResult({ ok: false, errors: [{ row: '-', message: e.message }] });
    }
  };
  const showSubsidi = rows.some((r: any) => 'subsidyLabel' in r); // API tidak mengirim kolom ini ke role non-sensitif
  return (
    <div>
      <PageHeader
        title="Santri"
        sub="Manajemen pengguna"
        actions={
          <>
            {can(user, 'santri.impor') && (
              <button
                className="btn-secondary"
                onClick={() => {
                  setImp(true);
                  setImpResult(null);
                }}
              >
                <Upload size={16} /> Impor data
              </button>
            )}
            {can(user, 'santri.ekspor') && (
              <button className="btn-secondary" onClick={exportPdf}>
                <Download size={16} /> Ekspor PDF
              </button>
            )}
            {can(user, 'santri.input') && (
              <Link to="/santri/baru" className="btn-primary hidden md:inline-flex">
                <Plus size={16} /> Tambah santri
              </Link>
            )}
          </>
        }
      />
      <div className="space-y-3 mb-4">
        <div className="flex flex-col md:flex-row gap-3">
          <form
            className="md:w-80"
            onSubmit={(e) => {
              e.preventDefault();
              set('q', term);
            }}
          >
            <SearchBox
              value={term}
              onChange={(v) => {
                setTerm(v);
                if (!v) set('q', '');
              }}
              placeholder="Cari nama atau nomor induk"
            />
          </form>
          {!user?.branchIds && (
            <select className="input !h-11 md:!w-auto !rounded-full mt " value={branchId} onChange={(e) => set('branchId', e.target.value)} aria-label="Filter cabang">
              <option value="">Semua cabang</option>
              {branches.data?.map((b: any) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <Chips
          label="Filter status"
          value={status}
          onChange={(v) => set('status', v)}
          items={[
            { value: '', label: 'Semua', n: first?.counts?.[''] },
            { value: 'AKTIF', label: 'Aktif', n: first?.counts?.AKTIF },
            { value: 'CUTI', label: 'Cuti', n: first?.counts?.CUTI },
            { value: 'INDENT', label: 'Indent', n: first?.counts?.INDENT },
            { value: 'KELUAR', label: 'Keluar', n: first?.counts?.KELUAR },
          ]}
        />
      </div>
      <div className="card">
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full min-w-max text-sm">
            <thead>
              <tr>
                <th className="th pl-5 pt-4">ID Santri</th>
                <th className="th pt-4 sticky left-0 bg-white z-10">Nama Lengkap</th>
                {[
                  'Jenis Kelamin',
                  'Tempat Lahir',
                  'Tanggal Lahir',
                  'Cabang',
                  'Jenjang',
                  'Tanggal Bergabung',
                  'Status',
                  'Keterangan Pendaftaran',
                  ...(showSubsidi ? ['Kategori Subsidi'] : []),
                  'Nama Ayah',
                  'Nama Ibu',
                  'No WA Wali',
                  'Alamat',
                  'Pekerjaan Ayah',
                  'Pekerjaan Ibu',
                ].map((h, i, a) => (
                  <th key={h} className={`th pt-4 whitespace-nowrap ${i === a.length - 1 ? 'pr-5' : ''}`}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((s: any) => (
                <tr key={s.id} className="group hover:bg-brand-50 whitespace-nowrap">
                  <td className="td pl-5 num">{s.nis}</td>
                  <td className="td sticky left-0 z-10 bg-white group-hover:bg-brand-50">
                    {/* nama panjang dipotong "…" agar kolom tidak melebar; nama lengkap di title & halaman detail */}
                    <Link to={`/santri/${s.id}`} className="flex items-center gap-3" title={s.fullName}>
                      <Avatar name={s.fullName} />
                      <span className="font-semibold text-n-900 block max-w-[210px] truncate">{s.fullName}</span>
                    </Link>
                  </td>
                  <td className="td">{s.gender === 'L' ? 'Laki-laki' : 'Perempuan'}</td>
                  <td className="td">{s.birthPlace}</td>
                  <td className="td">{tgl(s.birthDate)}</td>
                  <td className="td">{s.branchName}</td>
                  <td className="td">{LEVEL[s.level] ?? s.className}</td>
                  <td className="td">{tgl(s.joinDate)}</td>
                  <td className="td">
                    <Badge status={s.status} />
                  </td>
                  <td className="td max-w-[220px] truncate" title={s.registrationNote ?? ''}>
                    {s.registrationNote || '—'}
                  </td>
                  {showSubsidi && <td className="td">{s.subsidyLabel || '—'}</td>}
                  <td className="td">{s.fatherName}</td>
                  <td className="td">{s.motherName}</td>
                  <td className="td num">{hidden(s.waPhone)}</td>
                  <td className="td max-w-[260px] truncate" title={s.address === MASK ? '' : (s.address ?? '')}>
                    {hidden(s.address)}
                  </td>
                  <td className="td">{hidden(s.fatherJob)}</td>
                  <td className="td pr-5">{hidden(s.motherJob)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="md:hidden p-4 space-y-3">
          {rows.map((s: any) => (
            <Link key={s.id} to={`/santri/${s.id}`} className="card flex items-center gap-3 px-4 min-h-[72px]">
              <Avatar name={s.fullName} />
              <div className="flex-1 min-w-0">
                <div className="font-bold text-sm truncate">{s.fullName}</div>
                <div className="text-xs text-n-600 truncate">
                  {s.nis} · {s.branchName} {LEVEL[s.level] ?? s.className}
                </div>
                <div className="text-xs text-n-600 truncate">Wali: {[s.fatherName, s.motherName].filter(Boolean).join(' & ') || '—'}</div>
              </div>
              <Badge status={s.status} />
            </Link>
          ))}
        </div>
        {list.isPending && <div className="text-sm text-n-600 p-5">Memuat…</div>}
        {list.data && !rows.length && (
          <Empty
            text="Belum ada santri yang cocok."
            action={
              can(user, 'santri.input') && (
                <Link to="/santri/baru" className="btn-primary">
                  Tambah santri
                </Link>
              )
            }
          />
        )}
      </div>
      {can(user, 'santri.input') && (
        <Link
          to="/santri/baru"
          aria-label="Tambah santri"
          className="md:hidden fixed right-5 bottom-[104px] z-30 w-14 h-14 rounded-[20px] bg-brand-600 text-white shadow-brand flex items-center justify-center"
        >
          <Plus size={26} />
        </Link>
      )}
      {rows.length > 0 && (
        <div className="mt-4 text-center text-[13px] text-n-600" aria-live="polite">
          {list.isFetchingNextPage ? (
            <span className="inline-flex items-center gap-2 font-bold text-brand-800">
              <span className="w-4 h-4 rounded-full border-2 border-brand-200 border-t-brand-600 animate-spin" aria-hidden />
              Memuat santri berikutnya…
            </span>
          ) : list.isFetchNextPageError ? (
            <span className="inline-flex items-center gap-3">
              Gagal memuat santri berikutnya.
              <button className="btn-secondary !h-9" onClick={() => list.fetchNextPage()}>Coba lagi</button>
            </span>
          ) : list.hasNextPage ? (
            <span className="tnum">Menampilkan {rows.length} dari {total} santri</span>
          ) : (
            <span className="tnum font-semibold text-success-fg">Semua {total} santri sudah ditampilkan</span>
          )}
          <div ref={sentinel} className="h-px" aria-hidden />
        </div>
      )}

      <Dialog open={imp} onClose={() => setImp(false)} title="Impor data santri">
        <div className="space-y-4 text-sm">
          <p>
            Unduh template, isi di Excel/Google Sheets, lalu unggah file <b>.xlsx</b> atau <b>CSV</b> (sheet pertama yang dibaca). Seluruh file divalidasi dulu; jika ada baris bermasalah, tidak ada
            data yang disimpan.
          </p>
          <div className="rounded-2xl bg-n-50 p-3.5 space-y-1.5 text-n-700">
            <p>
              <b>Wajib diisi:</b> ID Santri, Nama Lengkap, Jenis Kelamin, Cabang, Jenjang, Status, Keterangan Pendaftaran.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={() => download('/import/students/template?format=xlsx', 'template-santri.xlsx')}>
              Unduh template (Excel)
            </button>
            <button className="btn-text" onClick={() => download('/import/students/template', 'template-santri.csv')}>
              Template CSV
            </button>
          </div>
          <input
            type="file"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setImpResult(null);
            }}
            className="block"
          />
          <div className="flex gap-2">
            <button className="btn-secondary" disabled={!file} onClick={() => doImport(true)}>
              Periksa dulu
            </button>
            <button className="btn-primary" disabled={!file || !impResult?.ok} onClick={() => doImport(false)}>
              Impor
            </button>
          </div>
          {impResult &&
            (impResult.ok ? (
              <Alert kind="success">{impResult.dryRun ? `${impResult.total} baris valid. Klik Impor untuk menyimpan.` : `${impResult.total} santri tersimpan.`}</Alert>
            ) : (
              <div>
                <Alert>{impResult.errors.length} masalah ditemukan. Perbaiki lalu unggah ulang.</Alert>
                <ul className="mt-2 max-h-48 overflow-auto text-xs space-y-1">
                  {impResult.errors.map((e: any, i: number) => (
                    <li key={i}>
                      Baris {e.row}: {e.message}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
        </div>
      </Dialog>
    </div>
  );
}
