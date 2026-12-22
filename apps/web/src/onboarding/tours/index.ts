// SPDX-License-Identifier: GPL-3.0-or-later
// Nội dung các tour của HOLO Flower. Chỉ là dữ liệu: câu tiếng Việt gốc (dịch ở ../i18n.en.ts) + tên data-tour.
// Thêm tour mới: viết một TourDef, thêm vào TOURS, gắn data-tour="..." vào JSX của màn tương ứng,
// thêm bản dịch tiếng Anh vào ../i18n.en.ts. onboarding.test.ts tự kiểm tra selector có trong mã nguồn.
import type { ChecklistItemDef, JourneyDef, TourDef } from '../types.ts';

const welcome: TourDef = {
  id: 'welcome',
  title: 'Chào mừng đến HOLO Flower',
  screen: 'Tổng quan',
  summary: 'Làm quen menu, đơn đặt hoa, màn bán hàng và danh sách việc cần làm.',
  routes: ['/'],
  steps: [
    {
      title: 'Chào mừng đến HOLO Flower',
      body: 'Hướng dẫn sẽ đi lần lượt qua các màn chính của tiệm hoa. Bấm "Tiếp" để xem, "Bỏ qua" để dừng; mở lại và tiếp tục bất cứ lúc nào ở mục Hướng dẫn.',
    },
    {
      target: ['nav-main', 'nav-mobile-menu'],
      title: 'Menu chính',
      body: 'Các màn được chia theo nhóm: Cửa hàng (bán hàng, đơn đặt hoa), Hoa & kho, Quản trị. Bạn chỉ thấy các màn mà tài khoản được phép dùng.',
      side: 'right',
    },
    {
      target: 'nav-pos',
      device: 'desktop',
      title: 'Bán tại quầy (F1)',
      body: 'Bấm đây hoặc phím F1 ở bất kỳ đâu để vào màn bán hàng tại quầy.',
      side: 'bottom',
    },
    {
      target: 'onb-checklist',
      route: '/',
      optional: true,
      title: 'Việc cần làm để bắt đầu',
      body: 'Danh sách 7 việc tự đánh dấu khi bạn làm xong (tính từ dữ liệu cửa hàng). Bấm một việc để được hướng dẫn từng bước.',
      side: 'bottom',
    },
    {
      target: 'onb-help',
      title: 'Cần trợ giúp?',
      body: 'Nút ❓ ở góc màn hình mở hướng dẫn từ màn đang xem đến hết, hoặc chỉ màn đó. Trang Hướng dẫn trong menu cho xem lại toàn bộ hoặc tiếp tục từ chỗ dừng.',
      side: 'left',
    },
  ],
};

const storeInfo: TourDef = {
  id: 'store-info',
  title: 'Cài đặt tiệm hoa',
  screen: 'Cài đặt tiệm hoa',
  summary: 'Thông tin in trên hóa đơn, số ngày tươi, cọc tối thiểu, giờ giao trễ.',
  routes: ['/settings'],
  perms: ['settings.manage'],
  steps: [
    {
      target: 'settings-store',
      route: '/settings',
      title: 'Thông tin tiệm hoa',
      body: 'Điền số điện thoại, địa chỉ, mã số thuế và lời chào cuối hóa đơn. Các thông tin này được in trên hóa đơn.',
      side: 'bottom',
    },
    {
      target: 'settings-flower',
      title: 'Hoa tươi và đơn đặt',
      body: 'Đặt số ngày tươi mặc định khi nhập lô, số ngày báo sắp héo, phần trăm cọc tối thiểu để chốt đơn đặt và số phút cho phép giao trễ.',
      side: 'top',
    },
    {
      target: 'settings-save',
      title: 'Lưu cài đặt',
      body: 'Bấm "Lưu cài đặt" sau khi sửa. Việc này trong danh sách tự đánh dấu xong khi đã có số điện thoại hoặc địa chỉ.',
      side: 'bottom',
    },
  ],
};

