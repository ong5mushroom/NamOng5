import { doc, db, ROOT_PATH, writeBatch } from '../config.js';
import { Utils } from '../utils.js';

let activeReportSubTab = 'house'; // 'house' | 'nuoisoi' | 'hr'
let selectedNuoiSoiMonth = 'ALL';
let selectedHouseFilter = 'ALL';
let selectedHouseSort = 'HOUSE'; // 'HOUSE' | 'YIELD_DESC'
let hideExcludedHouses = true;
let selectedHRMonth = '';

// Ngưỡng sinh học tối đa hợp lệ (2.000 g = 2 kg/bịch). Vượt mức này tự động đánh dấu lệch dữ liệu
const MAX_VALID_YIELD_GRAM = 2000;

const isDirectorUser = (user) => {
    const role = (user?.role || '').toLowerCase();
    return ['giám đốc', 'giam doc', 'admin'].some(r => role.includes(r));
};

const escapeHTML = (str) => {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>'"]/g, tag => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[tag] || tag));
};

const parseTimestamp = (val) => {
    if (!val) return null;
    if (typeof val === 'number') {
        if (!Number.isFinite(val) || val <= 0) return null;
        return val < 1e12 ? val * 1000 : val;
    }
    if (typeof val === 'object') {
        if (typeof val.toMillis === 'function') return val.toMillis();
        if (typeof val.seconds === 'number') return val.seconds * 1000;
    }
    if (typeof val === 'string') {
        const s = val.trim();
        const vn = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
        if (vn) {
            const year = vn[3].length === 2 ? 2000 + Number(vn[3]) : Number(vn[3]);
            return new Date(year, Number(vn[2]) - 1, Number(vn[1])).getTime();
        }
        const parsed = Date.parse(s);
        if (!Number.isNaN(parsed)) return parsed;
    }
    return null;
};

