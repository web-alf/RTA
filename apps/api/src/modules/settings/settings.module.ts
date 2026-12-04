import { BadRequestException, Body, Controller, Get, Global, HttpCode, Injectable, Module, NotFoundException, Param, ParseIntPipe, Patch, Post } from '@nestjs/common';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { Db } from '../../db/db.module';
import { CurrentUser, Perm } from '../../common/auth';
import type { AuthUser } from '../../common/auth';
import type { PoolClient } from 'pg';
import { AuditService } from '../../common/audit.service';
import { ACTION_KINDS, NotificationsService, maskAccount } from '../notifications/notifications.module';

/** Nilai bawaan bila PJ belum pernah mengubah (env lama tetap dihormati sebagai bawaan). */
export const SETTING_DEFAULTS = {
  reregistrationFee: Number(process.env.REREGISTRATION_FEE ?? 100000),
  academicYearStartMonth: Number(process.env.ACADEMIC_YEAR_START_MONTH ?? 7),
  linkDays: 30,
  registrationMinDp: 100000,           // cicilan pendaftaran: DP minimal
  registrationMaxInstallments: 3,      // cicilan pendaftaran: maks. kali bayar (termasuk DP)
  // rekening bawaan yayasan: hanya cadangan untuk cabang yang belum mengisi rekening sendiri (branches.bank_*)
  bankName: process.env.BANK_NAME ?? 'Bank Syariah',
  bankAccount: process.env.BANK_ACCOUNT ?? '7xxx xxx xxx',
  bankHolder: process.env.BANK_HOLDER ?? 'Yayasan Al-Fatihah',
  waTemplate: "Assalamu'alaikum Bapak/Ibu 🌿\nTagihan {tagihan} untuk {nama}: {total}.\nRincian dan unggah bukti transfer: {link}\nJazakumullahu khairan 🤍",
  // absensi: hari belajar (ISO: 1 = Senin … 7 = Ahad), ambang "perlu perhatian", pesan WA ke wali
  attendanceDays: [1, 2, 3, 4, 5] as number[],
  attendanceAlpaStreak: 3,             // alpa berturut-turut (pertemuan) yang memicu tanda perlu perhatian
  attendanceMinPercent: 80,            // kehadiran bulan ini di bawah nilai ini = perlu perhatian
  attendanceWaTemplate: "Assalamu'alaikum Ayah/Bunda, semoga sehat selalu 🌿\nAnanda {nama} belum hadir di RTA pada {tanggal}.\nBila ada kendala, mohon kabari ustadzah ya. Jazakumullahu khairan 🤍\nPortal wali: {link}",
  // pesan WA saat LPS terbit dikirim ke wali (link bertoken, masa berlaku = linkDays)
  lpsWaTemplate: "Assalamu'alaikum Ayah/Bunda 🌿\nAlhamdulillah, Laporan Perkembangan Santri (LPS) Ananda {nama} bulan {periode} sudah terbit.\nSilakan dilihat & diunduh di sini: {link}\nJazakumullahu khairan atas dukungannya 🤍",
};
export type Settings = typeof SETTING_DEFAULTS;
export const WA_PLACEHOLDERS = ['tagihan', 'nama', 'total', 'link'];
export const ATTENDANCE_WA_PLACEHOLDERS = ['nama', 'tanggal', 'link'];
export const LPS_WA_PLACEHOLDERS = ['nama', 'periode', 'link'];
const MAX_FEE = 10_000_000;

/** Isi template WA. Placeholder yang tidak dikenal sudah ditolak saat disimpan. */
export const renderWa = (tpl: string, v: Record<string, string>) => tpl.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);

