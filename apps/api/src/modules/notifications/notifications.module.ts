import { Body, Controller, Get, Global, HttpCode, Injectable, Module, Post } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional } from 'class-validator';
import type { PoolClient } from 'pg';
import { Db } from '../../db/db.module';
import { CurrentUser } from '../../common/auth';
import type { AuthUser } from '../../common/auth';

/**
 * Notifikasi dalam aplikasi (tabel notifications, satu baris per penerima).
 * Isi dibuat oleh modul pemicu (mis. Pengaturan → rekening cabang). Jangan masukkan data pribadi wali/santri,
 * label subsidi, atau nomor rekening utuh; cukup ringkasan + link ke halaman yang memeriksa izin & scope.
 */
export type NotifInput = { kind: string; title: string; body?: string | null; link?: string | null; branchId?: number | null; entity?: string | null; entityId?: number | null };

/** "1234 5678 90" → "•••• 7890": cukup untuk mengenali rekening tanpa menyebarkan nomor utuh. */
export const maskAccount = (acc?: string | null) => {
  const d = String(acc ?? '').replace(/\D/g, '');
  return d ? `•••• ${d.slice(-4)}` : '-';
};

type Branches = number | number[] | null;
const branchList = (b: Branches) => (b == null ? null : [b].flat().filter((x) => x != null));
/** Ustadzah sedang ditugaskan di salah satu cabang $2 (int[]) */
const ASSIGNED = `($2::int[] IS NOT NULL AND EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = u.id AND ub.branch_id = ANY($2::int[])
              AND ub.start_date <= CURRENT_DATE AND (ub.end_date IS NULL OR ub.end_date > CURRENT_DATE)))`;

const ENTITIES = ['bank_change', 'request', 'payment'] as const;
/** Notifikasi yang menunggu keputusan: tetap belum dibaca sampai pengajuannya diputuskan atau ditarik. */
export const ACTION_KINDS = ['rekening_diajukan', 'pengajuan_masuk', 'bayar_menunggu'];
class ReadDto {
  @IsOptional() @IsArray() @ArrayMaxSize(200) @IsInt({ each: true }) ids?: number[];
  @IsOptional() @IsIn(ENTITIES as unknown as string[]) entity?: string;
}

@Injectable()
export class NotificationsService {
  constructor(private db: Db) {}

  /** Kirim ke pengguna tertentu (akun aktif & belum dihapus saja). */
  async toUsers(userIds: number[], n: NotifInput, client?: PoolClient) {
    if (!userIds.length) return 0;
    return this.db.exec(
      `INSERT INTO notifications(user_id, kind, title, body, link, branch_id, entity, entity_id)
       SELECT u.id, $2, $3, $4, $5, $6, $7, $8 FROM users u WHERE u.id = ANY($1::int[]) AND u.is_active AND u.deleted_at IS NULL`,
      [userIds, n.kind, n.title, n.body ?? null, n.link ?? null, n.branchId ?? null, n.entity ?? null, n.entityId ?? null], client);
  }

  /**
   * Kirim ke semua pemegang izin `perm` yang boleh melihat cabang `branch` (satu id atau beberapa, mis. pembayaran lintas cabang):
   * role tanpa scope cabang (PJ, Manajer) selalu, sekali saja; ustadzah hanya bila sedang ditugaskan di salah satu cabang itu; wali tidak pernah.
   */
  async toPerm(perm: string, branch: Branches, n: NotifInput, exceptUserIds: number[] = [], client?: PoolClient) {
    const ids = branchList(branch);
    return this.db.exec(
      `INSERT INTO notifications(user_id, kind, title, body, link, branch_id, entity, entity_id)
       SELECT u.id, $3, $4, $5, $6, $10, $7, $8 FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.is_active AND u.deleted_at IS NULL AND r.code <> 'WALI' AND NOT (u.id = ANY($9::int[]))
         AND EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.perm = $1)
         AND (r.code <> 'USTADZAH' OR ${ASSIGNED})`,
      [perm, ids, n.kind, n.title, n.body ?? null, n.link ?? null, n.entity ?? null, n.entityId ?? null, exceptUserIds, ids?.[0] ?? null], client);
  }