const getMonthKey = (ts) => {
    const d = new Date(parseTimestamp(ts) || Date.now());
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const toDateKey = (ts) => {
    const d = new Date(parseTimestamp(ts) || Date.now());
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const formatMonthLabel = (monthKey) => {
    if (!monthKey || !monthKey.includes('-')) return monthKey || '--';
    const [y, m] = monthKey.split('-');
    return `T${m}/${y}`;
};

const formatDateShort = (ts) => {
    const ms = parseTimestamp(ts);
    if (!ms) return '--';
    const d = new Date(ms);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(-2)}`;
};

const normalizeKey = (str) => String(str || '').toUpperCase().replace(/\s+/g, '').trim();

const normalizeSupplyType = (l) => {
    const raw = String(l?.type || '').toUpperCase().trim();
    if (['IMPORT', 'NHAP', 'IN'].includes(raw)) return 'IMPORT';
    if (['DESTROY', 'HUY', 'NHIEM', 'LOSS'].includes(raw) || String(l?.to || '').toUpperCase() === 'HUY') return 'DESTROY';
    if (['EXPORT', 'XUAT', 'OUT'].includes(raw)) return 'EXPORT';
    return raw;
};

const downloadCSV = (csvContent, fileName) => {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    Utils.toast("✅ Đã tải xuống file Excel (CSV)!");
};

const toCSV = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;

const getNurseryHouseIds = (houses) => {
    const ids = new Set(['KHO_TONG', 'KHO', 'NUOISOI', 'NUOI_SOI', 'NGUON', '']);
    const keywords = ['nhà a', 'nha a', 'kho a', 'kho phôi', 'kho phoi', 'kho tổng', 'kho tong', 'nuôi sợi', 'nuoi soi', 'nhà ươm', 'nha uom'];
    (Array.isArray(houses) ? houses : []).forEach(h => {
        const nameLower = (h.name || '').toLowerCase();
        if (keywords.some(kw => nameLower.includes(kw))) {
            ids.add(h.id);
            ids.add(normalizeKey(h.name));
        }
    });
    return ids;
};

// Tính sản lượng nấm thật của 1 phiếu nhập kho: CHỈ GỘP NHÓM 1 (Nấm tươi) + NHÓM 2 (Phụ phẩm)
const getHarvestYieldKg = (log, productGroupMap) => {
    if (!log) return 0;
    if (log.yieldKg !== undefined && log.yieldKg !== null && Number.isFinite(Number(log.yieldKg))) {
        return Math.max(0, Number(log.yieldKg));
    }
    if (log.details && typeof log.details === 'object' && Object.keys(log.details).length > 0) {
        let sum = 0;
        Object.entries(log.details).forEach(([code, qty]) => {
            const q = Number(qty) || 0;
            if (q <= 0) return;
            const cKey = normalizeKey(code);
            const grp = productGroupMap[cKey];
            if (grp !== undefined) {
                if (grp === '1' || grp === '2') sum += q;
            } else {
                // Mã cũ không còn trong danh mục products: loại trừ từ khóa sơ chế / vật tư
                const isNonYield = /(TUI|HOP|THUNG|TEM|NHAN|BICH|PHOI|SAY|KHO|TRA|SNACK|BOT|VATTU|KHAY|DAY|KEO|MANG|GHIM|BAOBI|CHAI|BOX|BAG|SOCHE)/i.test(cKey);
                if (!isNonYield) sum += q;
            }
        });
        return sum;
    }
    return Math.max(0, Number(log.total) || 0);
};

// ============================================================================
// 1. LOGIC THỐNG KÊ KHU NUÔI SỢI (QUÉT ĐỦ TOÀN BỘ LỊCH SỬ)
// ============================================================================
const getBaseBatchLabel = (l, fallbackMonthKey) => {
    if (l.sourceBatch && String(l.sourceBatch).trim()) return String(l.sourceBatch).toUpperCase().trim();
    const raw = String(l.code || '').toUpperCase().trim();
    if (!raw) return `KHÔNG MÃ (${formatMonthLabel(fallbackMonthKey)})`;
    const cleaned = raw.replace(/(?:TD|HUY|D)-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/, '').trim();
    return cleaned || raw;
};

const getLogQuality = (l, normalizedType) => {
    if (l.quality === 'DAT' || l.quality === 'TD' || l.quality === 'HUY') return l.quality;
    if (normalizedType === 'DESTROY' || String(l.to || '').toUpperCase() === 'HUY') return 'HUY';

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

const isNuoiSoiLog = (l, nurseryIds, growingHouseIds) => {
    if (!l || l.canceled === true || l.status === 'CANCELED' || l.status === 'DELETED') return false;
    const type = normalizeSupplyType(l);
    if (!['IMPORT', 'EXPORT', 'DESTROY'].includes(type)) return false;

    const codeUpper = String(l.code || '').toUpperCase().trim();
    const fromVal = l.from || '';
    const fromNorm = normalizeKey(fromVal);
    const hasNuoiSoiMeta = Boolean(l.rackId) || Boolean(l.sourceBatch);

    if (type === 'IMPORT') return true;

    if (type === 'EXPORT') {
        if (hasNuoiSoiMeta || !fromVal || nurseryIds.has(fromVal) || nurseryIds.has(fromNorm)) return true;
        if (/(?:TD|D)-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(codeUpper)) return true;
        return !growingHouseIds.has(fromVal);
    }

    if (type === 'DESTROY') {
        if (hasNuoiSoiMeta || !fromVal || nurseryIds.has(fromVal) || nurseryIds.has(fromNorm)) return true;
        if (/HUY-\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(codeUpper)) return true;
        return !growingHouseIds.has(fromVal);
    }

    return false;
};

const buildNuoiSoiStats = (supplies, racks, houses) => {
    const nurseryIds = getNurseryHouseIds(houses);
    const growingHouseIds = new Set(
        (Array.isArray(houses) ? houses : [])
            .filter(h => !nurseryIds.has(h.id) && !nurseryIds.has(normalizeKey(h.name)))
            .map(h => h.id)
    );

    const validLogs = (Array.isArray(supplies) ? supplies : []).filter(l => isNuoiSoiLog(l, nurseryIds, growingHouseIds));

    const rackStockByKey = {};
    (Array.isArray(racks) ? racks : []).forEach(r => {
        const bMap = { ...(r.batches || {}) };
        if (r.batch && r.qty) bMap[r.batch] = (bMap[r.batch] || 0) + Number(r.qty);
        Object.entries(bMap).forEach(([code, q]) => {
            const qty = Number(q) || 0;
            if (qty > 0) {
                const key = normalizeKey(code);
                rackStockByKey[key] = (rackStockByKey[key] || 0) + qty;
            }
        });
    });

    const batchMap = {};
    const ensureBatch = (rawLabel) => {
        const key = normalizeKey(rawLabel) || 'KHONGR0';
        if (!batchMap[key]) {
            batchMap[key] = {
                key, code: rawLabel, importQty: 0, inocDate: '',
                firstImportTime: null, firstAnyTime: null, dat: 0, td: 0, nhiem: 0
            };
        }
        return batchMap[key];
    };

    validLogs.forEach(l => {
        const qty = Number(l.qty) || 0;
        if (qty <= 0) return;
        const ts = parseTimestamp(l.time || l.date || l.createdAt) || Date.now();
        const mKey = getMonthKey(ts);
        const type = normalizeSupplyType(l);

        if (type === 'IMPORT') {
            const label = String(l.code || '').toUpperCase().trim() || `KHÔNG MÃ (${formatMonthLabel(mKey)})`;
            const b = ensureBatch(label);
            b.importQty += qty;
            if (b.firstImportTime === null || ts < b.firstImportTime) b.firstImportTime = ts;
            if (b.firstAnyTime === null || ts < b.firstAnyTime) b.firstAnyTime = ts;
            if (l.inocDate && !b.inocDate) b.inocDate = l.inocDate;
        } else {
            const label = getBaseBatchLabel(l, mKey);
            const b = ensureBatch(label);
            if (b.firstAnyTime === null || ts < b.firstAnyTime) b.firstAnyTime = ts;
            const quality = getLogQuality(l, type);
            if (quality === 'HUY') b.nhiem += qty;
            else if (quality === 'TD') b.td += qty;
            else b.dat += qty;
        }
    });

    const monthsMap = {};
    const ensureMonth = (mKey) => {
        if (!monthsMap[mKey]) {
            monthsMap[mKey] = {
                monthKey: mKey, totalImport: 0, batches: [],
                dat: 0, td: 0, nhiem: 0,
                sumDatPct: 0, sumTdPct: 0, sumNhiemPct: 0, evaluatedBatches: 0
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
        const mObj = ensureMonth(getMonthKey(refTime));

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
            ...b, totalOut, onRackQty, isEvaluated,
            datPct: isEvaluated ? datPctNum.toFixed(1) : null,
            tdPct: isEvaluated ? tdPctNum.toFixed(1) : null,
            nhiemPct: isEvaluated ? nhiemPctNum.toFixed(1) : null
        });
    });

    return Object.values(monthsMap)
        .map(m => {
            m.batches.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
            const k = m.evaluatedBatches;
            return {
                monthKey: m.monthKey,
                totalImport: m.totalImport,
                batches: m.batches,
                totalBatches: m.batches.length,
                evaluatedBatches: k,
                dat: m.dat, td: m.td, nhiem: m.nhiem,
                datPct: k > 0 ? (m.sumDatPct / k).toFixed(1) : '0.0',
                tdPct: k > 0 ? (m.sumTdPct / k).toFixed(1) : '0.0',
                nhiemPct: k > 0 ? (m.sumNhiemPct / k).toFixed(1) : '0.0'
            };
        })
        .sort((a, b) => b.monthKey.localeCompare(a.monthKey));
};

// ============================================================================
// 2. LOGIC BÁO CÁO NĂNG SUẤT — CHỈ TÍNH NHÓM 1 (NẤM TƯƠI) + NHÓM 2 (PHỤ PHẨM)
// ============================================================================
const matchHarvestToHouse = (log, house) => {
    const areaNorm = normalizeKey(log.area);
    const nameNorm = normalizeKey(house.name);
    const idNorm = normalizeKey(house.id);
    if (log.houseId && log.houseId === house.id) return true;
    if (!areaNorm) return false;
    return areaNorm === nameNorm || areaNorm === idNorm;
};

const matchSupplyToHouse = (log, house) => {
    if (normalizeSupplyType(log) !== 'EXPORT') return false;
    const toVal = log.to || '';
    if (!toVal || String(toVal).toUpperCase() === 'HUY') return false;
    return toVal === house.id || normalizeKey(toVal) === normalizeKey(house.name);
};

const buildHouseCyclesReport = (houses, supplies, harvestLogs, products) => {
    const productGroupMap = {};
    (Array.isArray(products) ? products : []).forEach(p => {
        if (p.code) productGroupMap[normalizeKey(p.code)] = String(p.group || '').trim();
    });

    const nurseryIds = getNurseryHouseIds(houses);
    const prodHouses = (Array.isArray(houses) ? houses : [])
        .filter(h => {
            const isNursery = nurseryIds.has(h.id) || nurseryIds.has(normalizeKey(h.name));
            if (!isNursery) return true;
            return harvestLogs.some(l => matchHarvestToHouse(l, h) && getHarvestYieldKg(l, productGroupMap) > 0);
        })
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi', { numeric: true }));

    const allCycles = [];

    prodHouses.forEach(h => {
        const exportsToHouse = (Array.isArray(supplies) ? supplies : [])
            .filter(s => matchSupplyToHouse(s, h) && Number(s.qty) > 0)
            .map(s => ({ ...s, _ts: parseTimestamp(s.time || s.date || s.createdAt) || 0 }))
            .filter(s => s._ts > 0)
            .sort((a, b) => a._ts - b._ts);

        const houseHarvests = (Array.isArray(harvestLogs) ? harvestLogs : [])
            .filter(l => matchHarvestToHouse(l, h))
            .map(l => ({
                ...l,
                _ts: parseTimestamp(l.time || l.date || l.createdAt) || 0,
                _yieldKg: getHarvestYieldKg(l, productGroupMap)
            }))
            .filter(l => l._ts > 0 && l._yieldKg > 0)
            .sort((a, b) => a._ts - b._ts);

        const cycles = [];

        if (exportsToHouse.length > 0) {
            let current = null;
            exportsToHouse.forEach(exp => {
                if (!current) {
                    current = {
                        startTs: exp._ts,
                        lastExportTs: exp._ts,
                        spawnQty: Number(exp.qty) || 0,
                        exportLogs: [exp],
                        harvests: []
                    };
                } else {
                    const gapDays = (exp._ts - current.lastExportTs) / 86400000;
                    const hadHarvestInBetween = houseHarvests.some(hv => hv._ts > current.startTs && hv._ts < exp._ts);
                    if (gapDays > 45 || (hadHarvestInBetween && gapDays > 25)) {
                        cycles.push(current);
                        current = {
                            startTs: exp._ts,
                            lastExportTs: exp._ts,
                            spawnQty: Number(exp.qty) || 0,
                            exportLogs: [exp],
                            harvests: []
                        };
                    } else {
                        current.lastExportTs = exp._ts;
                        current.spawnQty += Number(exp.qty) || 0;
                        current.exportLogs.push(exp);
                    }
                }
            });
            if (current) cycles.push(current);
        }

        const earlyHarvests = [];
        houseHarvests.forEach(hv => {
            if (cycles.length === 0 || hv._ts < cycles[0].startTs - 7 * 86400000) {
                earlyHarvests.push(hv);
            } else {
                let targetIdx = 0;
                for (let i = 0; i < cycles.length; i++) {
                    if (cycles[i].startTs <= hv._ts + 3 * 86400000) targetIdx = i;
                    else break;
                }
                cycles[targetIdx].harvests.push(hv);
            }
        });

        const earlyCycles = [];
        if (earlyHarvests.length > 0) {
            let curEarly = null;
            earlyHarvests.forEach(hv => {
                if (!curEarly) {
                    curEarly = {
                        startTs: hv._ts,
                        lastExportTs: hv._ts,
                        spawnQty: 0,
                        exportLogs: [],
                        harvests: [hv]
                    };
                } else {
                    const lastHvTs = curEarly.harvests[curEarly.harvests.length - 1]._ts;
                    if ((hv._ts - lastHvTs) / 86400000 > 40) {
                        earlyCycles.push(curEarly);
                        curEarly = {
                            startTs: hv._ts,
                            lastExportTs: hv._ts,
                            spawnQty: 0,
                            exportLogs: [],
                            harvests: [hv]
                        };
                    } else {
                        curEarly.harvests.push(hv);
                    }
                }
            });
            if (curEarly) earlyCycles.push(curEarly);
        }

        const combined = [...earlyCycles, ...cycles];
        const houseBatchQty = Number(h.batchQty) || 0;

        if (combined.length === 0 && houseBatchQty > 0) {
            combined.push({
                startTs: Date.now(),
                lastExportTs: Date.now(),
                spawnQty: houseBatchQty,
                exportLogs: [],
                harvests: []
            });
        }

        if (combined.length > 0 && houseBatchQty > 0) {
            const lastC = combined[combined.length - 1];
            if (lastC.spawnQty <= 0 || (combined.length === 1 && houseBatchQty > lastC.spawnQty) || (lastC.spawnQty < 20 && houseBatchQty >= 50)) {
                lastC.spawnQty = houseBatchQty;
                lastC.usedBatchQtyFallback = true;
            }
        }

        const cycleNotesMap = (h.cycleNotes && typeof h.cycleNotes === 'object') ? h.cycleNotes : {};
        const cycleMetaMap = (h.cycleMeta && typeof h.cycleMeta === 'object') ? h.cycleMeta : {};

        combined.forEach((cy, idx) => {
            const cycleNo = idx + 1;
            const cycleKey = `${h.id}__v${cycleNo}`;
            const meta = cycleMetaMap[cycleKey] || {};
            const isLatest = idx === combined.length - 1;

            const autoSpawnQty = cy.spawnQty;
            const manualSpawnQty = Number(meta.manualSpawnQty) > 0 ? Number(meta.manualSpawnQty) : 0;
            const spawnQty = manualSpawnQty > 0 ? manualSpawnQty : autoSpawnQty;
            const excluded = Boolean(meta.excluded || h.excludeFromYield);

            const totalKg = cy.harvests.reduce((s, l) => s + l._yieldKg, 0);
            const firstHvTs = cy.harvests.length ? cy.harvests[0]._ts : null;
            const lastHvTs = cy.harvests.length ? cy.harvests[cy.harvests.length - 1]._ts : null;

            const yieldKgPerBag = (spawnQty > 0 && totalKg > 0) ? (totalKg / spawnQty) : 0;
            const yieldGramPerBag = yieldKgPerBag * 1000;
            const isAnomaly = !excluded && yieldGramPerBag > MAX_VALID_YIELD_GRAM;

            const note = cycleNotesMap[cycleKey] || (isLatest ? (h.directorNote || '') : '');

            const topHarvestLogs = cy.harvests
                .slice()
                .sort((a, b) => b._yieldKg - a._yieldKg)
                .slice(0, 5)
                .map(x => ({ time: x._ts, total: x._yieldKg, user: x.user || '' }));

            const exportSummary = cy.exportLogs.slice(0, 6).map(x => ({
                time: x._ts, qty: Number(x.qty) || 0, code: x.code || ''
            }));

            allCycles.push({
                cycleKey,
                houseId: h.id,
                houseName: h.name || h.id,
                cycleNo,
                totalCyclesInHouse: combined.length,
                startTs: cy.startTs,
                firstHvTs,
                lastHvTs,
                spawnQty,
                autoSpawnQty,
                manualSpawnQty,
                usedBatchQtyFallback: Boolean(cy.usedBatchQtyFallback),
                totalKg,
                harvestCount: cy.harvests.length,
                yieldKgPerBag,
                yieldGramPerBag,
                isAnomaly,
                excluded,
                note,
                topHarvestLogs,
                exportSummary
            });
        });
    });

    const validYieldRows = allCycles.filter(r => !r.excluded && !r.isAnomaly && r.spawnQty > 0 && r.totalKg > 0);
    const anomalyCount = allCycles.filter(r => r.isAnomaly).length;
    const excludedCount = allCycles.filter(r => r.excluded).length;

    let maxYieldGram = 0;
    let bestRow = null;
    validYieldRows.forEach(r => {
        if (r.yieldGramPerBag > maxYieldGram) {
            maxYieldGram = r.yieldGramPerBag;
            bestRow = r;
        }
    });

    const sumValidKg = validYieldRows.reduce((s, r) => s + r.totalKg, 0);
    const sumValidBags = validYieldRows.reduce((s, r) => s + r.spawnQty, 0);
    const weightedAvgGram = sumValidBags > 0 ? (sumValidKg / sumValidBags) * 1000 : 0;

    const simpleAvgGram = validYieldRows.length > 0
        ? validYieldRows.reduce((s, r) => s + r.yieldGramPerBag, 0) / validYieldRows.length
        : 0;

    const rows = allCycles.map(r => {
        let vsBestPct = null;
        let diffGram = null;
        let isBest = false;

        if (!r.excluded && !r.isAnomaly && maxYieldGram > 0 && r.yieldGramPerBag > 0) {
            vsBestPct = (r.yieldGramPerBag / maxYieldGram) * 100;
            diffGram = r.yieldGramPerBag - maxYieldGram;
            isBest = Math.abs(r.yieldGramPerBag - maxYieldGram) < 0.05;
        }
        return { ...r, vsBestPct, diffGram, isBest };
    });

    return {
        prodHouses,
        rows,
        maxYieldGram,
        bestRow,
        weightedAvgGram,
        simpleAvgGram,
        validCount: validYieldRows.length,
        anomalyCount,
        excludedCount
    };
};

// ============================================================================
// 3. LOGIC THỐNG KÊ CHẤM CÔNG & NHẬN VIỆC CỦA NHÂN VIÊN THEO THÁNG
// ============================================================================
const getWorkingDaysInMonth = (monthKey) => {
    const [yStr, mStr] = monthKey.split('-');
    const year = Number(yStr);
    const month = Number(mStr);
    const now = new Date();
    const curY = now.getFullYear();
    const curM = now.getMonth() + 1;

    if (year > curY || (year === curY && month > curM)) return 0;
    const lastDay = (year === curY && month === curM)
        ? now.getDate()
        : new Date(year, month, 0).getDate();

    let workDays = 0;
    for (let d = 1; d <= lastDay; d++) {
        if (new Date(year, month - 1, d).getDay() !== 0) workDays++;
    }
    return workDays;
};

const buildHRMonthlyStats = (employees, tasks, monthKey) => {
    const workDays = getWorkingDaysInMonth(monthKey);
    const monthTasks = (Array.isArray(tasks) ? tasks : []).filter(t => getMonthKey(t.time) === monthKey);

    const rows = (Array.isArray(employees) ? employees : [])
        .slice()
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'))
        .map(emp => {
            const empId = emp._id || emp.id;
            const empName = (emp.name || '').trim();
            const empNameNorm = normalizeKey(empName);

            const checkinDates = new Set();
            const lateDates = new Set();
            const acceptedTaskDates = new Set();
            const unacceptedTaskDates = new Set();

            let approvedLeaveDays = 0;
            let unexcusedSystemLogs = 0;
            let totalTasks = 0;
            let doneTasks = 0;
            let pendingTasks = 0;
            let incompleteTasks = 0;
            let failedTasks = 0;

            monthTasks.forEach(t => {
                const matchById = t.to === empId;
                const matchByName = normalizeKey(t.by) === empNameNorm;
                const dKey = toDateKey(t.time);
                const titleLower = String(t.title || '').toLowerCase();

                if (t.type === 'CHECKIN' && (matchById || matchByName)) {
                    checkinDates.add(dKey);
                    if (titleLower.includes('trễ')) lateDates.add(dKey);
                } else if (t.type === 'LEAVE' && (matchByName || matchById)) {
                    const matchDays = String(t.title || '').match(/Nghỉ\s+(\d+(?:\.\d+)?)\s*ngày/i);
                    const leaveQty = matchDays ? Number(matchDays[1]) : 1;
                    if (t.status === 'DONE') approvedLeaveDays += leaveQty;
                } else if ((!t.type || t.type === 'TASK') && matchById) {
                    if (titleLower.includes('nghỉ không phép')) {
                        unexcusedSystemLogs += 1;
                    } else {
                        totalTasks += 1;
                        if (t.status === 'PENDING') {
                            pendingTasks += 1;
                            unacceptedTaskDates.add(dKey);
                        } else if (t.status === 'DOING') {
                            acceptedTaskDates.add(dKey);
                        } else if (t.status === 'DONE') {
                            acceptedTaskDates.add(dKey);
                            if (t.result === 'FAILED') failedTasks += 1;
                            else if (t.result === 'INCOMPLETE') incompleteTasks += 1;
                            else doneTasks += 1;
                        }
                    }
                }
            });

            const workedDays = checkinDates.size;
            const lateDays = lateDates.size;
            const onTimeDays = Math.max(0, workedDays - lateDays);
            const noCheckinDays = Math.max(0, workDays - workedDays - Math.round(approvedLeaveDays));

            let daysNotAcceptTask = 0;
            unacceptedTaskDates.forEach(d => {
                if (!acceptedTaskDates.has(d)) daysNotAcceptTask++;
            });

            const completionRate = totalTasks > 0 ? ((doneTasks / totalTasks) * 100).toFixed(0) : '--';

            return {
                id: empId, name: empName, role: emp.role || 'nhân viên', score: Math.round(emp.score || 0),
                workedDays, onTimeDays, lateDays, approvedLeaveDays, noCheckinDays, unexcusedSystemLogs,
                totalTasks, doneTasks, pendingTasks, incompleteTasks, failedTasks, daysNotAcceptTask, completionRate
            };
        });

    return { workDays, rows };
};

// ============================================================================
// ACTIONS (CHỈ GIÁM ĐỐC ĐƯỢC GỌI)
// ============================================================================
window.Report_Action = {
    switchTab: (tab) => {
        if (!window._tempReportIsDirector) return;
        activeReportSubTab = tab;
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    setNuoiSoiMonth: (val) => {
        if (!window._tempReportIsDirector) return;
        selectedNuoiSoiMonth = val || 'ALL';
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    setHouseFilter: (val) => {
        if (!window._tempReportIsDirector) return;
        selectedHouseFilter = val || 'ALL';
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    setHouseSort: (val) => {
        if (!window._tempReportIsDirector) return;
        selectedHouseSort = val || 'HOUSE';
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    toggleHideExcluded: () => {
        if (!window._tempReportIsDirector) return;
        hideExcludedHouses = !hideExcludedHouses;
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    setHRMonth: (val) => {
        if (!window._tempReportIsDirector) return;
        selectedHRMonth = val;
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    editCycleNote: (cycleKeyEnc) => {
        if (!window._tempReportIsDirector) return Utils.toast("Chỉ Giám đốc mới có quyền chỉnh sửa!", "err");
        const cycleKey = decodeURIComponent(cycleKeyEnc);
        const row = (window._tempReportAllHouseRows || []).find(r => r.cycleKey === cycleKey);
        if (!row) return;

        const expHtml = row.exportSummary.length
            ? row.exportSummary.map(e => `<div class="flex justify-between"><span>${formatDateShort(e.time)} ${e.code ? `(${escapeHTML(e.code)})` : ''}</span><b>${e.qty.toLocaleString()} bịch</b></div>`).join('')
            : '<div class="italic text-slate-400">Không có log xuất phôi trong supplies</div>';

        const hvHtml = row.topHarvestLogs.length
            ? row.topHarvestLogs.map(h => `<div class="flex justify-between"><span>${formatDateShort(h.time)} ${h.user ? `(${escapeHTML(h.user)})` : ''}</span><b class="${h.total >= 300 ? 'text-red-600' : 'text-green-700'}">${h.total.toFixed(1)} kg</b></div>`).join('')
            : '<div class="italic text-slate-400">Chưa có phiếu thu nấm (N1+N2)</div>';

        Utils.modal(`CHI TIẾT & ĐIỀU CHỈNH - ${escapeHTML(row.houseName)} (VỤ ${row.cycleNo})`, `
            <div class="space-y-3 text-left max-h-[70vh] overflow-y-auto pr-1">
                ${row.isAnomaly ? `<div class="bg-red-50 border border-red-200 rounded-xl p-2.5 text-[11px] text-red-700 font-bold">⚠️ Vụ này đang tính ra ${Math.round(row.yieldGramPerBag).toLocaleString()} g/bịch (vượt ngưỡng ${MAX_VALID_YIELD_GRAM}g/bịch) nên đã tự động loại khỏi mốc Cao nhất & TB. Kiểm tra số phôi hoặc phiếu thu hoạch bên dưới để điều chỉnh.</div>` : ''}

                <div class="bg-slate-50 p-2.5 rounded-xl border border-slate-200 text-[11px] space-y-1">
                    <div class="flex justify-between"><span class="text-slate-500">SL phôi hệ thống đếm:</span><b>${row.autoSpawnQty.toLocaleString()} bịch</b></div>
                    <div class="flex justify-between"><span class="text-slate-500">Tổng nấm N1+N2 (${row.harvestCount} phiếu):</span><b class="text-green-700">${row.totalKg.toFixed(1)} kg</b></div>
                    <div class="flex justify-between"><span class="text-slate-500">Năng suất đang hiển thị:</span><b class="text-blue-700">${row.yieldGramPerBag > 0 ? Math.round(row.yieldGramPerBag).toLocaleString() + ' g/bịch' : '--'}</b></div>
                </div>

                <div class="grid grid-cols-2 gap-2 text-[10px]">
                    <div class="bg-white p-2 rounded-xl border border-slate-200">
                        <div class="font-black text-slate-500 uppercase mb-1">Log xuất phôi vào nhà</div>
                        <div class="space-y-0.5">${expHtml}</div>
                    </div>
                    <div class="bg-white p-2 rounded-xl border border-slate-200">
                        <div class="font-black text-slate-500 uppercase mb-1">Phiếu thu lớn nhất (N1+N2)</div>
                        <div class="space-y-0.5">${hvHtml}</div>
                    </div>
                </div>

                <div class="border-t border-dashed border-slate-200 pt-2">
                    <label class="block text-[10px] font-bold text-blue-700 uppercase mb-1">Điều chỉnh SL phôi chuẩn của vụ (để trống = dùng tự động):</label>
                    <input type="number" id="gd-manual-spawn" value="${row.manualSpawnQty > 0 ? row.manualSpawnQty : ''}" placeholder="VD: 1500 (nếu log cũ bị thiếu)" class="w-full p-2 border border-slate-300 rounded-xl text-xs font-bold outline-none focus:border-blue-500">
                </div>

                <label class="flex items-center gap-2 bg-orange-50 border border-orange-200 p-2.5 rounded-xl cursor-pointer">
                    <input type="checkbox" id="gd-exclude-cycle" ${row.excluded ? 'checked' : ''} class="w-4 h-4">
                    <span class="text-[11px] font-bold text-orange-800">Loại trừ vụ này khỏi thống kê (vụ test / điểm xuất bán phôi)</span>
                </label>

                <div>
                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Ghi chú theo dõi của Giám đốc:</label>
                    <textarea id="gd-cycle-note" rows="3" class="w-full p-2.5 border border-slate-300 rounded-xl text-xs outline-none focus:border-blue-500" placeholder="Nhập nhận xét mùa vụ, chất lượng phôi, lưu ý...">${escapeHTML(row.note)}</textarea>
                </div>

                <button id="btn-save-cycle-note" class="w-full py-2.5 bg-blue-600 active:bg-blue-700 text-white font-bold rounded-xl text-xs shadow-md">LƯU ĐIỀU CHỈNH & GHI CHÚ</button>
            </div>
        `, []);

        setTimeout(() => {
            const btn = document.getElementById('btn-save-cycle-note');
            if (btn) btn.onclick = async () => {
                try {
                    btn.disabled = true;
                    const noteVal = document.getElementById('gd-cycle-note').value.trim();
                    const manualSpawn = Number(document.getElementById('gd-manual-spawn').value) || 0;
                    const isExcluded = Boolean(document.getElementById('gd-exclude-cycle').checked);

                    const houseDoc = (window._tempReportArgs?.data?.houses || []).find(h => h.id === row.houseId) || {};
                    const nextCycleNotes = { ...(houseDoc.cycleNotes || {}), [cycleKey]: noteVal };
                    const nextCycleMeta = {
                        ...(houseDoc.cycleMeta || {}),
                        [cycleKey]: {
                            manualSpawnQty: manualSpawn > 0 ? manualSpawn : 0,
                            excluded: isExcluded
                        }
                    };

                    const batchDb = writeBatch(db);
                    batchDb.set(doc(db, `${ROOT_PATH}/houses`, row.houseId), {
                        cycleNotes: nextCycleNotes,
                        cycleMeta: nextCycleMeta
                    }, { merge: true });
                    await batchDb.commit();
                    Utils.modal(null);
                    Utils.toast("✅ Đã lưu điều chỉnh vụ!");
                } catch (err) {
                    Utils.toast("❌ Lỗi lưu dữ liệu: " + err.message, "err");
                    btn.disabled = false;
                }
            };
        }, 100);
    },
    exportNuoiSoiCSV: () => {
        if (!window._tempReportIsDirector) return;
        const rows = window._tempReportNuoiSoi || [];
        if (!rows.length) return Utils.toast("Chưa có dữ liệu nuôi sợi!", "err");
        let csv = '\uFEFF"Tháng","Số lượng nhập","Số lô đã lọc / Tổng lô","Chi tiết theo mã lô","Tổng đạt","TB Đạt (%)","Tổng tận dụng","TB TD (%)","Tổng nhiễm","TB Nhiễm (%)"\n';
        rows.forEach(m => {
            const batchStr = m.batches.map(b => {
                const name = b.inocDate ? `${b.inocDate} (${b.code})` : b.code;
                const qtyText = b.importQty > 0 ? b.importQty : `${b.totalOut} lọc`;
                const rateText = b.isEvaluated ? `Đạt ${b.datPct}% / Nhiễm ${b.nhiemPct}%${b.td > 0 ? ` / TD ${b.tdPct}%` : ''}` : 'Đang ủ';
                return `${name}: ${qtyText} [${rateText}]`;
            }).join(' | ');
            csv += [toCSV(formatMonthLabel(m.monthKey)), toCSV(m.totalImport), toCSV(`${m.evaluatedBatches}/${m.totalBatches}`), toCSV(batchStr), toCSV(m.dat), toCSV(`${m.datPct}%`), toCSV(m.td), toCSV(`${m.tdPct}%`), toCSV(m.nhiem), toCSV(`${m.nhiemPct}%`)].join(',') + '\n';
        });
        const now = new Date();
        downloadCSV(csv, `BaoCao_NuoiSoi_${now.getDate()}_${now.getMonth() + 1}_${now.getFullYear()}.csv`);
    },
    exportHouseCSV: () => {
        if (!window._tempReportIsDirector) return;
        const rows = window._tempReportHouseRows || [];
        if (!rows.length) return Utils.toast("Chưa có dữ liệu năng suất!", "err");
        let csv = '\uFEFF"Nhà","Vụ","Thời Gian","Số Lượng Phôi (bịch)","Số Lượng Nấm N1+N2 (kg)","Năng Suất (g/bịch)","So Sánh Nhà Cao Nhất (%)","Chênh Lệch (g/bịch)","Trạng Thái","Ghi Chú"\n';
        rows.forEach(r => {
            const timeLabel = r.firstHvTs
                ? `${formatDateShort(r.firstHvTs)} - ${formatDateShort(r.lastHvTs)}`
                : `Lên phôi ${formatDateShort(r.startTs)}`;
            const statusStr = r.excluded ? 'Loại trừ' : (r.isAnomaly ? 'Lệch dữ liệu' : 'Hợp lệ');
            csv += [
                toCSV(r.houseName),
                toCSV(`Vụ ${r.cycleNo}`),
                toCSV(timeLabel),
                toCSV(r.spawnQty),
                toCSV(r.totalKg.toFixed(1)),
                toCSV(r.yieldGramPerBag > 0 ? Math.round(r.yieldGramPerBag) : 0),
                toCSV(r.vsBestPct !== null ? `${r.vsBestPct.toFixed(1)}%` : '--'),
                toCSV(r.diffGram !== null ? Math.round(r.diffGram) : '--'),
                toCSV(statusStr),
                toCSV(r.note || '')
            ].join(',') + '\n';
        });
        const now = new Date();
        downloadCSV(csv, `BaoCao_NangSuat_CacVu_${now.getDate()}_${now.getMonth() + 1}_${now.getFullYear()}.csv`);
    },
    exportHRCSV: () => {
        if (!window._tempReportIsDirector) return;
        const hr = window._tempReportHR;
        if (!hr || !hr.rows.length) return Utils.toast("Chưa có dữ liệu nhân sự!", "err");
        let csv = '\uFEFF"Tháng","Nhân Viên","Chức Vụ","Ngày Công Chuẩn","Số Ngày Đi Làm","Đúng Giờ","Đi Trễ","Nghỉ Có Phép","Số Ngày Không Chấm Công","Số Việc Giao","Hoàn Thành","Chưa Nhận Việc","Ngày Bỏ Nhận Việc","Chưa Xong / Bỏ Việc","Tỷ Lệ HT (%)","Điểm Thi Đua"\n';
        hr.rows.forEach(r => {
            csv += [
                toCSV(formatMonthLabel(selectedHRMonth)), toCSV(r.name), toCSV(r.role),
                toCSV(hr.workDays), toCSV(r.workedDays), toCSV(r.onTimeDays), toCSV(r.lateDays),
                toCSV(r.approvedLeaveDays), toCSV(r.noCheckinDays), toCSV(r.totalTasks),
                toCSV(r.doneTasks), toCSV(r.pendingTasks), toCSV(r.daysNotAcceptTask),
                toCSV(r.incompleteTasks + r.failedTasks), toCSV(r.completionRate), toCSV(r.score)
            ].join(',') + '\n';
        });
        downloadCSV(csv, `BaoCao_ChamCong_NhanSu_${selectedHRMonth}.csv`);
    }
};

// ============================================================================
// RENDER CHÍNH CỦA THẺ BÁO CÁO (CHỈ GIÁM ĐỐC)
// ============================================================================
export const Report = {
    render: (data, user) => {
        const c = document.getElementById('view-report');
        if (!c || c.classList.contains('hidden')) return;

        const isDirector = isDirectorUser(user);
        window._tempReportIsDirector = isDirector;

        if (!isDirector) {
            window._tempReportNuoiSoi = [];
            window._tempReportHouseRows = [];
            window._tempReportAllHouseRows = [];
            window._tempReportHR = null;
            c.innerHTML = '<div class="p-10 text-center text-red-500 font-bold text-sm">🔒 Khu vực báo cáo tổng hợp chỉ dành riêng cho Giám đốc.</div>';
            return;
        }

        window._tempReportArgs = { data, user };

        const houses = Array.isArray(data.houses) ? data.houses : [];
        const supplies = Array.isArray(data.supplies) ? data.supplies : [];
        const racks = Array.isArray(data.nuoisoi_A) ? data.nuoisoi_A : [];
        const harvestLogs = Array.isArray(data.harvest_logs) ? data.harvest_logs : [];
        const products = Array.isArray(data.products) ? data.products : [];
        const employees = Array.isArray(data.employees) ? data.employees : [];
        const tasks = Array.isArray(data.tasks) ? data.tasks : [];

        const currentMonthKey = getMonthKey(Date.now());
        if (!selectedHRMonth) selectedHRMonth = currentMonthKey;

        const hrMonthsSet = new Set([currentMonthKey]);
        tasks.forEach(t => { if (t.time) hrMonthsSet.add(getMonthKey(t.time)); });
        const hrMonths = Array.from(hrMonthsSet).sort((a, b) => b.localeCompare(a));

        // 1. Tính dữ liệu Năng suất (Nhóm 1 Nấm tươi + Nhóm 2 Phụ phẩm)
        const houseReport = buildHouseCyclesReport(houses, supplies, harvestLogs, products);
        window._tempReportAllHouseRows = houseReport.rows;

        let displayHouseRows = selectedHouseFilter === 'ALL'
            ? houseReport.rows.slice()
            : houseReport.rows.filter(r => r.houseId === selectedHouseFilter);

        if (hideExcludedHouses) {
            displayHouseRows = displayHouseRows.filter(r => !r.excluded);
        }

        if (selectedHouseSort === 'YIELD_DESC') {
            displayHouseRows.sort((a, b) => {
                const aScore = (a.excluded || a.isAnomaly) ? -1 : a.yieldGramPerBag;
                const bScore = (b.excluded || b.isAnomaly) ? -1 : b.yieldGramPerBag;
                return bScore - aScore;
            });
        }
        window._tempReportHouseRows = displayHouseRows;

        // 2. Tính dữ liệu Nuôi sợi
        const allNuoiSoiStats = buildNuoiSoiStats(supplies, racks, houses);
        const filteredNuoiSoi = selectedNuoiSoiMonth === 'ALL'
            ? allNuoiSoiStats
            : allNuoiSoiStats.filter(m => m.monthKey === selectedNuoiSoiMonth);
        window._tempReportNuoiSoi = filteredNuoiSoi;

        // 3. Tính dữ liệu Chấm công & Nhân sự
        const hrStats = buildHRMonthlyStats(employees, tasks, selectedHRMonth);
        window._tempReportHR = hrStats;

        const tabBtnClass = (key) => activeReportSubTab === key
            ? 'flex-1 py-2 text-[11px] font-black bg-indigo-600 text-white rounded-xl shadow-sm transition'
            : 'flex-1 py-2 text-[11px] font-bold text-slate-500 hover:text-indigo-600 rounded-xl transition';

        let bodyHtml = '';

        // ==================== SUB-TAB 1: BẢNG NĂNG SUẤT ĐƠN GIẢN (ĐẦY ĐỦ CÁC VỤ) ====================
        if (activeReportSubTab === 'house') {
            const houseFilterOptions = `<option value="ALL" ${selectedHouseFilter === 'ALL' ? 'selected' : ''}>Tất cả nhà (${houseReport.rows.length} vụ)</option>` +
                houseReport.prodHouses.map(h => `<option value="${h.id}" ${selectedHouseFilter === h.id ? 'selected' : ''}>${escapeHTML(h.name)}</option>`).join('');

            const summaryBanner = `
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div class="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex justify-between items-center text-[11px]">
                    <div>
                        <div class="text-[9px] font-bold text-amber-600 uppercase">🏆 Nhà cao nhất (hợp lệ)</div>
                        <div class="font-black text-amber-900">${houseReport.bestRow ? `${escapeHTML(houseReport.bestRow.houseName)} - Vụ ${houseReport.bestRow.cycleNo}` : '--'}</div>
                    </div>
                    <div class="text-right">
                        <div class="text-sm font-black text-amber-700">${houseReport.maxYieldGram > 0 ? Math.round(houseReport.maxYieldGram) + ' g/bịch' : '--'}</div>
                        <div class="text-[9px] text-amber-600">${houseReport.maxYieldGram > 0 ? (houseReport.maxYieldGram / 1000).toFixed(2) + ' kg/bịch' : ''}</div>
                    </div>
                </div>
                <div class="bg-blue-50 border border-blue-200 rounded-xl px-3 py-2 flex justify-between items-center text-[11px]">
                    <div>
                        <div class="text-[9px] font-bold text-blue-600 uppercase">📊 Năng suất TB toàn trại</div>
                        <div class="text-[10px] text-blue-800">Trên <b>${houseReport.validCount}</b> vụ hợp lệ${houseReport.anomalyCount > 0 ? ` • <span class="text-red-600 font-bold">loại ${houseReport.anomalyCount} vụ lệch</span>` : ''}</div>
                    </div>
                    <div class="text-right">
                        <div class="text-sm font-black text-blue-700">${houseReport.weightedAvgGram > 0 ? Math.round(houseReport.weightedAvgGram) + ' g/bịch' : '--'}</div>
                        <div class="text-[9px] text-blue-500">${houseReport.simpleAvgGram > 0 ? `TB cộng: ${Math.round(houseReport.simpleAvgGram)}g` : ''}</div>
                    </div>
                </div>
            </div>`;

            const tableRowsHtml = displayHouseRows.length ? displayHouseRows.map(r => {
                const cycleKeyEnc = encodeURIComponent(r.cycleKey);
                const timeSub = r.firstHvTs
                    ? `${formatDateShort(r.firstHvTs)}–${formatDateShort(r.lastHvTs)}`
                    : `Phôi ${formatDateShort(r.startTs)}`;

                let yieldHtml = '<span class="text-slate-300">--</span>';
                let compareHtml = '<span class="text-slate-300">--</span>';

                if (r.excluded) {
                    yieldHtml = `<div class="text-[10px] font-bold text-slate-400">Đã loại</div>`;
                    compareHtml = `<span class="text-[9px] text-slate-400 italic">Không tính</span>`;
                } else if (r.isAnomaly) {
                    yieldHtml = `<button onclick="window.Report_Action.editCycleNote('${cycleKeyEnc}')" class="text-right">
                        <div class="text-[10px] font-black text-red-600 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded">⚠️ Lệch dữ liệu</div>
                        <div class="text-[9px] text-slate-400 mt-0.5">${Math.round(r.yieldGramPerBag).toLocaleString()}g</div>
                    </button>`;
                    compareHtml = `<button onclick="window.Report_Action.editCycleNote('${cycleKeyEnc}')" class="text-[9px] text-blue-600 underline font-bold">Kiểm tra</button>`;
                } else if (r.yieldGramPerBag > 0) {
                    yieldHtml = `<div class="font-black text-blue-700">${Math.round(r.yieldGramPerBag)}g</div><div class="text-[9px] text-slate-400">${r.yieldKgPerBag.toFixed(2)}kg</div>`;
                    if (r.isBest) {
                        compareHtml = `<div class="font-black text-amber-600">🏆 100%</div><div class="text-[9px] font-bold text-amber-500">Cao nhất</div>`;
                    } else if (r.vsBestPct !== null) {
                        const colorCls = r.vsBestPct >= 85 ? 'text-green-600' : (r.vsBestPct >= 65 ? 'text-blue-600' : 'text-red-500');
                        compareHtml = `<div class="font-black ${colorCls}">${r.vsBestPct.toFixed(1)}%</div><div class="text-[9px] text-slate-400">${Math.round(r.diffGram)}g</div>`;
                    }
                }

                const rowBg = r.excluded ? 'bg-slate-50/70 opacity-60' : (r.isAnomaly ? 'bg-red-50/30' : (r.isBest ? 'bg-amber-50/40' : 'hover:bg-slate-50'));

                return `
                <tr class="border-b border-slate-100 ${rowBg} align-top">
                    <td class="p-2">
                        <div class="flex items-center gap-1">
                            <span class="font-black text-slate-800">${escapeHTML(r.houseName)}</span>
                            <span class="text-[9px] bg-indigo-50 text-indigo-700 font-bold px-1.5 py-0.5 rounded">Vụ ${r.cycleNo}</span>
                            ${r.manualSpawnQty > 0 ? '<span class="text-[8px] bg-blue-50 text-blue-600 px-1 rounded font-bold" title="Đã chỉnh SL phôi tay">Đã sửa</span>' : ''}
                            <button onclick="window.Report_Action.editCycleNote('${cycleKeyEnc}')" title="Chi tiết / Sửa phôi / Ghi chú" class="text-[10px] ${r.note ? 'text-amber-500' : 'text-slate-300 hover:text-indigo-500'} ml-auto">
                                <i class="fas fa-pen-to-square"></i>
                            </button>
                        </div>
                        <div class="text-[9px] text-slate-400 mt-0.5">${timeSub}</div>
                        ${r.note ? `<div class="text-[9px] text-amber-700 italic mt-0.5 line-clamp-2">📌 ${escapeHTML(r.note)}</div>` : ''}
                    </td>
                    <td class="p-2 text-right font-bold text-slate-700 whitespace-nowrap">${r.spawnQty > 0 ? r.spawnQty.toLocaleString() : '<span class="text-slate-300">--</span>'}</td>
                    <td class="p-2 text-right font-black text-green-700 whitespace-nowrap">${r.totalKg > 0 ? r.totalKg.toFixed(1) : '<span class="text-slate-300">0</span>'}</td>
                    <td class="p-2 text-right whitespace-nowrap">${yieldHtml}</td>
                    <td class="p-2 text-right whitespace-nowrap">${compareHtml}</td>
                </tr>`;
            }).join('') : `<tr><td colspan="5" class="p-6 text-center text-slate-400 italic">Chưa có dữ liệu sản xuất nhà</td></tr>`;

            bodyHtml = `
            <div class="space-y-2.5">
                <div class="bg-white p-2.5 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap justify-between items-center gap-1.5">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <select onchange="window.Report_Action.setHouseFilter(this.value)" class="text-[10px] font-bold bg-slate-100 text-slate-700 px-2 py-1.5 rounded-lg outline-none">
                            ${houseFilterOptions}
                        </select>
                        <select onchange="window.Report_Action.setHouseSort(this.value)" class="text-[10px] font-bold bg-blue-50 text-blue-700 px-2 py-1.5 rounded-lg outline-none border border-blue-200">
                            <option value="HOUSE" ${selectedHouseSort === 'HOUSE' ? 'selected' : ''}>Xếp theo Nhà & Vụ</option>
                            <option value="YIELD_DESC" ${selectedHouseSort === 'YIELD_DESC' ? 'selected' : ''}>Năng suất cao → thấp</option>
                        </select>
                        ${houseReport.excludedCount > 0 ? `
                        <button onclick="window.Report_Action.toggleHideExcluded()" class="text-[10px] font-bold px-2 py-1.5 rounded-lg border ${hideExcludedHouses ? 'bg-slate-50 text-slate-500 border-slate-200' : 'bg-orange-50 text-orange-700 border-orange-200'}">
                            ${hideExcludedHouses ? `Hiện ${houseReport.excludedCount} vụ đã loại` : 'Ẩn vụ đã loại'}
                        </button>` : ''}
                    </div>
                    <button onclick="window.Report_Action.exportHouseCSV()" class="text-[10px] font-bold bg-green-600 active:bg-green-700 text-white px-2.5 py-1.5 rounded-lg shadow-sm flex items-center gap-1">
                        <i class="fas fa-file-excel"></i> Excel
                    </button>
                </div>

                ${summaryBanner}

                <div class="bg-white rounded-2xl border border-indigo-200 shadow-sm overflow-hidden">
                    <div class="overflow-x-auto max-h-[65vh] overflow-y-auto">
                        <table class="w-full text-left border-collapse text-[11px]">
                            <thead class="sticky top-0 bg-slate-100 text-slate-600 uppercase text-[10px] z-10 border-b border-slate-200">
                                <tr>
                                    <th class="p-2 whitespace-nowrap">Nhà / Vụ</th>
                                    <th class="p-2 text-right whitespace-nowrap">SL Phôi</th>
                                    <th class="p-2 text-right whitespace-nowrap">SL Nấm (kg)</th>
                                    <th class="p-2 text-right whitespace-nowrap">Năng suất</th>
                                    <th class="p-2 text-right whitespace-nowrap">So cao nhất</th>
                                </tr>
                            </thead>
                            <tbody>${tableRowsHtml}</tbody>
                        </table>
                    </div>
                    <div class="px-3 py-1.5 bg-slate-50 border-t border-slate-100 text-[9px] text-slate-500 italic">
                        * SL Nấm chỉ gộp Nhóm 1 (Nấm tươi) + Nhóm 2 (Phụ phẩm), tự động loại bỏ Sơ chế & Vật tư. Các vụ vượt ${MAX_VALID_YIELD_GRAM.toLocaleString()}g/bịch tự động gắn nhãn Lệch dữ liệu.
                    </div>
                </div>
            </div>`;
        }

        // ==================== SUB-TAB 2: THỐNG KÊ KHU NUÔI SỢI ====================
        else if (activeReportSubTab === 'nuoisoi') {
            const nsMonthOptions = `<option value="ALL" ${selectedNuoiSoiMonth === 'ALL' ? 'selected' : ''}>Tất cả (${allNuoiSoiStats.length} tháng)</option>` +
                allNuoiSoiStats.map(m => `<option value="${m.monthKey}" ${selectedNuoiSoiMonth === m.monthKey ? 'selected' : ''}>${formatMonthLabel(m.monthKey)}</option>`).join('');

            const oldestMonth = allNuoiSoiStats.length ? formatMonthLabel(allNuoiSoiStats[allNuoiSoiStats.length - 1].monthKey) : '--';
            const newestMonth = allNuoiSoiStats.length ? formatMonthLabel(allNuoiSoiStats[0].monthKey) : '--';

            const statsRowsHtml = filteredNuoiSoi.length ? filteredNuoiSoi.map(m => {
                const batchListHtml = m.batches.length ? m.batches.map(b => {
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

                    return `<div class="py-1 border-b border-dashed border-slate-100 last:border-0">
                        <div class="flex justify-between gap-2"><span>${label}</span><span class="font-black text-slate-700 whitespace-nowrap">${qtyDisplay}</span></div>
                        ${batchRateHtml}
                    </div>`;
                }).join('') : '<span class="text-slate-400 italic">--</span>';

                const tdSubHtml = m.td > 0 ? `<div class="text-[9px] text-orange-600 font-bold mt-0.5">TD: ${m.td.toLocaleString()} (TB ${m.tdPct}%)</div>` : '';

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
            }).join('') : `<tr><td colspan="5" class="p-6 text-center text-slate-400 italic">Chưa có dữ liệu nhập/xuất nuôi sợi</td></tr>`;

            bodyHtml = `
            <div class="bg-white rounded-2xl border border-blue-200 shadow-sm overflow-hidden">
                <div class="bg-gradient-to-r from-blue-700 to-blue-600 px-3 py-2.5 flex flex-wrap justify-between items-center gap-2">
                    <div>
                        <span class="text-white font-black text-xs uppercase tracking-wide flex items-center gap-1.5">
                            <i class="fas fa-boxes"></i> THỐNG KÊ KHU NUÔI SỢI
                        </span>
                        <div class="text-[9px] text-blue-100 mt-0.5">Dữ liệu hiện có: ${oldestMonth} ➔ ${newestMonth} (${supplies.length.toLocaleString()} phiếu)</div>
                    </div>
                    <div class="flex items-center gap-1.5">
                        <select onchange="window.Report_Action.setNuoiSoiMonth(this.value)" class="text-[10px] font-bold bg-white text-blue-800 px-2 py-1 rounded-lg outline-none shadow-sm">
                            ${nsMonthOptions}
                        </select>
                        <button onclick="window.Report_Action.exportNuoiSoiCSV()" class="text-[10px] font-bold bg-green-500 active:bg-green-600 text-white px-2.5 py-1 rounded-lg shadow-sm flex items-center gap-1">
                            <i class="fas fa-file-excel"></i> Excel
                        </button>
                    </div>
                </div>
                <div class="overflow-x-auto max-h-[65vh] overflow-y-auto">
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
                <div class="px-3 py-2 bg-slate-50 border-t border-slate-100 text-[9px] text-slate-500 italic">
                    * Quét toàn bộ lịch sử nhập/xuất/hủy từ bảng supplies. Tỷ lệ tính theo từng mã lô đã lọc (Đạt + TD + Nhiễm = 100%) rồi lấy trung bình tháng.
                </div>
            </div>`;
        }

        // ==================== SUB-TAB 3: CHẤM CÔNG & NHÂN SỰ THÁNG ====================
        else if (activeReportSubTab === 'hr') {
            const totalNoCheckinAll = hrStats.rows.reduce((s, r) => s + r.noCheckinDays, 0);
            const totalPendingAll = hrStats.rows.reduce((s, r) => s + r.pendingTasks, 0);

            const hrRowsHtml = hrStats.rows.length ? hrStats.rows.map(r => {
                const warnNoCheckin = r.noCheckinDays > 0 ? 'text-red-600 font-black' : 'text-slate-400 font-bold';
                const warnPending = (r.pendingTasks > 0 || r.failedTasks > 0) ? 'text-orange-600 font-black' : 'text-slate-500 font-bold';

                return `
                <tr class="border-b border-slate-100 hover:bg-purple-50/30 align-top">
                    <td class="p-2">
                        <div class="font-bold text-slate-800">${escapeHTML(r.name)}</div>
                        <div class="text-[9px] text-slate-400 uppercase">${escapeHTML(r.role)} • <span class="text-blue-600 font-bold">${r.score}đ</span></div>
                    </td>
                    <td class="p-2 text-center whitespace-nowrap">
                        <div class="font-black text-green-700">${r.workedDays} <span class="text-[9px] font-normal text-slate-400">/ ${hrStats.workDays}</span></div>
                        <div class="text-[9px] text-slate-500">Đúng: ${r.onTimeDays} ${r.lateDays > 0 ? `• <span class="text-orange-600 font-bold">Trễ: ${r.lateDays}</span>` : ''}</div>
                        ${r.approvedLeaveDays > 0 ? `<div class="text-[9px] text-blue-600 font-bold">Phép: ${r.approvedLeaveDays}ng</div>` : ''}
                    </td>
                    <td class="p-2 text-center whitespace-nowrap">
                        <div class="${warnNoCheckin}">${r.noCheckinDays} ngày</div>
                        ${r.unexcusedSystemLogs > 0 ? `<div class="text-[9px] text-red-500 font-bold">Phạt KP: ${r.unexcusedSystemLogs}</div>` : ''}
                    </td>
                    <td class="p-2 text-center whitespace-nowrap">
                        <div class="font-bold text-slate-700">${r.doneTasks}/${r.totalTasks} <span class="text-[9px] text-green-600">(${r.completionRate}%)</span></div>
                        <div class="text-[9px] ${warnPending}">Chưa nhận: ${r.pendingTasks} việc</div>
                        ${r.daysNotAcceptTask > 0 ? `<div class="text-[9px] text-red-500 font-bold">Bỏ nhận: ${r.daysNotAcceptTask} ngày</div>` : ''}
                        ${(r.incompleteTasks + r.failedTasks) > 0 ? `<div class="text-[9px] text-red-500">Chưa xong/Bỏ: ${r.incompleteTasks + r.failedTasks}</div>` : ''}
                    </td>
                </tr>`;
            }).join('') : `<tr><td colspan="4" class="p-6 text-center text-slate-400 italic">Chưa có danh sách nhân sự</td></tr>`;

            bodyHtml = `
            <div class="space-y-3">
                <div class="bg-white p-3 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap justify-between items-center gap-2">
                    <div class="flex items-center gap-2">
                        <span class="text-[11px] font-bold text-slate-500">Chọn tháng:</span>
                        <select onchange="window.Report_Action.setHRMonth(this.value)" class="text-[11px] font-black bg-purple-50 text-purple-800 px-2.5 py-1.5 rounded-lg outline-none border border-purple-200">
                            ${hrMonths.map(m => `<option value="${m}" ${selectedHRMonth === m ? 'selected' : ''}>${formatMonthLabel(m)}</option>`).join('')}
                        </select>
                    </div>
                    <button onclick="window.Report_Action.exportHRCSV()" class="text-[10px] font-bold bg-green-600 active:bg-green-700 text-white px-3 py-1.5 rounded-lg shadow-sm flex items-center gap-1">
                        <i class="fas fa-file-excel"></i> Xuất Excel
                    </button>
                </div>

                <div class="grid grid-cols-3 gap-2">
                    <div class="bg-white p-2.5 rounded-xl border border-slate-200 text-center shadow-sm">
                        <div class="text-[9px] text-slate-400 font-bold uppercase">Ngày Công Chuẩn</div>
                        <div class="text-sm font-black text-slate-800">${hrStats.workDays} ngày</div>
                        <div class="text-[8px] text-slate-400">(đến hiện tại, trừ CN)</div>
                    </div>
                    <div class="bg-white p-2.5 rounded-xl border border-red-200 text-center shadow-sm">
                        <div class="text-[9px] text-red-500 font-bold uppercase">Tổng Ko Chấm Công</div>
                        <div class="text-sm font-black text-red-600">${totalNoCheckinAll} lượt</div>
                    </div>
                    <div class="bg-white p-2.5 rounded-xl border border-orange-200 text-center shadow-sm">
                        <div class="text-[9px] text-orange-600 font-bold uppercase">Việc Chưa Nhận</div>
                        <div class="text-sm font-black text-orange-600">${totalPendingAll} việc</div>
                    </div>
                </div>

                <div class="bg-white rounded-2xl border border-purple-200 shadow-sm overflow-hidden">
                    <div class="bg-gradient-to-r from-purple-700 to-indigo-600 px-3 py-2 text-white font-black text-xs uppercase flex items-center gap-1.5">
                        <i class="fas fa-user-check"></i> TỔNG HỢP CHẤM CÔNG & NHẬN VIỆC (${formatMonthLabel(selectedHRMonth)})
                    </div>
                    <div class="overflow-x-auto">
                        <table class="w-full text-left border-collapse text-[11px]">
                            <thead class="bg-slate-100 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                                <tr>
                                    <th class="p-2">Nhân viên</th>
                                    <th class="p-2 text-center whitespace-nowrap">Ngày đi làm</th>
                                    <th class="p-2 text-center whitespace-nowrap">Ko chấm công</th>
                                    <th class="p-2 text-center whitespace-nowrap">Nhận & Làm việc</th>
                                </tr>
                            </thead>
                            <tbody>${hrRowsHtml}</tbody>
                        </table>
                    </div>
                    <div class="px-3 py-2 bg-slate-50 border-t border-slate-100 text-[9px] text-slate-500 italic">
                        * Ngày không chấm công = Ngày công chuẩn (trừ Chủ Nhật) − Ngày đã chấm công − Ngày nghỉ có phép đã duyệt.
                    </div>
                </div>
            </div>`;
        }

        c.innerHTML = `
        <div class="space-y-4 pb-24 animate-fade-in">
            <div class="bg-gradient-to-r from-indigo-700 via-blue-700 to-indigo-600 p-4 rounded-2xl text-white shadow-md">
                <div class="flex justify-between items-center">
                    <div>
                        <div class="text-[10px] font-bold uppercase tracking-widest text-indigo-200">BẢNG ĐIỀU HÀNH GIÁM ĐỐC</div>
                        <h2 class="text-lg font-black uppercase mt-0.5">TỔNG KẾT BÁO CÁO</h2>
                    </div>
                    <div class="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center text-xl">📊</div>
                </div>
                <div class="mt-3 bg-white/15 p-1 rounded-xl flex gap-1">
                    <button onclick="window.Report_Action.switchTab('house')" class="${tabBtnClass('house')}">🏠 Năng Suất</button>
                    <button onclick="window.Report_Action.switchTab('nuoisoi')" class="${tabBtnClass('nuoisoi')}">📦 Nuôi Sợi</button>
                    <button onclick="window.Report_Action.switchTab('hr')" class="${tabBtnClass('hr')}">👥 Chấm Công</button>
                </div>
            </div>
            ${bodyHtml}
        </div>`;
    }
};