const products: TourDef = {
  id: 'products',
  title: 'Hoa, phụ kiện và mẫu hoa',
  screen: 'Hoa & hàng hóa',
  summary: 'Thêm hoa tươi (cành, bó), phụ kiện, mẫu hoa có công thức nguyên liệu; nhập từ Excel.',
  routes: ['/products'],
  perms: ['products.write'],
  steps: [
    {
      target: 'products-tabs',
      route: '/products',
      title: 'Mặt hàng, danh mục, đơn vị',
      body: 'Ba thẻ để quản lý mặt hàng, nhóm hàng (danh mục) và đơn vị tính (Cành, Bó, Bông, Giỏ...).',
      side: 'bottom',
    },
    {
      target: 'products-filter',
      title: 'Tìm và lọc',
      body: 'Gõ tên hoa, màu, mã hàng hoặc quét mã vạch; lọc theo danh mục, đang bán hoặc ngừng bán.',
      side: 'bottom',
    },
    {
      target: 'products-import',
      title: 'Nhập nhiều mặt hàng từ Excel',
      body: 'Tải file mẫu, điền danh sách, xem trước rồi nhập một lần.',
      side: 'bottom',
    },
    {
      target: 'products-add',
      title: 'Thêm mặt hàng',
      body: 'Bấm "Thêm sản phẩm" để mở form. Hướng dẫn sẽ tự đi tiếp khi form hiện ra.',
      side: 'bottom',
      advanceWhen: { appear: 'product-form' },
    },
    {
      target: 'product-form',
      optional: true,
      title: 'Thông tin mặt hàng',
      body: 'Chọn loại: hoa tươi (theo lô, có số ngày tươi), mẫu hoa (bó, giỏ, lẵng) hoặc phụ kiện. Nhập đơn vị cơ bản và giá; thêm đơn vị quy đổi như Bó = 20 Cành. Mẫu hoa đã lưu có thêm phần công thức nguyên liệu.',
      side: 'top',
    },
  ],
};

const inventory: TourDef = {
  id: 'inventory',
  title: 'Nhập hoa theo lô',
  screen: 'Nhập hàng & kho',
  summary: 'Phiếu nhập tự tạo lô theo ngày nhập và hạn tươi; xem tồn kho.',
  routes: ['/receipts', '/inventory'],
  perms: ['inventory.receive'],
  steps: [
    {
      target: 'receipts-new',
      route: '/receipts',
      title: 'Tạo phiếu nhập',
      body: 'Mỗi lần nhập hoa từ nhà vườn tạo một phiếu: chọn hoa, số lượng, giá nhập. Số lô và hạn tươi tự điền theo ngày nhập và số ngày tươi của hoa, sửa được nếu cần.',
      side: 'bottom',
    },
    {
      target: 'receipts-list',
      title: 'Xác nhận nhập kho',
      body: 'Kiểm hoa thực nhận rồi bấm "Xác nhận nhập kho". Phiếu đã nhập kho không sửa được, chỉ hủy (tồn kho được trả lại).',
      side: 'top',
    },
    {
      target: 'inventory-stats',
      route: '/inventory',
      title: 'Tồn kho',
      body: 'Số mặt hàng, giá trị tồn theo giá vốn và số hàng đã hết.',
      side: 'bottom',
    },
    {
      target: 'inventory-filter',
      title: 'Hàng sắp hết',
      body: 'Đánh dấu "Chỉ hàng hết / âm" để biết cần nhập gì. Bấm vào một dòng để xem thẻ kho (lịch sử nhập, xuất).',
      side: 'bottom',
    },
  ],
};

const lots: TourDef = {
  id: 'lots',
  title: 'Lô hoa và hạn tươi',
  screen: 'Lô hoa',
  summary: 'Lô quá hạn tươi, sắp héo; gia hạn khi hoa còn đẹp; hủy hoa có lý do; truy vết lô.',
  routes: ['/lots'],
  perms: ['inventory.read'],
  steps: [
    {
      target: 'lots-stats',
      route: '/lots',
      title: 'Lô cần xử lý',
      body: 'Số lô quá hạn tươi còn tồn (không bán được), lô sắp héo nên bán hoặc cắm trước, và lô đang cách ly / ngừng bán.',
      side: 'bottom',
    },
    {
      target: 'lots-filter',
      title: 'Lọc lô',
      body: 'Xem lô cần chú ý, sắp héo, quá hạn tươi hoặc tất cả lô còn tồn; tìm theo tên hoa, màu hoặc số lô.',
      side: 'bottom',
    },
    {
      target: 'lots-list',
      title: 'Chi tiết, gia hạn và hủy hoa',
      body: 'Bấm vào một lô để gia hạn tươi (tối đa 7 ngày, cần quyền), hủy hoa với nhóm lý do hao hụt, xem lô đã bán ở hóa đơn nào và dùng cho đơn đặt nào.',
      side: 'top',
    },
    {
      target: 'lots-export',
      title: 'Xuất Excel tồn theo lô',
      body: 'Tải danh sách lô đang lọc về máy.',
      side: 'left',
    },
  ],
};