class SettingsDto {
  @IsOptional() @IsInt() @Min(0) @Max(MAX_FEE) reregistrationFee?: number;
  @IsOptional() @IsInt() @Min(1) @Max(12) academicYearStartMonth?: number;
  @IsOptional() @IsInt() @Min(1, { message: 'Masa berlaku link minimal 1 hari' }) @Max(90, { message: 'Masa berlaku link maksimal 90 hari' }) linkDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(MAX_FEE) registrationMinDp?: number;
  @IsOptional() @IsInt() @Min(1, { message: 'Maksimal cicilan minimal 1 (1 = tidak bisa dicicil)' }) @Max(6, { message: 'Maksimal cicilan 6 kali' }) registrationMaxInstallments?: number;
  @IsOptional() @IsString() @MaxLength(500, { message: 'Template WA maksimal 500 karakter' }) waTemplate?: string;
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Pilih minimal satu hari belajar' }) @ArrayMaxSize(7) @IsInt({ each: true }) @Min(1, { each: true }) @Max(7, { each: true }) attendanceDays?: number[];
  @IsOptional() @IsInt() @Min(2, { message: 'Ambang alpa berturut-turut minimal 2' }) @Max(10, { message: 'Ambang alpa berturut-turut maksimal 10' }) attendanceAlpaStreak?: number;
  @IsOptional() @IsInt() @Min(50, { message: 'Ambang kehadiran minimal 50%' }) @Max(100, { message: 'Ambang kehadiran maksimal 100%' }) attendanceMinPercent?: number;
  @IsOptional() @IsString() @MaxLength(500, { message: 'Template WA absensi maksimal 500 karakter' }) attendanceWaTemplate?: string;
  @IsOptional() @IsString() @MaxLength(500, { message: 'Template WA LPS maksimal 500 karakter' }) lpsWaTemplate?: string;
}
class BranchBankDto {
  @IsString() @Length(2, 60, { message: 'Nama bank 2–60 karakter' }) bankName: string;
  @IsString() @Matches(/^[0-9 .-]{4,40}$/, { message: 'Nomor rekening hanya angka (boleh spasi/titik/strip), 4–40 karakter' }) bankAccount: string;
  @IsString() @Length(2, 80, { message: 'Atas nama 2–80 karakter' }) bankHolder: string;
}
export type BranchBank = { branchId: number; branchName: string; name: string; account: string; holder: string; isDefault: boolean };
class DecideBankDto { @IsOptional() @IsString() @MaxLength(300, { message: 'Alasan maksimal 300 karakter' }) note?: string; }
class BranchFeeDto {
  @IsInt() @Min(0) @Max(MAX_FEE) sppStandard: number;
  @IsInt() @Min(0) @Max(MAX_FEE) registrationFee: number;
  @IsOptional() @IsBoolean() applyToStudents?: boolean; // ikut ubah santri yang tarifnya masih = tarif standar lama
}

@Injectable()
export class SettingsService {
  constructor(private db: Db, private audit: AuditService, private notif: NotificationsService) {}

  async get(): Promise<Settings> {
    const rows = await this.db.many('SELECT key, value FROM settings');
    const out: any = { ...SETTING_DEFAULTS };
    for (const r of rows) if (r.key in out) out[r.key] = r.value;
    return out;
  }

  /** Rekening transfer per cabang; cabang yang belum mengisi memakai rekening bawaan yayasan (isDefault). */
  async banks(branchIds: number[] | null): Promise<BranchBank[]> {
    const cfg = await this.get();
    const rows = await this.db.many(
      `SELECT id, name, bank_name, bank_account, bank_holder FROM branches WHERE is_active AND ($1::int[] IS NULL OR id = ANY($1)) ORDER BY id`, [branchIds]);
    return rows.map((b) => ({
      branchId: b.id, branchName: b.name, isDefault: !b.bank_account,
      name: b.bank_account ? b.bank_name : cfg.bankName, account: b.bank_account || cfg.bankAccount, holder: b.bank_account ? b.bank_holder : cfg.bankHolder,
    }));
  }

  /** Ustadzah (scope cabang) hanya melihat cabangnya; nilai global tetap tampil read-only. */
  async view(user: AuthUser) {
    const values = await this.get();
    const last = await this.db.one(`SELECT s.updated_at AS "updatedAt", u.name AS "updatedBy" FROM settings s LEFT JOIN users u ON u.id = s.updated_by ORDER BY s.updated_at DESC LIMIT 1`);
    const branches = await this.db.many(
      `SELECT b.id, b.code, b.name, b.spp_standard AS "sppStandard", b.registration_fee AS "registrationFee",
         (SELECT COUNT(*) FROM students s WHERE s.branch_id = b.id AND s.status <> 'KELUAR')::int AS santri,
         (SELECT COUNT(*) FROM students s WHERE s.branch_id = b.id AND s.status <> 'KELUAR' AND s.subsidy_id IS NULL AND s.spp_rate = b.spp_standard)::int AS "santriTarifStandar",
         (SELECT COUNT(*) FROM students s JOIN subsidies x ON x.id = s.subsidy_id WHERE s.branch_id = b.id AND s.status <> 'KELUAR' AND x.kind = 'DISKON')::int AS "santriDiskon"
       FROM branches b WHERE b.is_active AND ($1::int[] IS NULL OR b.id = ANY($1)) ORDER BY b.id`, [user.branchIds]);
    const banks = await this.banks(user.branchIds);
    const bankRequests = user.perms.includes('pengaturan.input') || user.perms.includes('pengaturan.setujui') ? await this.bankRequests(user) : [];
    const { bankName, bankAccount, bankHolder, ...rest } = values;
    return { values: rest, defaults: SETTING_DEFAULTS, placeholders: WA_PLACEHOLDERS, attendancePlaceholders: ATTENDANCE_WA_PLACEHOLDERS, lpsPlaceholders: LPS_WA_PLACEHOLDERS, branches, banks, bankRequests, updatedAt: last?.updatedAt ?? null, updatedBy: last?.updatedBy ?? null };
  }

