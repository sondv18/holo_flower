// SPDX-License-Identifier: GPL-3.0-or-later
// Bản dịch tiếng Anh, chia theo khu vực. Khóa = câu tiếng Việt gốc (giữ nguyên dấu, chữ hoa, dấu câu).
import common from './common.ts';
import pos from './pos.ts';
import catalog from './catalog.ts';
import partners from './partners.ts';
import admin from './admin.ts';
import server from './server.ts';
import legal from './legal.ts';
import flower from './flower.ts';

export const EN: Record<string, string> = { ...flower, ...legal, ...server, ...admin, ...partners, ...catalog, ...pos, ...common };