const orders: TourDef = {
  id: 'orders',
  title: 'Đơn đặt hoa',
  screen: 'Đơn đặt hoa',
  summary: 'Nhận đơn theo dịp và mẫu, giờ giao, cọc; cắm hoa, ảnh cho khách duyệt, giao hàng.',
  routes: ['/orders'],
  perms: ['orders.read'],
  steps: [
    {
      target: 'orders-stats',
      route: '/orders',
      title: 'Lịch giao trong ngày',
      body: 'Đơn sắp đến giờ giao (trong 60 phút) và đơn đã quá giờ mà chưa giao. Danh sách xếp theo giờ giao, tự cập nhật mỗi phút.',
      side: 'bottom',
    },
    {
      target: 'orders-filter',
      title: 'Lọc đơn',
      body: 'Đơn đang làm, đơn giao trễ hoặc tất cả; lọc giao hôm nay, ngày mai; thợ cắm và người giao bật "Việc của tôi" để chỉ thấy đơn của mình.',
      side: 'bottom',
    },
    {
      target: 'orders-new',
      optional: true,
      title: 'Nhận đơn đặt',
      body: 'Ghi khách, dịp, mẫu hoa (tự lấy giá và công thức nguyên liệu), giờ giao, người nhận, lời chúc, có cho thay hoa khi thiếu không. Thu cọc rồi chốt đơn.',
      side: 'bottom',
    },
    {
      target: 'orders-list',
      title: 'Làm đơn từng bước',
      body: 'Bấm vào một đơn: chốt đơn, bắt đầu cắm, cắm xong (trừ hoa theo lô hạn gần trước), chụp ảnh cho khách duyệt, đóng gói, phân người giao, xác nhận đã giao kèm tên người nhận.',
      side: 'top',
    },
  ],
};

const seasons: TourDef = {
  id: 'seasons',
  title: 'Giá mùa vụ',
  screen: 'Giá mùa vụ',
  summary: 'Đặt giá cho dịp lễ (Valentine, 8/3, 20/10, Tết): tăng theo phần trăm hoặc giá riêng từng mặt hàng.',
  routes: ['/seasons'],
  perms: ['seasons.manage'],
  steps: [
    {
      target: 'seasons-note',
      route: '/seasons',
      title: 'Giá tự đổi theo dịp lễ',
      body: 'Trong khoảng ngày của mùa giá, giá bán lẻ tại quầy và giá gợi ý khi nhận đơn đặt mẫu hoa tự đổi theo giá mùa vụ. Hết mùa, giá tự về như cũ.',
      side: 'bottom',
    },
    {
      target: 'seasons-list',
      title: 'Danh sách mùa giá',
      body: 'Mùa đang trong khoảng ngày có nhãn Đang áp dụng. Hai mùa trùng ngày thì lấy mùa bắt đầu sau. Bấm một mùa để sửa hoặc tắt.',
      side: 'top',
    },
    {
      target: 'seasons-new',
      title: 'Thêm mùa giá',
      body: 'Bấm "Thêm mùa giá" để mở form. Hướng dẫn sẽ tự đi tiếp khi form hiện ra.',
      side: 'bottom',
      advanceWhen: { appear: 'season-form' },
    },
    {
      target: 'season-form',
      optional: true,
      title: 'Ngày, phần trăm tăng và giá riêng',
      body: 'Đặt tên (VD: 8/3), từ ngày đến ngày và phần trăm tăng giá chung, giá được làm tròn đến 1.000 đ. Hoa nào cần giá khác (hồng đỏ mùa Valentine...) thì thêm vào Giá riêng từng mặt hàng.',
      side: 'top',
    },
  ],
};

