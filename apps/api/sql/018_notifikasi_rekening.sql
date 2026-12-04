-- Perubahan rekening transfer cabang oleh pengguna tanpa pengaturan.setujui (ustadzah) menunggu persetujuan PJ.
-- PJ (pengaturan.setujui) tetap mengubah langsung. Satu pengajuan menunggu per cabang. Baris tidak dihapus (riwayat).
CREATE TABLE bank_change_requests (
  id serial PRIMARY KEY,
  branch_id integer NOT NULL REFERENCES branches(id),
  bank_name text NOT NULL,
  bank_account text NOT NULL,
  bank_holder text NOT NULL,
  old_bank_name text,                    -- rekening saat diajukan (NULL = rekening bawaan yayasan)
  old_bank_account text,
  old_bank_holder text,
  state text NOT NULL DEFAULT 'MENUNGGU' CHECK (state IN ('MENUNGGU', 'DISETUJUI', 'DITOLAK', 'DITARIK')),
  requested_by integer NOT NULL REFERENCES users(id),
  decided_by integer REFERENCES users(id),
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bank_change_pending_idx ON bank_change_requests(branch_id) WHERE state = 'MENUNGGU';

-- Notifikasi dalam aplikasi: satu baris per penerima. Isi tanpa data pribadi wali/santri sensitif (no. rekening dimasking).
CREATE TABLE notifications (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id),
  kind text NOT NULL,                    -- mis. rekening_diajukan, rekening_disetujui, rekening_ditolak
  title text NOT NULL,
  body text,
  link text,                             -- rute web, mis. /pengaturan
  branch_id integer REFERENCES branches(id),
  entity text,                           -- mis. bank_change
  entity_id integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);
CREATE INDEX notifications_user_idx ON notifications(user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications(user_id) WHERE read_at IS NULL;
CREATE INDEX notifications_entity_idx ON notifications(entity, entity_id);

-- Izin baru: PJ menyetujui perubahan rekening (seed juga menyisipkan pasangan yang belum ada)
INSERT INTO role_permissions(role_id, perm) SELECT id, 'pengaturan.setujui' FROM roles WHERE code = 'PJ' ON CONFLICT DO NOTHING;
