// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { api, errMsg } from '../lib/api.ts';
import { toast, useApp } from '../lib/store.ts';
import { t } from '../lib/i18n.ts';
import { Badge, Button, Checkbox, Field, Input, Modal, PageHeader, Table, Textarea } from '../components/ui.tsx';

export default function Suppliers() {
  const qc = useQueryClient();
  const can = useApp((s) => s.can);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<any | null>(null);
  const list = useQuery({ queryKey: ['suppliers', q], queryFn: () => api.get<any[]>(`/suppliers?q=${encodeURIComponent(q)}`) });
  const save = async () => {
    try {
      const body = { name: edit.name, phone: edit.phone || null, address: edit.address || null, note: edit.note || null, active: edit.active ?? true };
      if (edit.id) await api.put(`/suppliers/${edit.id}`, body);
      else await api.post('/suppliers', body);
      toast(t('Đã lưu nhà cung cấp'));
      void qc.invalidateQueries({ queryKey: ['suppliers'] });
      setEdit(null);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  };
  return (
    <div>
      <PageHeader
        title={t('Nhà cung cấp')}
        actions={
          can('inventory.receive') && (
            <Button onClick={() => setEdit({ name: '', active: true })}>
              <Plus size={16} /> {t('Thêm nhà cung cấp')}
            </Button>
          )
        }
      />
      <Input className="mb-3 w-72" placeholder={t('Tìm…')} value={q} onChange={(e) => setQ(e.target.value)} />
      <Table
        rows={list.data ?? []}
        rowKey={(r) => r.id}
        onRow={can('inventory.receive') ? (r) => setEdit(r) : undefined}
        columns={[
          { key: 'c', header: t('Mã'), render: (r) => <span className="font-mono text-xs">{r.code}</span> },
          { key: 'n', header: t('Tên'), primary: true, render: (r) => r.name },
          { key: 'p', header: t('SĐT'), render: (r) => r.phone ?? '' },
          { key: 'a', header: t('Địa chỉ'), render: (r) => r.address ?? '' },
          { key: 's', header: '', render: (r) => (!r.active ? <Badge>{t('Ngừng')}</Badge> : null) },
        ]}
      />
      {edit && (
        <Modal open onClose={() => setEdit(null)} title={edit.id ? t('Sửa nhà cung cấp') : t('Thêm nhà cung cấp')} footer={<Button onClick={() => void save()} disabled={!edit.name?.trim()}>{t('Lưu')}</Button>}>
          <div className="space-y-3">
            <Field label={t('Tên *')}>
              <Input autoFocus value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            </Field>
            <Field label={t('Số điện thoại')}>
              <Input value={edit.phone ?? ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
            </Field>
            <Field label={t('Địa chỉ')}>
              <Input value={edit.address ?? ''} onChange={(e) => setEdit({ ...edit, address: e.target.value })} />
            </Field>
            <Field label={t('Ghi chú')}>
              <Textarea rows={2} value={edit.note ?? ''} onChange={(e) => setEdit({ ...edit, note: e.target.value })} />
            </Field>
            {edit.id && <Checkbox checked={edit.active} onChange={(v) => setEdit({ ...edit, active: v })} label={t('Đang giao dịch')} />}
          </div>
        </Modal>
      )}
    </div>
  );
}