const customers: TourDef = {
  id: 'customers',
  title: 'Khách hàng và công nợ',
  screen: 'Khách hàng',
  summary: 'Tìm khách, khách sỉ, hạn mức nợ, sổ công nợ, lịch sử mua và thu nợ.',
  routes: ['/customers'],
  perms: ['customers.read'],
  steps: [
    {
      target: 'customers-search',
      route: '/customers',
      title: 'Tìm khách',
      body: 'Tìm theo tên, số điện thoại hoặc mã khách. Đánh dấu "Chỉ khách đang nợ" để biết ai còn nợ tiền hoa.',
      side: 'bottom',
    },
    {
      target: 'customers-list',
      title: 'Nhóm giá, hạn mức và số nợ',
      body: 'Khách nhóm Khách sỉ (shop hoa nhỏ, nhà hàng, công ty đặt thường xuyên) được tính giá sỉ. Bấm một khách để xem sổ công nợ, lịch sử mua hàng và thu nợ có in phiếu.',
      side: 'top',
    },
    {
      target: 'customers-add',
      optional: true,
      title: 'Thêm khách',
      body: 'Bấm "Thêm khách" để mở form. Cũng có thể thêm khách ngay ở màn bán hàng (F4). Hướng dẫn sẽ tự đi tiếp khi form hiện ra.',
      side: 'bottom',
      advanceWhen: { appear: 'customer-form' },
    },
    {
      target: 'customer-form',
      optional: true,
      title: 'Thông tin khách',
      body: 'Nhập tên, số điện thoại, địa chỉ, nhóm giá. Quản lý đặt hạn mức nợ (bán ghi nợ vượt hạn mức cần quản lý duyệt) và nợ đầu kỳ nếu khách đang nợ từ trước.',
      side: 'top',
    },
  ],
};

const sales: TourDef = {
  id: 'sales',
  title: 'Bán tại quầy',
  screen: 'Bán tại quầy',
  summary: 'Tìm hoa, xuất lô hạn tươi gần trước, giá mùa vụ, thanh toán và in lại.',
  routes: ['/pos'],
  perms: ['sales.create'],
  steps: [
    {
      target: 'pos-open-shift',
      route: '/pos',
      optional: true,
      title: 'Mở ca trước khi bán',
      body: 'Nhập tiền mặt đang có trong két rồi bấm "Mở ca". Hướng dẫn sẽ tự đi tiếp khi ca đã mở.',
      advanceWhen: { appear: 'pos-search' },
    },
    {
      target: 'pos-search',
      route: '/pos',
      title: 'Tìm hoa (F3)',
      body: 'Quét mã vạch hoặc gõ tên hoa, màu, mã hàng rồi Enter để thêm vào đơn. Phím F3 đưa con trỏ về ô này.',
      side: 'bottom',
    },
    {
      target: 'pos-drafts',
      title: 'Nhiều đơn cùng lúc (F2)',
      body: 'Mỗi tab là một đơn đang bán dở. F2 tạo đơn mới, Ctrl+Tab chuyển đơn.',
      side: 'bottom',
    },
    {
      target: 'pos-cart',
      title: 'Đơn hàng theo lô',
      body: 'Mỗi dòng ghi lô sẽ xuất: máy lấy lô hết tươi trước và chặn lô quá hạn tươi, cách ly hoặc ngừng bán. Trong mùa giá (Valentine, 8/3...) giá tự đổi theo giá mùa vụ.',
      side: 'top',
    },
    {
      target: 'pos-customer',
      title: 'Chọn khách (F4)',
      body: 'Gắn khách để theo dõi lịch sử mua hoặc ghi nợ. Không chọn = khách lẻ.',
      side: 'left',
    },
    {
      target: 'pos-totals',
      title: 'Tổng tiền và giảm giá đơn (F8)',
      body: 'Kiểm tra số tiền khách cần trả. F8 giảm giá cả đơn; vượt hạn mức sẽ cần quản lý nhập PIN.',
      side: 'left',
    },
    {
      target: 'pos-pay',
      title: 'Thanh toán (F9)',
      body: 'Tiền mặt (tự tính tiền thừa), chuyển khoản VietQR, thẻ, kết hợp hoặc ghi nợ.',
      side: 'top',
    },
    {
      target: 'pos-reprint',
      title: 'In lại đơn trước (F10)',
      body: 'Khách cần thêm một bản hóa đơn? Bấm đây hoặc F10.',
      side: 'top',
    },
    {
      target: 'pos-shortcuts',
      device: 'desktop',
      title: 'Phím tắt',
      body: 'Các phím tắt luôn hiện ở đây. Thuộc vài phím là bán nhanh hơn nhiều.',
      side: 'top',
    },
  ],
};

