import { doc, collection, db, ROOT_PATH, writeBatch, increment, getDocs } from '../config.js';
import { Utils } from '../utils.js';

let selectedStatsMonth = 'ALL';
let isStatsCollapsed = false;

const escapeHTML = (str) => {
    if (!str) return '';
    return String(str).replace(/[&<>'"]/g, tag => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[tag] || tag));
};

const getMonthKey = (ts) => {
    const d = new Date(ts || Date.now());
    const m = String(d.getMonth() + 1).padStart(2, '0');
    return `${d.getFullYear()}-${m}`;
};

const formatMonthLabel = (monthKey) => {
    const [y, m] = monthKey.split('-');
    return `T${m}/${y}`;
};

const normalizeBatchKey = (code) => {
    return String(code || '').toUpperCase().replace(/\s+/g, '').trim() || 'KHONGR0';
};

const getBaseBatchLabel = (l) => {
    if (l.sourceBatch) return String(l.sourceBatch).toUpperCase().trim();
    const raw = String(l.code || '').toUpperCase().trim();
    if (!raw) return 'KHÔNG RÕ';
    const cleaned = raw.replace(/(?:TD|HUY|D)-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/, '').trim();
    return cleaned || raw;
};

const getLogQuality = (l) => {
    if (l.quality === 'DAT' || l.quality === 'TD' || l.quality === 'HUY') return l.quality;
    if (l.type === 'DESTROY' || l.to === 'HUY') return 'HUY';

    const codeUpper = String(l.code || '').toUpperCase().trim();
    if (l.sourceBatch) {
        const prefix = String(l.sourceBatch).toUpperCase().trim();
        const suffix = codeUpper.startsWith(prefix) ? codeUpper.slice(prefix.length).trim() : codeUpper;
        if (/^HUY-/.test(suffix)) return 'HUY';
        if (/^TD-/.test(suffix)) return 'TD';
        if (/^D-/.test(suffix)) return 'DAT';
    }

    if (/HUY-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(codeUpper)) return 'HUY';
    if (/TD-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(codeUpper)) return 'TD';
    return 'DAT';
};

const isNuoiSoiLog = (l, houseAId) => {
    if (!l || l.canceled === true || l.status === 'CANCELED' || l.status === 'DELETED') return false;
    const codeUpper = String(l.code || '').toUpperCase().trim();
    const hasNuoiSoiMeta = Boolean(l.rackId) || Boolean(l.sourceBatch);

    if (l.type === 'IMPORT') {
        if (hasNuoiSoiMeta || l.to === 'KHO_TONG') return true;
        return houseAId ? l.to === houseAId : true;
    }

    if (l.type === 'DESTROY' || l.to === 'HUY') {
        if (hasNuoiSoiMeta || l.from === 'KHO_TONG') return true;
        if (houseAId) {
            if (l.from) return l.from === houseAId;
            return /HUY-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(codeUpper);
        }
        return !l.from || /HUY-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(codeUpper);
    }

    if (l.type === 'EXPORT') {
        if (hasNuoiSoiMeta || l.from === 'KHO_TONG') return true;
        return houseAId ? l.from === houseAId : /(?:TD|D)-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(codeUpper);
    }

    return false;
};

const buildNuoiSoiStats = (supplies, racks, houseAId) => {
    const validLogs = supplies.filter(l => isNuoiSoiLog(l, houseAId));
    const rackStockByKey = {};

    // Gom tồn thực tế đang còn trên các giàn nuôi sợi theo từng mã lô
    (Array.isArray(racks) ? racks : []).forEach(r => {
        const bMap = { ...(r.batches || {}) };
        if (r.batch && r.qty) bMap[r.batch] = (bMap[r.batch] || 0) + Number(r.qty);
        Object.entries(bMap).forEach(([code, q]) => {
            const qty = Number(q) || 0;
            if (qty > 0) {
                const key = normalizeBatchKey(code);
                rackStockByKey[key] = (rackStockByKey[key] || 0) + qty;
            }
        });
    });

    const batchMap = {};
    const ensureBatch = (rawLabel) => {
        const key = normalizeBatchKey(rawLabel);
        if (!batchMap[key]) {
            batchMap[key] = {
                key,
                code: rawLabel,
                importQty: 0,
                inocDate: '',
                firstImportTime: null,
                firstAnyTime: null,
                dat: 0,
                td: 0,
                nhiem: 0
            };
        }
        return batchMap[key];
    };

    // Bước 1: Gom chính xác Nhập / Đạt / Tận dụng / Nhiễm về đúng từng Mã Lô gốc
    validLogs.forEach(l => {
        const qty = Number(l.qty) || 0;
        if (qty <= 0) return;

        const ts = Number(l.time) || Date.now();

        if (l.type === 'IMPORT') {
            const label = String(l.code || 'KHÔNG RÕ').toUpperCase().trim();
            const b = ensureBatch(label);
            b.importQty += qty;
            if (b.firstImportTime === null || ts < b.firstImportTime) b.firstImportTime = ts;
            if (b.firstAnyTime === null || ts < b.firstAnyTime) b.firstAnyTime = ts;
            if (l.inocDate && !b.inocDate) b.inocDate = l.inocDate;
        } else if (l.type === 'EXPORT' || l.type === 'DESTROY' || l.to === 'HUY') {
            const label = getBaseBatchLabel(l);
            const b = ensureBatch(label);
            if (b.firstAnyTime === null || ts < b.firstAnyTime) b.firstAnyTime = ts;

            const quality = getLogQuality(l);
            if (quality === 'HUY') b.nhiem += qty;
            else if (quality === 'TD') b.td += qty;
            else b.dat += qty;
        }
    });

    // Bước 2: Tính tỷ lệ riêng cho từng Mã Lô (luôn đảm bảo Đạt% + TD% + Nhiễm% = 100%)
    const monthsMap = {};
    const ensureMonth = (mKey) => {
        if (!monthsMap[mKey]) {
            monthsMap[mKey] = {
                monthKey: mKey,
                totalImport: 0,
                batches: [],
                dat: 0,
                td: 0,
                nhiem: 0,
                sumDatPct: 0,
                sumTdPct: 0,
                sumNhiemPct: 0,
                evaluatedBatches: 0
            };
        }
        return monthsMap[mKey];
    };

    Object.values(batchMap).forEach(b => {
        const totalOut = b.dat + b.td + b.nhiem;
        const isEvaluated = totalOut > 0;
        const onRackQty = rackStockByKey[b.key] || 0;

        const datPctNum = isEvaluated ? (b.dat / totalOut) * 100 : null;
        const tdPctNum = isEvaluated ? (b.td / totalOut) * 100 : null;
        const nhiemPctNum = isEvaluated ? (b.nhiem / totalOut) * 100 : null;

        const refTime = b.firstImportTime !== null ? b.firstImportTime : (b.firstAnyTime || Date.now());
        const mKey = getMonthKey(refTime);
        const mObj = ensureMonth(mKey);

        mObj.totalImport += b.importQty;
        mObj.dat += b.dat;
        mObj.td += b.td;
        mObj.nhiem += b.nhiem;

        if (isEvaluated) {
            mObj.sumDatPct += datPctNum;
            mObj.sumTdPct += tdPctNum;
            mObj.sumNhiemPct += nhiemPctNum;
            mObj.evaluatedBatches += 1;
        }

        mObj.batches.push({
            ...b,
            totalOut,
            onRackQty,
            isEvaluated,
            datPct: isEvaluated ? datPctNum.toFixed(1) : null,
            tdPct: isEvaluated ? tdPctNum.toFixed(1) : null,
            nhiemPct: isEvaluated ? nhiemPctNum.toFixed(1) : null
        });
    });

    // Bước 3: Tính trung bình cộng tỷ lệ theo Tháng trên các mã lô đã lọc
    return Object.values(monthsMap)
        .map(m => {
            m.batches.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
            const k = m.evaluatedBatches;
            const totalProcessed = m.dat + m.td + m.nhiem;
            return {
                monthKey: m.monthKey,
                totalImport: m.totalImport,
                batches: m.batches,
                totalBatches: m.batches.length,
                evaluatedBatches: k,
                dat: m.dat,
                td: m.td,
                nhiem: m.nhiem,
                totalProcessed,
                datPct: k > 0 ? (m.sumDatPct / k).toFixed(1) : '0.0',
                tdPct: k > 0 ? (m.sumTdPct / k).toFixed(1) : '0.0',
                nhiemPct: k > 0 ? (m.sumNhiemPct / k).toFixed(1) : '0.0'
            };
        })
        .sort((a, b) => b.monthKey.localeCompare(a.monthKey));
};

if (!window.showReceipt) {
    window.showReceipt = function(title, user, items, note, qrOrderCode = null) {
        const timeStr = new Date().toLocaleString('vi-VN');
        let itemsHtml = items.map(i => `<div class="flex justify-between border-b border-dashed border-slate-300 py-2"><span class="font-bold">${i.label}</span><span class="text-right">${i.value}</span></div>`).join('');
        let qrHtml = qrOrderCode ? `<div class="flex flex-col items-center mt-4 pt-4 border-t-2 border-slate-800"><div class="text-[10px] mb-2 font-bold uppercase">Quét để truy xuất nguồn gốc</div><div id="receipt-qr" class="p-2 bg-white border-2 border-slate-200 rounded-xl"></div><div class="text-[9px] mt-1 font-bold">${qrOrderCode}</div></div>` : '';

        let html = `
        <div id="print-section" class="bg-white p-6 text-slate-800 rounded-xl mx-auto w-full max-w-[120mm] shadow-2xl border border-slate-200 relative" style="font-family: 'Courier New', Courier, monospace;">
            <div class="text-center mb-6">
                <h2 class="text-2xl font-black uppercase tracking-widest text-slate-900">NẤM ÔNG 5</h2>
                <p class="text-[10px] text-slate-500 font-bold tracking-widest">NÔNG NGHIỆP HỮU CƠ THỰC CHẤT</p>
                <div class="border-b-2 border-slate-800 w-16 mx-auto mt-3"></div>
            </div>
            <h1 class="text-lg font-black text-center uppercase mb-6 text-slate-800">${title}</h1>
            <div class="text-xs mb-4 space-y-1 text-slate-700">
                <div class="flex justify-between"><span>Thời gian:</span><span class="font-bold">${timeStr}</span></div>
                <div class="flex justify-between"><span>Người lập:</span><span class="font-bold">${user}</span></div>
            </div>
            <div class="border-t-2 border-slate-800 pt-2 mb-2 text-sm text-slate-800">
                ${itemsHtml}
            </div>
            ${note ? `<div class="text-xs mt-4 italic text-slate-600">Ghi chú: ${note}</div>` : ''}
            ${qrHtml}
            <div class="mt-8 flex justify-between text-xs text-center px-2 text-slate-800">
                <div>
                    <p class="font-bold mb-10">Người nhận</p>
                    <p class="italic text-slate-400">(Ký, họ tên)</p>
                </div>
                <div>
                    <p class="font-bold mb-10">Người lập</p>
                    <p class="font-bold text-slate-700">${user}</p>
                </div>
            </div>
        </div>
        <div class="mt-4 flex gap-2 justify-center hide-on-print relative z-50">
            <button onclick="window.print()" class="bg-blue-600 active:bg-blue-700 text-white px-5 py-3 rounded-xl font-bold shadow-lg flex items-center gap-2"><i class="fas fa-print"></i> IN / LƯU ẢNH</button>
            <button onclick="document.getElementById('receipt-overlay').remove()" class="bg-slate-200 active:bg-slate-300 text-slate-700 px-5 py-3 rounded-xl font-bold shadow-md">ĐÓNG</button>
        </div>
        <style>
            @media print {
                body * { visibility: hidden !important; }
                #receipt-overlay { background: transparent !important; }
                #print-section, #print-section * { visibility: visible !important; }
                #print-section { position: absolute; left: 0; top: 0; width: 100%; box-shadow: none; border: none; margin: 0; padding: 15px; }
                .hide-on-print { display: none !important; }
            }
        </style>
        `;
        const overlay = document.createElement('div');
        overlay.id = 'receipt-overlay';
        overlay.className = 'fixed inset-0 bg-slate-900/80 z-[9999] flex items-center justify-center p-4 overflow-y-auto animate-fade-in';
        overlay.innerHTML = `<div class="w-full max-w-lg my-auto">${html}</div>`;
        document.body.appendChild(overlay);
    };
}

window.NuoiSoi_Action = {
    filterMonth: (val) => {
        if (!window._tempIsDirector) return;
        selectedStatsMonth = val || 'ALL';
        if (window._tempNuoiSoiRenderArgs) {
            NuoiSoi.render(window._tempNuoiSoiRenderArgs.data, window._tempNuoiSoiRenderArgs.user);
        }
    },
    toggleStats: () => {
        if (!window._tempIsDirector) return;
        isStatsCollapsed = !isStatsCollapsed;
        if (window._tempNuoiSoiRenderArgs) {
            NuoiSoi.render(window._tempNuoiSoiRenderArgs.data, window._tempNuoiSoiRenderArgs.user);
        }
    },
    exportStatsCSV: () => {
        if (!window._tempIsDirector) return Utils.toast("Chỉ Giám đốc mới được xuất thống kê này!", "err");
        const rows = window._tempNuoiSoiStats || [];
        if (!rows.length) return Utils.toast("Chưa có dữ liệu thống kê để xuất!", "err");

        const toCSV = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
        let csv = '\uFEFF"Tháng","Số lượng nhập","Số lô đã lọc / Tổng lô","Chi tiết theo mã lô (SL | Đạt% | Nhiễm%)","Tổng đạt","TB Đạt theo lô (%)","Tổng tận dụng","TB TD theo lô (%)","Tổng nhiễm","TB Nhiễm theo lô (%)"\n';

        rows.forEach(m => {
            const batchStr = m.batches
                .map(b => {
                    const name = b.inocDate ? `${b.inocDate} (${b.code})` : b.code;
                    const qtyText = b.importQty > 0 ? b.importQty : `${b.totalOut} đã lọc`;
                    const statusSuffix = b.onRackQty > 0 ? ` - tồn ${b.onRackQty}` : '';
                    const rateText = b.isEvaluated
                        ? `Đạt ${b.datPct}% / Nhiễm ${b.nhiemPct}%${b.td > 0 ? ` / TD ${b.tdPct}%` : ''}${statusSuffix}`
                        : `Đang ủ${statusSuffix}`;
                    return `${name}: ${qtyText} [${rateText}]`;
                })
                .join(' | ');
            csv += [
                toCSV(formatMonthLabel(m.monthKey)),
                toCSV(m.totalImport),
                toCSV(`${m.evaluatedBatches}/${m.totalBatches}`),
                toCSV(batchStr || '--'),
                toCSV(m.dat),
                toCSV(`${m.datPct}%`),
                toCSV(m.td),
                toCSV(`${m.tdPct}%`),
                toCSV(m.nhiem),
                toCSV(`${m.nhiemPct}%`)
            ].join(',') + '\n';
        });

        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const now = new Date();
        link.href = url;
        link.download = `ThongKe_NuoiSoi_${now.getDate()}_${now.getMonth() + 1}_${now.getFullYear()}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        Utils.toast("✅ Đã xuất file thống kê nuôi sợi!");
    },
    merge: async (targetRackId, batchCode) => {
        if(!confirm(`⚠️ GOM MÃ LÔ: "${batchCode}"\nHệ thống sẽ quét và hút toàn bộ phôi mã này từ các giàn khác về giàn ${targetRackId}. Bạn có chắc chắn?`)) return;
        try {
            const allRacks = window._tempNuoiSoiData || [];
            let totalToAdd = 0; const batchDb = writeBatch(db); let foundOther = false;
            
            allRacks.forEach(r => {
                if(r.id !== targetRackId) {
                    let bMap = r.batches || {};
                    if (r.batch && r.qty) bMap[r.batch] = (bMap[r.batch]||0) + Number(r.qty); 
                    if(bMap[batchCode] && bMap[batchCode] > 0) {
                        foundOther = true; totalToAdd += bMap[batchCode]; 
                        delete bMap[batchCode]; 
                        batchDb.set(doc(db, `${ROOT_PATH}/nuoisoi_A`, r.id), { batches: bMap, time: r.time || Date.now(), batch: '', qty: 0 }); 
                    }
                }
            });

            if(foundOther) {
                let targetRack = allRacks.find(r => r.id === targetRackId) || { batches: {} };
                let tMap = targetRack.batches || {};
                if (targetRack.batch && targetRack.qty) tMap[targetRack.batch] = (tMap[targetRack.batch]||0) + Number(targetRack.qty);
                tMap[batchCode] = (tMap[batchCode] || 0) + totalToAdd; 
                
                let tTime = targetRack.time || Date.now();
                batchDb.set(doc(db, `${ROOT_PATH}/nuoisoi_A`, targetRackId), { batches: tMap, batch: '', qty: 0, time: tTime });
                
                await batchDb.commit(); 
                Utils.modal(null); Utils.toast(`✅ Đã gom thêm ${totalToAdd} bịch phôi về giàn ${targetRackId}!`);
            } else { 
                Utils.toast(`Không có giàn nào khác chứa mã ${batchCode} để gom.`, "info"); 
            }
        } catch(error) { Utils.toast("❌ Lỗi khi gom giàn: " + error.message, "err"); }
    },
    clearRack: async (id, rackDataStr, userName) => {
        if(!confirm(`⚠️ BẠN CHẮC CHẮN MUỐN XÓA SẠCH GIÀN ${id}?\nToàn bộ phôi trên giàn này sẽ bị xóa khỏi hệ thống.`)) return;
        try {
            Utils.toast("⏳ Đang dọn giàn và tính toán số liệu...", "info");
            let rack = JSON.parse(decodeURIComponent(rackDataStr));
            let batches = rack.batches || {};
            const batchKeys = Object.keys(batches);
            
            let allLogs = [];
            if(batchKeys.length > 0) {
                const snap = await getDocs(collection(db, `${ROOT_PATH}/supplies`));
                allLogs = snap.docs.map(d => d.data());
            }
            
            const batchDb = writeBatch(db);
            batchDb.set(doc(db, `${ROOT_PATH}/nuoisoi_A`, id), { batches: {}, batch: '', qty: 0, time: Date.now() });
            await batchDb.commit(); 
            
            Utils.modal(null); Utils.toast(`✅ Đã dọn sạch giàn ${id}!`);

            if(batchKeys.length > 0) {
                setTimeout(() => {
                    if(confirm(`Bạn có muốn xuất PHIẾU TỔNG KẾT GIÀN ${id} không?`)) {
                        let items = [];
                        batchKeys.forEach(bCode => {
                            const bKey = normalizeBatchKey(bCode);
                            let importLogs = allLogs.filter(l => l.type === 'IMPORT' && normalizeBatchKey(l.code) === bKey);
                            let totalImport = importLogs.reduce((s, l) => s + Number(l.qty||0), 0);
                            let importTime = importLogs.length ? new Date(Math.min(...importLogs.map(l => l.time))).toLocaleDateString('vi-VN') : '--';

                            const outLogs = allLogs.filter(l => l.type !== 'IMPORT' && normalizeBatchKey(getBaseBatchLabel(l)) === bKey);
                            let datQty = outLogs.filter(l => getLogQuality(l) === 'DAT').reduce((s, l) => s + Number(l.qty||0), 0);
                            let tdQty = outLogs.filter(l => getLogQuality(l) === 'TD').reduce((s, l) => s + Number(l.qty||0), 0);
                            let huyQty = outLogs.filter(l => getLogQuality(l) === 'HUY').reduce((s, l) => s + Number(l.qty||0), 0);

                            huyQty += Number(batches[bCode]);
                            const totalOut = datQty + tdQty + huyQty;
                            const denom = totalOut > 0 ? totalOut : totalImport;

                            items.push({ label: `<span class="text-blue-700 underline text-base">MÃ LÔ: ${escapeHTML(bCode)}</span>`, value: "" });
                            items.push({ label: `Ngày lên giàn`, value: importTime });
                            items.push({ label: `Tổng nhập (A)`, value: `${totalImport.toLocaleString()} bịch` });
                            items.push({ label: `✅ Đạt`, value: `${datQty.toLocaleString()} (${denom?((datQty/denom)*100).toFixed(1):0}%)` });
                            items.push({ label: `♻️ Tận dụng`, value: `${tdQty.toLocaleString()} (${denom?((tdQty/denom)*100).toFixed(1):0}%)` });
                            items.push({ label: `🗑️ Hủy/Hao hụt`, value: `${huyQty.toLocaleString()} (${denom?((huyQty/denom)*100).toFixed(1):0}%)` });
                        });
                        window.showReceipt(`TỔNG KẾT TỶ LỆ DỌN GIÀN ${id}`, userName, items, "Tỷ lệ tính trên tổng phôi đã lọc/xử lý của lô.");
                    }
                }, 300);
            }
        } catch(e) { Utils.toast("❌ Lỗi dọn giàn: " + e.message, "err"); }
    },
    edit: (id, rackDataStr, userName) => {
        let rack = JSON.parse(decodeURIComponent(rackDataStr));
        let batches = rack.batches || {};
        if(rack.batch && rack.qty) batches[rack.batch] = (batches[rack.batch]||0) + Number(rack.qty);

        let wasEmpty = Object.keys(batches).length === 0;

        const batchKeys = Object.keys(batches).filter(k => batches[k] > 0);
        let firstBatchQty = batchKeys.length ? batches[batchKeys[0]] : 0;

        let listHtml = batchKeys.length ? batchKeys.map(k => `
            <div class="flex flex-col gap-1 bg-white p-2 mb-2 border border-slate-200 rounded shadow-sm">
                <div class="flex justify-between items-center text-xs">
                    <span class="font-bold text-slate-700">${escapeHTML(k)}</span>
                    <span class="font-black text-blue-600 bg-blue-50 px-2 rounded">${batches[k].toLocaleString()} bịch</span>
                </div>
                <div class="flex justify-end border-t border-slate-50 pt-1.5 mt-0.5">
                    <button onclick="window.NuoiSoi_Action.merge('${id}', '${k}')" class="text-[9px] bg-indigo-50 text-indigo-700 font-bold px-2 py-1.5 rounded hover:bg-indigo-100 flex items-center gap-1 shadow-sm"><i class="fas fa-magnet"></i> Gom các giàn khác về đây</button>
                </div>
            </div>
        `).join('') : '<div class="text-[10px] text-center text-slate-400 py-2 italic">Giàn đang trống, chưa có lô nào!</div>';

        let selectHtml = batchKeys.length ? batchKeys.map(k => `<option value="${escapeHTML(k)}" data-qty="${batches[k]}">Lô: ${escapeHTML(k)}</option>`).join('') : '<option value="">-- Trống --</option>';

        const houses = window._tempHouses || [];
        const houseA = window._tempHouseA || {};

        Utils.modal(`THAO TÁC GIÀN ${id}`, `
            <div class="flex gap-1 bg-slate-100 p-1 rounded-lg mb-3">
                <button id="btn-tab-nhap" class="flex-1 py-2 text-xs font-bold bg-white text-blue-600 rounded shadow-sm transition">QUẢN LÝ GIÀN</button>
                <button id="btn-tab-xuat" class="flex-1 py-2 text-xs font-bold text-slate-500 rounded transition">LỌC & XUẤT PHÔI</button>
            </div>
            <div id="tab-nhap" class="space-y-3 animate-fade-in">
                <div class="bg-slate-50 p-2 rounded-xl border border-slate-200">
                    <div class="text-[10px] font-bold text-slate-400 mb-1.5 uppercase tracking-wide">📦 Các lô đang có trên giàn:</div>
                    <div class="max-h-36 overflow-y-auto pr-1">${listHtml}</div>
                </div>
                <div class="border-t border-dashed border-slate-300 pt-3">
                    <label class="text-[10px] font-bold text-blue-600 uppercase block mb-1">➕ Thêm Lô Phôi mới vào giàn:</label>
                    <div class="flex gap-2">
                        <input type="text" id="ns-add-batch" class="w-[55%] p-2 border border-slate-300 rounded-lg text-sm font-bold uppercase outline-none focus:border-blue-500" placeholder="Mã lô (VD: 049-13/1)">
                        <input type="number" id="ns-add-qty" class="w-[45%] p-2 border border-slate-300 rounded-lg text-sm font-bold text-center outline-none focus:border-blue-500" placeholder="Số lượng">
                    </div>
                    <div class="mt-2 flex items-center gap-2">
                        <label class="text-[10px] font-bold text-slate-500 whitespace-nowrap">Ngày cấy (tùy chọn):</label>
                        <input type="date" id="ns-add-inoc-date" class="flex-1 p-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-700 outline-none focus:border-blue-500">
                    </div>
                    <button id="btn-save-nhap" class="w-full py-2.5 bg-blue-600 active:bg-blue-700 text-white font-bold rounded-lg mt-2 shadow-md flex justify-center items-center gap-2"><i class="fas fa-plus-circle"></i> CỘNG VÀO GIÀN NÀY</button>
                </div>
                <button onclick="window.NuoiSoi_Action.clearRack('${id}', '${rackDataStr}', '${userName}')" class="w-full py-2 bg-red-50 text-red-600 font-bold rounded-lg mt-2 border border-red-200 flex justify-center items-center gap-2 transition hover:bg-red-100"><i class="fas fa-trash-alt"></i> XÓA SẠCH GIÀN NÀY</button>
            </div>
            <div id="tab-xuat" class="hidden space-y-3 animate-fade-in">
                <div class="bg-blue-50 p-2.5 rounded-xl border border-blue-200 flex justify-between items-center mb-2 shadow-sm">
                    <select id="ns-x-source" onchange="document.getElementById('ns-x-ton').innerText = this.options[this.selectedIndex].getAttribute('data-qty')" class="p-1 rounded border border-blue-200 text-xs font-bold text-blue-800 outline-none max-w-[140px] shadow-sm">${selectHtml}</select>
                    <span class="text-[10px] font-bold text-blue-800">Tồn lô này: <span id="ns-x-ton" class="text-base text-blue-600">${firstBatchQty}</span></span>
                </div>
                <div class="bg-green-50 p-3 rounded-xl border border-green-200 shadow-sm">
                    <label class="text-[10px] font-bold text-green-700 uppercase block mb-2">🍄 Xuất Phôi ĐẠT (Lên nhà trồng):</label>
                    <div class="flex gap-2">
                        <input type="number" id="ns-x-dat" class="w-1/3 p-2 rounded-lg border border-green-300 text-sm font-bold text-center outline-none focus:border-green-500" placeholder="SL Đạt">
                        <select id="ns-x-house" class="flex-1 p-2 rounded-lg border border-green-300 text-xs font-bold outline-none focus:border-green-500"><option value="">-- Chọn Nhà Trồng --</option>${houses.filter(h => h.id !== houseA.id).map(h => `<option value="${h.id}">${escapeHTML(h.name)}</option>`).join('')}</select>
                    </div>
                </div>
                <div class="flex gap-2">
                    <div class="bg-orange-50 p-3 rounded-xl border border-orange-200 flex-1 flex flex-col gap-2 shadow-sm">
                        <label class="text-[10px] font-bold text-orange-700 uppercase">♻️ Tận Dụng:</label>
                        <input type="number" id="ns-x-td" class="w-full p-2 rounded-lg border border-orange-300 text-sm font-bold text-center outline-none" placeholder="SL TD">
                        <select id="ns-x-td-house" class="w-full p-2 rounded-lg border border-orange-300 text-[10px] font-bold outline-none"><option value="">- Vào Nhà -</option>${houses.filter(h => h.id !== houseA.id).map(h => `<option value="${h.id}">${escapeHTML(h.name)}</option>`).join('')}</select>
                    </div>
                    <div class="bg-red-50 p-3 rounded-xl border border-red-200 flex-1 flex flex-col gap-2 shadow-sm">
                        <label class="text-[10px] font-bold text-red-700 uppercase">🗑️ Hư Hỏng / Nhiễm:</label>
                        <input type="number" id="ns-x-huy" class="w-full p-2 rounded-lg border border-red-300 text-sm font-bold text-center outline-none" placeholder="SL Nhiễm">
                        <div class="text-[9px] text-red-400 italic text-center mt-auto font-bold">Hủy bỏ hoàn toàn</div>
                    </div>
                </div>
                <button id="btn-save-xuat" class="w-full py-3 bg-green-600 active:bg-green-700 text-white font-bold rounded-lg mt-2 shadow-md">XÁC NHẬN XUẤT LÔ NÀY</button>
            </div>
        `, []);

        setTimeout(() => {
            const btnTNhap = document.getElementById('btn-tab-nhap'); const btnTXuat = document.getElementById('btn-tab-xuat');
            const tabNhap = document.getElementById('tab-nhap'); const tabXuat = document.getElementById('tab-xuat');
            btnTNhap.onclick = () => { tabNhap.classList.remove('hidden'); tabXuat.classList.add('hidden'); btnTNhap.className = "flex-1 py-2 text-xs font-bold bg-white text-blue-600 rounded shadow-sm transition"; btnTXuat.className = "flex-1 py-2 text-xs font-bold text-slate-500 rounded transition"; };
            btnTXuat.onclick = () => { tabXuat.classList.remove('hidden'); tabNhap.classList.add('hidden'); btnTXuat.className = "flex-1 py-2 text-xs font-bold bg-white text-blue-600 rounded shadow-sm transition"; btnTNhap.className = "flex-1 py-2 text-xs font-bold text-slate-500 rounded transition"; };

            document.getElementById('btn-save-nhap').onclick = async () => {
                try {
                    const b = document.getElementById('ns-add-batch').value.toUpperCase().trim(); 
                    const q = Number(document.getElementById('ns-add-qty').value);
                    const inocRaw = document.getElementById('ns-add-inoc-date')?.value || '';
                    let inocDate = '';
                    if (inocRaw) {
                        const [iy, im, iday] = inocRaw.split('-');
                        inocDate = `${iday}/${im}/${iy}`;
                    }
                    if(!b || q <= 0) return Utils.toast("Nhập thiếu Mã Lô hoặc Số Lượng!", "err");
                    
                    document.getElementById('btn-save-nhap').disabled = true;
                    batches[b] = (batches[b] || 0) + q;
                    const batchDb = writeBatch(db); 
                    
                    let saveTime = wasEmpty ? Date.now() : (rack.time || Date.now());
                    batchDb.set(doc(db, `${ROOT_PATH}/nuoisoi_A`, id), { batches: batches, time: saveTime, batch: '', qty: 0 });
                    
                    const houseAId = houseA?.id || 'KHO_TONG';
                    batchDb.set(doc(collection(db, `${ROOT_PATH}/supplies`)), {
                        type: 'IMPORT',
                        to: houseAId,
                        code: b,
                        qty: q,
                        inocDate: inocDate,
                        user: userName,
                        time: Date.now(),
                        note: `Nhập lên Giàn ${id}`,
                        rackId: id
                    });
                    
                    await batchDb.commit(); 
                    Utils.modal(null); Utils.toast("✅ Đã xếp phôi lên giàn!");

                    setTimeout(() => {
                        if(confirm("Bạn có muốn xuất PHIẾU NHẬP KHU NUÔI SỢI không?")) {
                            const receiptItems = [
                                { label: "Vị trí giàn", value: `Giàn ${id}` },
                                { label: "Mã Lô", value: escapeHTML(b) },
                                { label: "Số lượng nhập", value: `${q.toLocaleString()} bịch` }
                            ];
                            if (inocDate) receiptItems.splice(2, 0, { label: "Ngày cấy", value: inocDate });
                            window.showReceipt("PHIẾU NHẬP KHU NUÔI SỢI", userName, receiptItems, "Phôi được kiểm tra và xếp lên giàn chờ ủ tơ.");
                        }
                    }, 300);
                } catch(error) {
                    Utils.toast("❌ Lỗi lưu dữ liệu: " + error.message, "err");
                    document.getElementById('btn-save-nhap').disabled = false;
                }
            };

            document.getElementById('btn-save-xuat').onclick = async () => {
                try {
                    const sourceBatch = document.getElementById('ns-x-source').value;
                    if(!sourceBatch) return Utils.toast("Chưa chọn Mã Lô để xuất!", "err");

                    const qDat = Number(document.getElementById('ns-x-dat').value) || 0; const targetHouse = document.getElementById('ns-x-house').value;
                    const qTD = Number(document.getElementById('ns-x-td').value) || 0; const targetHouseTD = document.getElementById('ns-x-td-house').value;
                    const qHuy = Number(document.getElementById('ns-x-huy').value) || 0;

                    const totalExport = qDat + qTD + qHuy;
                    if(totalExport <= 0) return Utils.toast("Chưa nhập số lượng để xuất!", "err");
                    
                    if(totalExport > batches[sourceBatch]) {
                        alert(`❌ CẢNH BÁO: KHO KHÔNG ĐỦ PHÔI!\n\nLô ${sourceBatch} trên giàn chỉ còn ${batches[sourceBatch]} bịch.\nBạn đang cố gắng xuất ra ${totalExport} bịch.`);
                        return Utils.toast(`Vượt quá số lượng tồn của Lô ${sourceBatch}!`, "err");
                    }
                    if(qDat > 0 && !targetHouse) return Utils.toast("Vui lòng chọn Nhà Trồng cho phôi Đạt!", "err");
                    if(qTD > 0 && !targetHouseTD) return Utils.toast("Vui lòng chọn Nhà Trồng cho phôi Tận Dụng!", "err");

                    document.getElementById('btn-save-xuat').disabled = true;
                    Utils.toast("⏳ Đang xử lý xuất phôi...", "info");

                    const batchDb = writeBatch(db);
                    const houseAId = houseA?.id || 'KHO_TONG';

                    batches[sourceBatch] -= totalExport;
                    if(batches[sourceBatch] <= 0) delete batches[sourceBatch]; 
                    
                    batchDb.set(doc(db, `${ROOT_PATH}/nuoisoi_A`, id), { batches: batches, time: rack.time || Date.now(), batch: '', qty: 0 });

                    const dObj = new Date();
                    const dateStr = ('0' + dObj.getDate()).slice(-2) + '/' + ('0' + (dObj.getMonth()+1)).slice(-2) + '/' + dObj.getFullYear().toString().slice(-2);

                    if(qDat > 0) {
                        const codeDat = `${sourceBatch}D-${dateStr}`;
                        batchDb.set(doc(collection(db, `${ROOT_PATH}/supplies`)), { type:'EXPORT', quality:'DAT', from:houseAId, to:targetHouse, code:codeDat, qty:qDat, user:userName, time:Date.now(), rackId: id, sourceBatch: sourceBatch });
                        batchDb.set(doc(db, `${ROOT_PATH}/houses`, targetHouse), { status:'ACTIVE', batchQty: increment(qDat), currentBatch:codeDat }, { merge: true });
                    }
                    if(qTD > 0) {
                        const codeTD = `${sourceBatch}TD-${dateStr}`;
                        batchDb.set(doc(collection(db, `${ROOT_PATH}/supplies`)), { type:'EXPORT', quality:'TD', from:houseAId, to:targetHouseTD, code:codeTD, qty:qTD, user:userName, time:Date.now(), rackId: id, sourceBatch: sourceBatch });
                        batchDb.set(doc(db, `${ROOT_PATH}/houses`, targetHouseTD), { status:'ACTIVE', batchQty: increment(qTD), currentBatch:codeTD }, { merge: true });
                    }
                    if(qHuy > 0) {
                        const codeHuy = `${sourceBatch}HUY-${dateStr}`;
                        batchDb.set(doc(collection(db, `${ROOT_PATH}/supplies`)), { type:'DESTROY', quality:'HUY', from:houseAId, to:'HUY', code:codeHuy, qty:qHuy, user:userName, time:Date.now(), rackId: id, sourceBatch: sourceBatch });
                    }

                    await batchDb.commit(); 
                    Utils.modal(null); 
                    Utils.toast("🚀 Đã xuất và tạo mã lô tự động!");

                    setTimeout(() => {
                        if(confirm("Bạn có muốn xuất PHIẾU LỌC & CHUYỂN NHÀ không?")) {
                            let items = [{ label: "Xuất từ Giàn", value: id }, { label: "Mã Lô", value: escapeHTML(sourceBatch) }];
                            if(qDat > 0) { const hName = houses.find(x=>x.id===targetHouse)?.name||''; items.push({ label: `Phôi đạt ➔ ${escapeHTML(hName)}`, value: `${qDat.toLocaleString()} bịch` }); }
                            if(qTD > 0) { const hNameTD = houses.find(x=>x.id===targetHouseTD)?.name||''; items.push({ label: `Tận dụng ➔ ${escapeHTML(hNameTD)}`, value: `${qTD.toLocaleString()} bịch` }); }
                            if(qHuy > 0) items.push({ label: `Hư hỏng/Nhiễm ➔ Bãi Hủy`, value: `${qHuy.toLocaleString()} bịch` });
                            window.showReceipt("PHIẾU LỌC & XUẤT PHÔI", userName, items, "Kiểm tra kỹ tình trạng nhiễm mốc trước khi xuất.");
                        }
                    }, 300);
                } catch(error) {
                    Utils.toast("❌ Lỗi: " + error.message, "err");
                    document.getElementById('btn-save-xuat').disabled = false;
                }
            };
        }, 100);
    }
};

export const NuoiSoi = {
    render: (data, user) => {
        const c = document.getElementById('view-nuoisoi'); if(!c || c.classList.contains('hidden')) return;
        const role = (user.role || '').toLowerCase(); 
        const isManager = ['admin', 'giám đốc', 'quản lý', 'tổ trưởng'].some(r => role.includes(r));
        if(!isManager) { c.innerHTML = '<div class="p-10 text-center text-red-500 font-bold">Bạn không có quyền xem khu vực này.</div>'; return; }

        // PHÂN QUYỀN RIÊNG CHO GIÁM ĐỐC ĐỂ XEM BẢNG THỐNG KÊ
        const isDirector = ['giám đốc', 'giam doc', 'admin'].some(r => role.includes(r));
        window._tempIsDirector = isDirector;
        window._tempNuoiSoiRenderArgs = { data, user };
        window._tempHouses = (Array.isArray(data.houses) ? data.houses : []).sort((a,b)=>(a.name||'').localeCompare(b.name||''));
        window._tempHouseA = window._tempHouses.find(h => ['nhà a','kho a', 'kho phôi', 'kho tổng', 'nuôi sợi'].some(n => (h.name||'').toLowerCase().includes(n)));

        const racks = Array.isArray(data.nuoisoi_A) ? data.nuoisoi_A : [];
        const supplies = Array.isArray(data.supplies) ? data.supplies : [];
        window._tempNuoiSoiData = racks; 

        let statsCardHtml = '';
        if (isDirector) {
            const allStats = buildNuoiSoiStats(supplies, racks, window._tempHouseA?.id);
            const filteredStats = selectedStatsMonth === 'ALL'
                ? allStats
                : allStats.filter(m => m.monthKey === selectedStatsMonth);
            window._tempNuoiSoiStats = filteredStats;

            const monthOptions = `<option value="ALL" ${selectedStatsMonth === 'ALL' ? 'selected' : ''}>Tất cả tháng</option>` +
                allStats.map(m => `<option value="${m.monthKey}" ${selectedStatsMonth === m.monthKey ? 'selected' : ''}>${formatMonthLabel(m.monthKey)}</option>`).join('');

            const statsRowsHtml = filteredStats.length ? filteredStats.map(m => {
                const batchListHtml = m.batches.length
                    ? m.batches.map(b => {
                        const label = b.inocDate
                            ? `<span class="text-blue-700 font-bold">${escapeHTML(b.inocDate)}</span> <span class="text-slate-400">(${escapeHTML(b.code)})</span>`
                            : `<span class="text-slate-700 font-bold">${escapeHTML(b.code)}</span>`;
                        const qtyDisplay = b.importQty > 0
                            ? b.importQty.toLocaleString()
                            : `<span class="text-slate-400 font-normal">${b.totalOut.toLocaleString()} (lọc)</span>`;
                        const stockTag = b.onRackQty > 0
                            ? `<span class="text-blue-500 font-semibold">• tồn ${b.onRackQty.toLocaleString()}</span>`
                            : '';
                        const batchRateHtml = b.isEvaluated
                            ? `<div class="text-[9px] mt-0.5 flex flex-wrap gap-x-2">
                                <span class="text-green-600 font-bold">Đ: ${b.datPct}%</span>
                                ${b.td > 0 ? `<span class="text-orange-600 font-bold">TD: ${b.tdPct}%</span>` : ''}
                                <span class="text-red-500 font-bold">N: ${b.nhiemPct}%</span>
                                ${stockTag}
                               </div>`
                            : `<div class="text-[9px] text-slate-400 italic mt-0.5">Đang ủ ${stockTag}</div>`;

                        return `
                        <div class="py-1 border-b border-dashed border-slate-100 last:border-0">
                            <div class="flex justify-between gap-2">
                                <span>${label}</span>
                                <span class="font-black text-slate-700 whitespace-nowrap">${qtyDisplay}</span>
                            </div>
                            ${batchRateHtml}
                        </div>`;
                    }).join('')
                    : '<span class="text-slate-400 italic">--</span>';

                const tdSubHtml = m.td > 0
                    ? `<div class="text-[9px] text-orange-600 font-bold mt-0.5">TD: ${m.td.toLocaleString()} (TB ${m.tdPct}%)</div>`
                    : '';

                return `
                <tr class="border-b border-slate-100 hover:bg-blue-50/30 align-top">
                    <td class="p-2 font-black text-blue-800 whitespace-nowrap">
                        <div>${formatMonthLabel(m.monthKey)}</div>
                        <div class="text-[9px] font-bold text-slate-400 mt-0.5">TB ${m.evaluatedBatches}/${m.totalBatches} lô</div>
                    </td>
                    <td class="p-2 text-right font-black text-slate-800 whitespace-nowrap">${m.totalImport.toLocaleString()}</td>
                    <td class="p-2 min-w-[175px]">${batchListHtml}</td>
                    <td class="p-2 text-right whitespace-nowrap">
                        <div class="font-black text-green-700">${m.dat.toLocaleString()}</div>
                        <div class="text-[10px] font-bold text-green-600">(TB: ${m.datPct}%)</div>
                        ${tdSubHtml}
                    </td>
                    <td class="p-2 text-right whitespace-nowrap">
                        <div class="font-black text-red-600">${m.nhiem.toLocaleString()}</div>
                        <div class="text-[10px] font-bold text-red-500">(TB: ${m.nhiemPct}%)</div>
                    </td>
                </tr>`;
            }).join('') : `<tr><td colspan="5" class="p-4 text-center text-slate-400 italic">Chưa có dữ liệu nhập/xuất nuôi sợi</td></tr>`;

            statsCardHtml = `
            <div class="bg-white rounded-2xl border border-blue-200 shadow-sm overflow-hidden">
                <div class="bg-gradient-to-r from-blue-700 to-blue-600 px-3 py-2.5 flex flex-wrap justify-between items-center gap-2">
                    <button onclick="window.NuoiSoi_Action.toggleStats()" class="text-white font-black text-xs uppercase tracking-wide flex items-center gap-1.5">
                        <i class="fas fa-chart-bar"></i> THỐNG KÊ KHU NUÔI SỢI
                        <i class="fas fa-chevron-${isStatsCollapsed ? 'down' : 'up'} text-[10px] opacity-80"></i>
                    </button>
                    <div class="flex items-center gap-1.5">
                        <select onchange="window.NuoiSoi_Action.filterMonth(this.value)" class="text-[10px] font-bold bg-white text-blue-800 px-2 py-1 rounded-lg outline-none shadow-sm">
                            ${monthOptions}
                        </select>
                        <button onclick="window.NuoiSoi_Action.exportStatsCSV()" class="text-[10px] font-bold bg-green-500 active:bg-green-600 text-white px-2.5 py-1 rounded-lg shadow-sm flex items-center gap-1">
                            <i class="fas fa-file-excel"></i> Excel
                        </button>
                    </div>
                </div>
                ${isStatsCollapsed ? '' : `
                <div class="overflow-x-auto max-h-80 overflow-y-auto">
                    <table class="w-full text-left border-collapse text-[11px]">
                        <thead class="sticky top-0 bg-slate-100 text-slate-600 uppercase text-[10px] z-10 border-b border-slate-200">
                            <tr>
                                <th class="p-2 whitespace-nowrap">Tháng</th>
                                <th class="p-2 text-right whitespace-nowrap">Số lượng nhập</th>
                                <th class="p-2 whitespace-nowrap">Số lượng theo ngày cấy</th>
                                <th class="p-2 text-right whitespace-nowrap">Số lượng đạt (%)</th>
                                <th class="p-2 text-right whitespace-nowrap">Số lượng nhiễm (%)</th>
                            </tr>
                        </thead>
                        <tbody>${statsRowsHtml}</tbody>
                    </table>
                </div>
                <div class="px-3 py-1.5 bg-slate-50 border-t border-slate-100 text-[9px] text-slate-500 italic">
                    * Chỉ hiển thị với Giám đốc. Tỷ lệ tính riêng theo từng mã lô đã lọc (Đạt + TD + Nhiễm = 100%), rồi lấy trung bình cộng theo tháng.
                </div>
                `}
            </div>`;
        } else {
            window._tempNuoiSoiStats = [];
        }

        const getRack = (id) => racks.find(r => r.id === id) || { batches: {} };

        let grid = `<div class="grid grid-cols-[1fr_50px_1fr] gap-y-1.5 gap-x-2 bg-slate-50 p-2 rounded-xl border border-slate-200 relative overflow-hidden"><div class="bg-blue-100 text-blue-700 text-center text-[10px] font-bold py-2 rounded shadow-sm border border-blue-200" style="grid-column: 1; grid-row: 1;">Hệ quạt</div><div class="bg-blue-100 text-blue-700 text-center text-[10px] font-bold py-2 rounded shadow-sm border border-blue-200" style="grid-column: 3; grid-row: 1;">Hệ quạt</div><div class="flex items-center justify-center bg-stone-300 border-x-2 border-stone-400 shadow-inner relative" style="grid-column: 2; grid-row: 1 / span 27;"><div class="absolute inset-0 w-0.5 border-l-2 border-dashed border-white mx-auto opacity-70"></div><span class="rotate-90 text-stone-600 font-black tracking-widest text-[10px] whitespace-nowrap z-10 bg-stone-300 px-3 py-1 rounded-full border border-stone-400/50 shadow-sm">LỐI ĐI XE NỘI BỘ</span></div>`;

        const totalRows = 25;
        for(let i = totalRows; i >= 1; i--) {
            const bId = `B${i}`; const aId = `A${i}`; const bData = getRack(bId); const aData = getRack(aId); const currentRow = totalRows - i + 2; 
            
            const renderCell = (id, rack, col, row) => {
                let bMap = rack.batches || {};
                if(rack.batch && rack.qty) bMap[rack.batch] = (bMap[rack.batch]||0) + Number(rack.qty); 
                let totalQ = 0; let codes = [];
                Object.entries(bMap).forEach(([c, q]) => { if(q > 0) { totalQ += q; codes.push(c); } });
                
                const hasData = totalQ > 0;
                const isReady = totalQ >= 1000; 
                const displayCode = codes.length > 1 ? `${codes.length} Lô phôi` : (codes[0] || 'Trống');
                
                let cellClass = 'border-slate-200'; let badgeHtml = '<span class="text-[8px] text-slate-300">Trống</span>'; let qtyHtml = '<span class="text-slate-300">--</span>';

                if(hasData) {
                    if(isReady) {
                        cellClass = 'border-purple-500 shadow-md bg-purple-50';
                        badgeHtml = `<span class="text-[8px] bg-purple-200 text-purple-800 px-1 rounded font-bold truncate max-w-[65px]">${escapeHTML(displayCode)}</span>`;
                        qtyHtml = `<span class="text-purple-700 font-black">${totalQ.toLocaleString()}</span>`;
                    } else {
                        cellClass = 'border-blue-400 shadow-md bg-blue-50/30';
                        badgeHtml = `<span class="text-[8px] bg-green-100 text-green-700 px-1 rounded font-bold truncate max-w-[65px]">${escapeHTML(displayCode)}</span>`;
                        qtyHtml = `<span class="text-blue-600 font-black">${totalQ.toLocaleString()}</span>`;
                    }
                }
                const rackDataStr = encodeURIComponent(JSON.stringify({ batches: bMap, time: rack.time }));
                return `<div style="grid-column: ${col}; grid-row: ${row};" onclick="window.NuoiSoi_Action.edit('${id}', '${rackDataStr}', '${escapeHTML(user.name)}')" class="bg-white border ${cellClass} p-1.5 rounded cursor-pointer active:scale-95 transition flex flex-col justify-center min-h-[45px] hover:border-purple-400"><div class="flex justify-between items-center border-b border-slate-100 pb-0.5 mb-1"><span class="text-[10px] font-black text-slate-700">Giàn ${id}</span>${badgeHtml}</div><div class="text-[10px] text-slate-500 font-bold">SL: ${qtyHtml}</div></div>`;
            };
            grid += renderCell(bId, bData, 1, currentRow); grid += renderCell(aId, aData, 3, currentRow); 
        }
        grid += `<div class="bg-cyan-100 text-cyan-700 text-center text-[10px] font-bold py-2 rounded shadow-sm border border-cyan-200" style="grid-column: 1; grid-row: 27;">Hệ cooling</div><div class="bg-cyan-100 text-cyan-700 text-center text-[10px] font-bold py-2 rounded shadow-sm border border-cyan-200" style="grid-column: 3; grid-row: 27;">Hệ cooling</div></div>`;

        c.innerHTML = `
        <div class="space-y-4 pb-24 animate-fade-in">
            ${statsCardHtml}
            <div class="flex justify-between items-center bg-blue-50 p-4 rounded-2xl border border-blue-100 shadow-sm">
                <div>
                    <h2 class="font-black text-blue-800 text-lg uppercase">SƠ ĐỒ NHÀ NUÔI SỢI A</h2>
                    <p class="text-[10px] text-blue-500 font-bold">Dãy B (Trái) - Dãy A (Phải). Bấm để Thêm/Xuất Lô.</p>
                </div>
            </div>
            ${grid}
        </div>`;
    }
};