  /**
   * Kirim ke staf cabang saja (role ber-scope cabang, yaitu ustadzah) yang memegang `perm` dan sedang ditugaskan di `branch`.
   * Dipakai untuk kabar yang hanya relevan bagi cabang itu (mis. santri keluar/pindah), agar PJ & Manajer tidak dibanjiri.
   * `withoutPerm`: lewati pemegang izin ini (sudah mendapat versi "perlu tindakan" lewat toPerm), agar tidak dapat dua notifikasi.
   */
  async toBranchStaff(perm: string, branch: Branches, n: NotifInput, exceptUserIds: number[] = [], client?: PoolClient, withoutPerm?: string) {
    const ids = branchList(branch);
    if (!ids?.length) return 0;
    return this.db.exec(
      `INSERT INTO notifications(user_id, kind, title, body, link, branch_id, entity, entity_id)
       SELECT u.id, $3, $4, $5, $6, $10, $7, $8 FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.is_active AND u.deleted_at IS NULL AND r.code = 'USTADZAH' AND NOT (u.id = ANY($9::int[]))
         AND EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.perm = $1)
         AND ($11::text IS NULL OR NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id AND rp.perm = $11))
         AND ${ASSIGNED}`,
      [perm, ids, n.kind, n.title, n.body ?? null, n.link ?? null, n.entity ?? null, n.entityId ?? null, exceptUserIds, ids[0], withoutPerm ?? null], client);
  }

  /** Tandai dibaca untuk semua penerima, mis. setelah pengajuan diputuskan (antrean PJ tidak lagi relevan). */
  resolve(entity: string, entityId: number, kinds: string[], client?: PoolClient) {
    return this.db.exec(`UPDATE notifications SET read_at = now() WHERE entity = $1 AND entity_id = $2 AND kind = ANY($3::text[]) AND read_at IS NULL`, [entity, entityId, kinds], client);
  }

  async list(user: AuthUser) {
    const items = await this.db.many(
      `SELECT id, kind, title, body, link, branch_id AS "branchId", entity, entity_id AS "entityId", created_at AS "createdAt", read_at AS "readAt"
       FROM notifications WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 50`, [user.id]);
    return { items, ...(await this.summary(user)) };
  }

  /** Jumlah belum dibaca, total dan per halaman (untuk badge menu). */
  async summary(user: AuthUser) {
    const rows = await this.db.many(`SELECT link, COUNT(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL GROUP BY link`, [user.id]);
    const byLink: Record<string, number> = {};
    for (const r of rows) if (r.link) byLink[r.link] = r.n;
    return { unread: rows.reduce((a, r) => a + r.n, 0), byLink };
  }

  /**
   * Tanpa ids/entity = tandai semua milik pengguna (tombol "Tandai semua dibaca" di lonceng). Hanya baris milik pengguna sendiri.
   * Notifikasi yang masih menunggu tindakan (ACTION_KINDS) tidak pernah ikut ditandai lewat sini:
   * baru hilang dari lonceng setelah pengajuannya diputuskan atau ditarik (resolve).
   */
  async markRead(user: AuthUser, dto: ReadDto) {
    const n = await this.db.exec(
      `UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND NOT (kind = ANY($4::text[]))
         AND ($2::int[] IS NULL OR id = ANY($2)) AND ($3::text IS NULL OR entity = $3)`,
      [user.id, dto.ids?.length ? dto.ids : null, dto.entity ?? null, ACTION_KINDS]);
    return { ok: true, read: n };
  }
}

/** Data milik pengguna sendiri (seperti /auth/profile): cukup login, tanpa @Perm menu. */
@Controller('notifications')
export class NotificationsController {
  constructor(private s: NotificationsService) {}
  @Get() list(@CurrentUser() u: AuthUser) { return this.s.list(u); }
  @Get('summary') summary(@CurrentUser() u: AuthUser) { return this.s.summary(u); }
  @Post('read') @HttpCode(200) read(@CurrentUser() u: AuthUser, @Body() dto: ReadDto) { return this.s.markRead(u, dto); }
}

@Global()
@Module({ controllers: [NotificationsController], providers: [NotificationsService], exports: [NotificationsService] })
export class NotificationsModule {}
