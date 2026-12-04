import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { Download, Lock, Plus, SlidersHorizontal, Upload, X } from 'lucide-react';
import { can, download, get, post, tgl } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Alert, Avatar, Badge, Chips, Dialog, Drawer, Empty, PageHeader, SearchBox } from '../components/ui';
import { useToast } from '../components/Toast';

const LEVEL: Record<string, string> = {
  JUZ30: 'Juz 30',
  JUZ29: 'Juz 29',
  JUZ28: 'Juz 28',
};
const GENDER: Record<string, string> = { L: 'Laki-laki', P: 'Perempuan' };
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
    status = sp.get('status') ?? '',
    gender = sp.get('gender') ?? '',
    level = sp.get('level') ?? '';
  const setMany = (vals: Record<string, string>) => {
    const n = new URLSearchParams(sp);
    for (const [k, v] of Object.entries(vals)) v ? n.set(k, v) : n.delete(k);
    n.delete('page'); // sisa tautan lama berhalaman
    setSp(n);
  };
  const set = (k: string, v: string) => setMany({ [k]: v });
  const branches = useQuery({
    queryKey: ['branches'],
    queryFn: () => get('/branches'),
  });
  const lockedBranches: string = user?.branchIds ? (branches.data ?? []).filter((b: any) => user.branchIds!.includes(b.id)).map((b: any) => b.name).join(', ') : '';
  const branchName = (id: string) => branches.data?.find((b: any) => String(b.id) === id)?.name ?? 'Cabang';
  const filterQs = `branchId=${branchId}&status=${status}&gender=${gender}&level=${level}`;
  // filter lanjutan (cabang, kelamin, jenjang) di panel; status tetap chip di halaman
  const active: [key: string, label: string][] = [
    ...(!user?.branchIds && branchId ? [['branchId', branchName(branchId)] as [string, string]] : []),
    ...(gender ? [['gender', GENDER[gender] ?? gender] as [string, string]] : []),
    ...(level ? [['level', LEVEL[level] ?? level] as [string, string]] : []),
  ];
  const [filterOpen, setFilterOpen] = useState(false);
  // infinite scroll: halaman berikutnya dimuat saat penanda di bawah daftar terlihat
  const list = useInfiniteQuery({
    queryKey: ['students', q, branchId, status, gender, level],
    queryFn: ({ pageParam }) => get(`/students?q=${encodeURIComponent(q)}&${filterQs}&page=${pageParam}&size=${SIZE}`),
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
  const key = `${q}|${branchId}|${status}|${gender}|${level}`;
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
  const exportPdf = () => download(`/export/students.pdf?${filterQs}`, 'santri.pdf');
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
        <div className="flex gap-3">
          <form
            className="flex-1 min-w-0 md:flex-none md:w-80"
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
          <button
            type="button"
            className={`${active.length ? 'btn-primary' : 'btn-secondary'} !h-12 md:!h-11 shrink-0`}
            onClick={() => setFilterOpen(true)}
            aria-label={active.length ? `Filter, ${active.length} aktif` : 'Filter'}
          >
            <SlidersHorizontal size={16} aria-hidden />
            <span className="hidden sm:inline">Filter</span>
            {active.length > 0 && <span className="min-w-5 h-5 px-1 rounded-full bg-white text-brand-700 text-xs inline-flex items-center justify-center">{active.length}</span>}
          </button>
          {lockedBranches && (
            <span className="hidden md:inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-n-100 text-n-700 text-sm font-semibold">
              <Lock size={14} aria-hidden /> {lockedBranches}
            </span>
          )}
        </div>
        {active.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {active.map(([k, label]) => (
              <span key={k} className="inline-flex items-center gap-1 h-9 pl-3.5 pr-1 rounded-full bg-brand-100 text-brand-800 text-[13px] font-bold">
                {label}
                <button type="button" className="w-7 h-7 rounded-full inline-flex items-center justify-center hover:bg-brand-200" onClick={() => set(k, '')} aria-label={`Hapus filter ${label}`}>
                  <X size={14} aria-hidden />
                </button>
              </span>
            ))}
            <button type="button" className="btn-text !h-9" onClick={() => setMany({ branchId: '', gender: '', level: '' })}>
              Hapus semua
            </button>
          </div>
        )}
        {/* Tab: santri terdaftar (Aktif + Cuti + Indent) dipisah dari santri Keluar; chip status hanya untuk yang terdaftar */}
        <div role="tablist" aria-label="Kelompok santri" className="flex gap-6 border-b border-n-200">
          {[
            { key: 'T', value: '', label: 'Santri terdaftar', n: first?.counts?.[''] },
            { key: 'K', value: 'KELUAR', label: 'Keluar', n: first?.counts?.KELUAR },
          ].map((t) => {
            const on = (status === 'KELUAR' ? 'K' : 'T') === t.key;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => !on && set('status', t.value)}
                className={`relative h-11 px-1 text-sm font-bold ${on ? 'text-brand-700' : 'text-n-600 hover:text-brand-700'}`}
              >
                {t.label}
                {t.n != null && (
                  <span className={`ml-2 inline-flex items-center justify-center min-w-6 h-6 px-1.5 rounded-full text-xs ${on ? 'bg-brand-100 text-brand-700' : 'bg-n-100 text-n-600'}`}>{t.n}</span>
                )}
                {on && <span aria-hidden className="absolute left-0 right-0 -bottom-px h-[3px] rounded-full bg-brand-600" />}
              </button>
            );
          })}
        </div>
        {status === 'KELUAR' ? (
          <Alert kind="info">Santri yang sudah keluar tidak dihitung di "Santri terdaftar". Datanya tetap tersimpan.</Alert>
        ) : (
          <Chips
            label="Filter status"
            value={status}
            onChange={(v) => set('status', v)}
            items={[
              { value: '', label: 'Semua', n: first?.counts?.[''] },
              { value: 'AKTIF', label: 'Aktif', n: first?.counts?.AKTIF },
              { value: 'CUTI', label: 'Cuti', n: first?.counts?.CUTI },
              { value: 'INDENT', label: 'Indent', n: first?.counts?.INDENT },
            ]}
          />
        )}
      </div>
      <div className="card">
        {/* satu tabel untuk semua ukuran layar; di HP & tablet digeser dengan jari, kolom Nama tetap di kiri */}
        <div className="overflow-x-auto">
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
                    {/* nama panjang dipotong "…" agar kolom tidak melebar; nama lengkap di title & halaman detail.
                        HP: avatar & nama dirampingkan agar kolom yang digeser tetap lega */}
                    <Link to={`/santri/${s.id}`} className="flex items-center gap-2 md:gap-3 min-h-[44px]" title={s.fullName}>
                      <span className="md:hidden">
                        <Avatar name={s.fullName} size={32} />
                      </span>
                      <span className="hidden md:block">
                        <Avatar name={s.fullName} />
                      </span>
                      <span className="font-semibold text-n-900 block max-w-[120px] md:max-w-[210px] truncate">{s.fullName}</span>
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
      {filterOpen && (
        <FilterPanel
          initial={{ branchId: user?.branchIds ? '' : branchId, gender, level }}
          q={q}
          status={status}
          branches={user?.branchIds ? null : branches.data ?? []}
          lockedBranches={lockedBranches}
          onClose={() => setFilterOpen(false)}
          onApply={(v) => {
            setMany(v);
            setFilterOpen(false);
          }}
        />
      )}
    </div>
  );
}