  /**
   * Rekening satu cabang. PJ semua cabang; ustadzah hanya cabangnya (di luar scope = 404).
   * Tanpa `pengaturan.setujui` (ustadzah): tidak langsung berlaku, menjadi pengajuan MENUNGGU + notifikasi ke PJ.
   * Dengan `pengaturan.setujui` (PJ): langsung berlaku; pengajuan cabang itu yang masih menunggu ditutup (ditolak otomatis).
   */
  async updateBank(user: AuthUser, id: number, dto: BranchBankDto) {
    const b = await this.db.one('SELECT id, name, bank_name, bank_account, bank_holder FROM branches WHERE id = $1 AND is_active AND ($2::int[] IS NULL OR id = ANY($2))', [id, user.branchIds]);
    if (!b) throw new NotFoundException('Cabang tidak ditemukan');
    const next = { bankName: dto.bankName.trim(), bankAccount: dto.bankAccount.trim().replace(/\s+/g, ' '), bankHolder: dto.bankHolder.trim() };
    if (next.bankName === b.bank_name && next.bankAccount === b.bank_account && next.bankHolder === b.bank_holder) return { ok: true, changed: false, pending: false };
    if (!user.perms.includes('pengaturan.setujui')) return this.requestBank(user, b, next);
    await this.db.tx(async (c) => {
      await c.query('UPDATE branches SET bank_name = $2, bank_account = $3, bank_holder = $4 WHERE id = $1', [id, next.bankName, next.bankAccount, next.bankHolder]);
      await this.audit.log(user.id, 'ubah_rekening', 'branch', id, { bankName: b.bank_name, bankAccount: b.bank_account, bankHolder: b.bank_holder }, next, c);
      const open = (await c.query(`SELECT id, requested_by FROM bank_change_requests WHERE branch_id = $1 AND state = 'MENUNGGU' FOR UPDATE`, [id])).rows[0];
      if (open) {
        const note = 'Rekening cabang sudah diubah langsung oleh PJ';
        await c.query(`UPDATE bank_change_requests SET state = 'DITOLAK', decided_by = $2, decision_note = $3, decided_at = now() WHERE id = $1`, [open.id, user.id, note]);
        await this.audit.log(user.id, 'tolak_rekening', 'branch', id, { requestId: open.id, state: 'MENUNGGU' }, { state: 'DITOLAK', note }, c);
        await this.notif.resolve('bank_change', open.id, ACTION_KINDS, c);
        await this.notif.toUsers([open.requested_by], { kind: 'rekening_ditolak', title: `Pengajuan rekening cabang ${b.name} ditutup`, body: `${note}. Cek rekening terbaru di Pengaturan.`, link: '/pengaturan', branchId: id, entity: 'bank_change', entityId: open.id }, c);
      }
      await this.notifyChanged(user, b, next, open ? [open.requested_by] : [], null, c);
    });
    return { ok: true, changed: true, pending: false };
  }