const reports: TourDef = {
  id: 'reports',
  title: 'Báo cáo',
  screen: 'Báo cáo',
  summary: 'Doanh thu tại quầy, doanh thu theo dịp, lãi từng đơn đặt, hao hụt hoa; xuất Excel.',
  routes: ['/reports', '/flower-reports'],
  perms: ['reports.view'],
  steps: [
    {
      target: 'reports-tabs',
      route: '/reports',
      title: 'Báo cáo bán tại quầy',
      body: 'Doanh thu và lãi gộp, công nợ khách hàng, đơn hủy.',
      side: 'bottom',
    },
    {
      target: 'reports-export',
      title: 'Xuất Excel / CSV',
      body: 'Tải báo cáo về máy để gửi kế toán hoặc lưu trữ.',
      side: 'left',
    },
    {
      target: 'freports-tabs',
      route: '/flower-reports',
      title: 'Báo cáo tiệm hoa',
      body: 'Doanh thu theo dịp (sinh nhật, khai trương, Valentine...), lãi từng đơn đặt sau chi phí hoa, hao hụt hoa theo lý do và tỷ lệ hủy trên lượng nhập.',
      side: 'bottom',
    },
  ],
};

const printing: TourDef = {
  id: 'printing',
  title: 'In hóa đơn',
  summary: 'Khổ giấy, in im lặng, in lại hóa đơn đã bán.',
  routes: ['/sales'],
  perms: ['settings.manage'],
  steps: [
    {
      target: 'settings-print',
      route: '/settings',
      title: 'Cài đặt in',
      body: 'Chọn khổ giấy 80 mm hoặc 58 mm. Bật "In im lặng" để in thẳng ra máy in mặc định, không hiện hộp thoại.',
      side: 'top',
    },
    {
      target: 'sales-list',
      route: '/sales',
      title: 'In lại hóa đơn đã bán',
      body: 'Bấm vào một đơn để xem chi tiết và in lại. Ở màn bán hàng, F10 in lại đơn vừa bán.',
      side: 'top',
    },
  ],
};

// Chưa có tour "Có gì mới": 0.1.0 là bản đầu tiên. Bản sau thêm TourDef với whatsNewVersion (xem docs/onboarding.md).
export const TOURS: TourDef[] = [welcome, storeInfo, products, seasons, inventory, lots, orders, sales, customers, reports, printing];

/**
 * Hành trình đầy đủ theo thứ tự nghiệp vụ tiệm hoa: cài đặt → mặt hàng → giá mùa vụ → nhập hoa theo lô
 * → lô hoa → đơn đặt hoa → bán tại quầy → khách hàng → báo cáo. Màn người dùng không có quyền thì tự bỏ qua
 * (thợ cắm: Tổng quan → Lô hoa → Đơn đặt hoa; người giao: Tổng quan → Đơn đặt hoa).
 */
export const FULL_JOURNEY: JourneyDef = {
  id: 'journey-full',
  title: 'Hướng dẫn đầy đủ',
  summary: 'Đi lần lượt qua các màn chính, từ cài đặt tiệm hoa, nhập hoa theo lô, đơn đặt hoa tới bán tại quầy và xem báo cáo.',
  tourIds: ['welcome', 'store-info', 'products', 'seasons', 'inventory', 'lots', 'orders', 'sales', 'customers', 'reports'],
  autoStartRoles: ['admin'],
};
export const JOURNEYS: JourneyDef[] = [FULL_JOURNEY];

/** Checklist người mới (chỉ hiện cho chủ tiệm, xem CHECKLIST_PERM). */
export const CHECKLIST: ChecklistItemDef[] = [
  { id: 'store-info', title: 'Điền thông tin tiệm hoa', tourId: 'store-info', fact: 'storeInfo' },
  { id: 'first-product', title: 'Thêm mặt hàng đầu tiên', tourId: 'products', fact: 'hasProduct' },
  { id: 'stock', title: 'Nhập hoa theo lô', tourId: 'inventory', fact: 'hasReceipt' },
  { id: 'lots', title: 'Kiểm tra lô sắp héo', tourId: 'lots', events: ['visit:/lots'] },
  { id: 'first-order', title: 'Xem đơn đặt hoa', tourId: 'orders', events: ['visit:/orders'] },
  { id: 'first-sale', title: 'Bán đơn đầu tiên tại quầy', tourId: 'sales', fact: 'hasSale' },
  { id: 'reports', title: 'Xem báo cáo', tourId: 'reports', events: ['visit:/reports'] },
];

/** Quyền cần có để thấy checklist người mới (chủ tiệm). */
export const CHECKLIST_PERM = 'settings.manage';