type Filter = { branchId: string; gender: string; level: string };

/** Panel filter santri: pilihan disiapkan dulu (draf), baru berlaku saat "Tampilkan". Tombol menampilkan jumlah hasil dari server. */
function FilterPanel({ initial, q, status, branches, lockedBranches, onClose, onApply }: {
  initial: Filter; q: string; status: string; branches: any[] | null; lockedBranches: string; onClose: () => void; onApply: (v: Filter) => void;
}) {
  const [d, setD] = useState<Filter>(initial);
  const preview = useQuery({
    queryKey: ['students-count', q, status, d],
    queryFn: () => get(`/students?q=${encodeURIComponent(q)}&branchId=${d.branchId}&status=${status}&gender=${d.gender}&level=${d.level}&size=1`),
    placeholderData: (prev: any) => prev,
  });
  const group = (key: keyof Filter, label: string, items: [string, string][]) => (
    <div>
      <div className="label">{label}</div>
      <div role="group" aria-label={label} className="flex flex-wrap gap-2">
        {items.map(([v, l]) => (
          <button key={v} type="button" aria-pressed={d[key] === v} onClick={() => setD({ ...d, [key]: v })} className={`${d[key] === v ? 'chip-on' : 'chip-off'} !h-11`}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
  const total: number | undefined = preview.data?.total;
  return (
    <Drawer
      open
      onClose={onClose}
      title="Filter santri"
      sub={status ? 'Filter status di halaman tetap berlaku.' : undefined}
      footer={
        <div className="flex gap-3">
          <button type="button" className="btn-text !h-12 flex-1" onClick={() => setD({ branchId: '', gender: '', level: '' })}>
            Atur ulang
          </button>
          <button type="button" className="btn-primary !h-12 flex-[2]" onClick={() => onApply(d)}>
            {total == null ? 'Tampilkan' : `Tampilkan ${total} santri`}
          </button>
        </div>
      }
    >
      {branches ? (
        group('branchId', 'Cabang', [['', 'Semua cabang'], ...branches.map((b: any) => [String(b.id), b.name] as [string, string])])
      ) : (
        <div>
          <div className="label">Cabang</div>
          <span className="inline-flex items-center gap-1.5 h-11 px-4 rounded-full bg-n-100 text-n-700 text-sm font-semibold">
            <Lock size={14} aria-hidden /> {lockedBranches || 'Cabang Anda'}
          </span>
        </div>
      )}
      {group('gender', 'Jenis kelamin', [['', 'Semua'], ['L', 'Laki-laki'], ['P', 'Perempuan']])}
      {group('level', 'Jenjang', [['', 'Semua jenjang'], ...Object.entries(LEVEL)])}
    </Drawer>
  );
}