  /** Pengajuan rekening (ustadzah): satu menunggu per cabang; PJ dikabari. Rekening lama tetap tampil ke wali sampai disetujui. */
  private async requestBank(user: AuthUser, b: any, next: { bankName: string; bankAccount: string; bankHolder: string }) {
    const busy = 'Rekening cabang ini masih menunggu persetujuan PJ. Tarik pengajuan itu dulu bila ingin menggantinya.';
    if (await this.db.one(`SELECT 1 FROM bank_change_requests WHERE branch_id = $1 AND state = 'MENUNGGU'`, [b.id])) throw new BadRequestException(busy);
    try {
      const requestId = await this.db.tx(async (c) => {
        const r = (await c.query(
          `INSERT INTO bank_change_requests(branch_id, bank_name, bank_account, bank_holder, old_bank_name, old_bank_account, old_bank_holder, requested_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [b.id, next.bankName, next.bankAccount, next.bankHolder, b.bank_name, b.bank_account, b.bank_holder, user.id])).rows[0];
        await this.audit.log(user.id, 'ajukan_rekening', 'branch', b.id, { bankName: b.bank_name, bankAccount: b.bank_account, bankHolder: b.bank_holder }, { requestId: r.id, ...next }, c);
        await this.notif.toPerm('pengaturan.setujui', b.id, {
          kind: 'rekening_diajukan', title: `Perubahan rekening cabang ${b.name} menunggu persetujuan`,
          body: `${user.name} mengajukan ${next.bankName} ${maskAccount(next.bankAccount)} a.n. ${next.bankHolder}. Belum berlaku sampai disetujui.`,
          link: '/pengaturan', branchId: b.id, entity: 'bank_change', entityId: r.id,
        }, [user.id], c);
        return r.id as number;
      });
      return { ok: true, changed: false, pending: true, requestId };
    } catch (e: any) {
      if (e?.code === '23505') throw new BadRequestException(busy); // dua pengajuan bersamaan
      throw e;
    }
  }

  /** Peringatan keamanan: rekening cabang berubah → pemegang pengaturan.input di cabang itu (PJ + ustadzah cabang), kecuali pelaku. */
  private notifyChanged(user: AuthUser, b: any, next: { bankName: string; bankAccount: string; bankHolder: string }, except: number[], requestId: number | null, c: PoolClient) {
    return this.notif.toPerm('pengaturan.input', b.id, {
      kind: 'rekening_diubah', title: `Rekening cabang ${b.name} diubah`,
      body: `Sekarang ${next.bankName} ${maskAccount(next.bankAccount)} a.n. ${next.bankHolder} (oleh ${user.name}). Sudah tampil di halaman tagihan wali.`,
      link: '/pengaturan', branchId: b.id, entity: 'bank_change', entityId: requestId,
    }, [user.id, ...except], c);
  }

  /** Pengajuan rekening dalam scope: yang menunggu + yang diputuskan 14 hari terakhir (alasan tolak tetap terlihat pengaju). */
  bankRequests(user: AuthUser) {
    return this.db.many(
      `SELECT r.id, r.branch_id AS "branchId", b.name AS "branchName", r.state, r.bank_name AS "bankName", r.bank_account AS "bankAccount", r.bank_holder AS "bankHolder",
              r.old_bank_name AS "oldBankName", r.old_bank_account AS "oldBankAccount", r.old_bank_holder AS "oldBankHolder",
              r.requested_by AS "requestedById", u.name AS "requestedBy", r.created_at AS "createdAt",
              d.name AS "decidedBy", r.decision_note AS "decisionNote", r.decided_at AS "decidedAt"
       FROM bank_change_requests r JOIN branches b ON b.id = r.branch_id JOIN users u ON u.id = r.requested_by LEFT JOIN users d ON d.id = r.decided_by
       WHERE ($1::int[] IS NULL OR r.branch_id = ANY($1)) AND (r.state = 'MENUNGGU' OR r.decided_at > now() - interval '14 days')
       ORDER BY (r.state = 'MENUNGGU') DESC, COALESCE(r.decided_at, r.created_at) DESC LIMIT 20`, [user.branchIds]);
  }

  /** Ambil pengajuan menunggu dalam scope, dikunci untuk diputuskan (di luar scope = 404). */
  private async lockPending(c: PoolClient, user: AuthUser, id: number) {
    const r = (await c.query(
      `SELECT r.*, b.name AS branch_name, b.bank_name AS cur_name, b.bank_account AS cur_account, b.bank_holder AS cur_holder
       FROM bank_change_requests r JOIN branches b ON b.id = r.branch_id WHERE r.id = $1 AND ($2::int[] IS NULL OR r.branch_id = ANY($2)) FOR UPDATE OF r`, [id, user.branchIds])).rows[0];
    if (!r) throw new NotFoundException('Pengajuan rekening tidak ditemukan');
    if (r.state !== 'MENUNGGU') throw new BadRequestException('Pengajuan rekening ini sudah diputuskan');
    return r;
  }

  async approveBank(user: AuthUser, id: number) {
    await this.db.tx(async (c) => {
      const r = await this.lockPending(c, user, id);
      const next = { bankName: r.bank_name, bankAccount: r.bank_account, bankHolder: r.bank_holder };
      await c.query('UPDATE branches SET bank_name = $2, bank_account = $3, bank_holder = $4 WHERE id = $1', [r.branch_id, next.bankName, next.bankAccount, next.bankHolder]);
      await c.query(`UPDATE bank_change_requests SET state = 'DISETUJUI', decided_by = $2, decided_at = now() WHERE id = $1`, [id, user.id]);
      await this.audit.log(user.id, 'ubah_rekening', 'branch', r.branch_id, { bankName: r.cur_name, bankAccount: r.cur_account, bankHolder: r.cur_holder }, { ...next, requestId: id, diajukanOleh: r.requested_by }, c);
      await this.notif.resolve('bank_change', id, ACTION_KINDS, c);
      await this.notif.toUsers([r.requested_by], {
        kind: 'rekening_disetujui', title: `Rekening cabang ${r.branch_name} disetujui PJ`,
        body: `${next.bankName} ${maskAccount(next.bankAccount)} a.n. ${next.bankHolder} sudah tampil di halaman tagihan wali.`,
        link: '/pengaturan', branchId: r.branch_id, entity: 'bank_change', entityId: id,
      }, c);
      await this.notifyChanged(user, { id: r.branch_id, name: r.branch_name }, next, [r.requested_by], id, c);
    });
    return { ok: true };
  }

  async rejectBank(user: AuthUser, id: number, note?: string) {
    const reason = (note ?? '').trim();
    if (reason.length < 3) throw new BadRequestException('Alasan penolakan wajib diisi (minimal 3 karakter)');
    await this.db.tx(async (c) => {
      const r = await this.lockPending(c, user, id);
      await c.query(`UPDATE bank_change_requests SET state = 'DITOLAK', decided_by = $2, decision_note = $3, decided_at = now() WHERE id = $1`, [id, user.id, reason]);
      await this.audit.log(user.id, 'tolak_rekening', 'branch', r.branch_id, { requestId: id, state: 'MENUNGGU' }, { state: 'DITOLAK', note: reason }, c);
      await this.notif.resolve('bank_change', id, ACTION_KINDS, c);
      await this.notif.toUsers([r.requested_by], {
        kind: 'rekening_ditolak', title: `Perubahan rekening cabang ${r.branch_name} ditolak`,
        body: `Alasan: ${reason}. Rekening lama tetap dipakai.`, link: '/pengaturan', branchId: r.branch_id, entity: 'bank_change', entityId: id,
      }, c);
    });
    return { ok: true };
  }

  /** Pengaju menarik pengajuannya sendiri yang masih menunggu. */
  async withdrawBank(user: AuthUser, id: number) {
    await this.db.tx(async (c) => {
      const r = await this.lockPending(c, user, id);
      if (r.requested_by !== user.id) throw new BadRequestException('Hanya pengaju yang bisa menarik pengajuan ini');
      await c.query(`UPDATE bank_change_requests SET state = 'DITARIK', decided_by = $2, decided_at = now() WHERE id = $1`, [id, user.id]);
      await this.audit.log(user.id, 'tarik_rekening', 'branch', r.branch_id, { requestId: id, state: 'MENUNGGU' }, { state: 'DITARIK' }, c);
      await this.notif.resolve('bank_change', id, ACTION_KINDS, c);
    });
    return { ok: true };
  }

  async update(user: AuthUser, dto: SettingsDto) {
    const cur = await this.get();
    const next: Partial<Settings> = {};
    for (const k of Object.keys(SETTING_DEFAULTS) as (keyof Settings)[]) {
      let v: any = (dto as any)[k];
      if (v === undefined) continue;
      if (typeof v === 'string') v = v.trim();
      if (k === 'attendanceDays') v = [...new Set(v as number[])].sort((a, b) => a - b);
      if (k === 'waTemplate') this.checkTemplate(v, WA_PLACEHOLDERS);
      if (k === 'attendanceWaTemplate') this.checkTemplate(v, ATTENDANCE_WA_PLACEHOLDERS);
      if (k === 'lpsWaTemplate') this.checkTemplate(v, LPS_WA_PLACEHOLDERS);
      if (JSON.stringify(v) !== JSON.stringify(cur[k])) (next as any)[k] = v;
    }
    if (!Object.keys(next).length) return { ok: true, changed: 0 };
    await this.db.tx(async (c) => {
      for (const [k, v] of Object.entries(next))
        await c.query(`INSERT INTO settings(key, value, updated_by, updated_at) VALUES ($1, $2::jsonb, $3, now())
                       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [k, JSON.stringify(v), user.id]);
    });
    const old = Object.fromEntries(Object.keys(next).map((k) => [k, (cur as any)[k]]));
    await this.audit.log(user.id, 'update', 'settings', null, old, next);
    return { ok: true, changed: Object.keys(next).length };
  }

  /** Pesan WA wali: wajib memuat {link}, maksimal 5 baris, hanya placeholder yang dikenal. */
  private checkTemplate(t: string, allowed: string[]) {
    if (!t.includes('{link}')) throw new BadRequestException('Template WA wajib memuat {link}');
    if (t.split('\n').length > 5) throw new BadRequestException('Template WA maksimal 5 baris');
    const unknown = [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Placeholder tidak dikenal: ${[...new Set(unknown)].map((k) => `{${k}}`).join(', ')}`);
  }

  /** Tarif cabang. Tagihan yang sudah terbit tidak berubah; tarif santri hanya ikut bila applyToStudents. */
  async updateBranch(user: AuthUser, id: number, dto: BranchFeeDto) {
    const b = await this.db.one('SELECT id, name, spp_standard, registration_fee FROM branches WHERE id = $1 AND is_active', [id]);
    if (!b) throw new NotFoundException('Cabang tidak ditemukan');
    const moved = await this.db.tx(async (c) => {
      await c.query('UPDATE branches SET spp_standard = $2, registration_fee = $3 WHERE id = $1', [id, dto.sppStandard, dto.registrationFee]);
      if (!dto.applyToStudents || dto.sppStandard === b.spp_standard) return 0;
      const std = (await c.query(`UPDATE students SET spp_rate = $3 WHERE branch_id = $1 AND status <> 'KELUAR' AND subsidy_id IS NULL AND spp_rate = $2`, [id, b.spp_standard, dto.sppStandard])).rowCount ?? 0;
      // subsidi jenis diskon (% dari tarif standar) ikut dihitung ulang
      const disc = (await c.query(`UPDATE students s SET spp_rate = ROUND($2 * (100 - x.percent) / 100.0)::int FROM subsidies x
        WHERE x.id = s.subsidy_id AND x.kind = 'DISKON' AND s.branch_id = $1 AND s.status <> 'KELUAR'`, [id, dto.sppStandard])).rowCount ?? 0;
      return std + disc;
    });
    await this.audit.log(user.id, 'update', 'branch', id, { sppStandard: b.spp_standard, registrationFee: b.registration_fee },
      { sppStandard: dto.sppStandard, registrationFee: dto.registrationFee, santriDiubah: moved });
    return { ok: true, santriDiubah: moved };
  }
}

@Controller('settings')
export class SettingsController {
  constructor(private s: SettingsService) {}
  @Get() @Perm('pengaturan.lihat') view(@CurrentUser() u: AuthUser) { return this.s.view(u); }
  @Patch('branches/:id/bank') @Perm('pengaturan.input') bank(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: BranchBankDto) { return this.s.updateBank(u, id, dto); }
  @Post('bank-requests/:id/approve') @HttpCode(200) @Perm('pengaturan.setujui') approveBank(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.approveBank(u, id); }
  @Post('bank-requests/:id/reject') @HttpCode(200) @Perm('pengaturan.setujui') rejectBank(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: DecideBankDto) { return this.s.rejectBank(u, id, dto.note); }
  @Post('bank-requests/:id/withdraw') @HttpCode(200) @Perm('pengaturan.input') withdrawBank(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number) { return this.s.withdrawBank(u, id); }
  @Patch() @Perm('pengaturan.edit') update(@CurrentUser() u: AuthUser, @Body() dto: SettingsDto) { return this.s.update(u, dto); }
  @Patch('branches/:id') @Perm('pengaturan.edit') branch(@CurrentUser() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() dto: BranchFeeDto) { return this.s.updateBranch(u, id, dto); }
}

@Global()
@Module({ controllers: [SettingsController], providers: [SettingsService, AuditService], exports: [SettingsService] })
export class SettingsModule {}
