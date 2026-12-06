import { doc, db, ROOT_PATH, writeBatch } from '../config.js';
import { Utils } from '../utils.js';

let activeReportSubTab = 'house'; // 'house' | 'nuoisoi' | 'hr'
let selectedNuoiSoiMonth = 'ALL';
let selectedHouseMode = 'CURRENT'; // 'CURRENT' | 'ALL' | 'MONTH'
let selectedHouseMonth = '';
let selectedHRMonth = '';

const isDirectorUser = (user) => {
    const role = (user?.role || '').toLowerCase();
    // Nếu có tài khoản khác giữ quyền 'admin' không phải Giám đốc, chỉ cần xóa 'admin' khỏi mảng dưới đây
    return ['giám đốc', 'giam doc', 'admin'].some(r => role.includes(r));
};

const escapeHTML = (str) => {
    if (str === null || str === undefined) return '';
    return String(str).replace(/[&<>'"]/g, tag => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[tag] || tag));
};

const getMonthKey = (ts) => {
    const d = new Date(ts || Date.now());
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const toDateKey = (ts) => {
    const d = new Date(ts || Date.now());
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const formatMonthLabel = (monthKey) => {
    if (!monthKey || !monthKey.includes('-')) return monthKey || '--';
    const [y, m] = monthKey.split('-');
    return `T${m}/${y}`;
};

const formatDateShort = (ts) => {
    if (!ts) return '--';
    const d = new Date(ts);
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getFullYear()).slice(-2)}`;
};

const normalizeKey = (str) => String(str || '').toUpperCase().replace(/\s+/g, '').trim();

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

// ============================================================================
// 1. LOGIC THỐNG KÊ KHU NUÔI SỢI (CHUYỂN TỪ NUOISOI.JS SANG)
// ============================================================================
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
// 2. LOGIC THỐNG KÊ SẢN XUẤT TỪNG NHÀ & NHẬN ĐỊNH MÙA VỤ
// ============================================================================
const getAutoSeasonName = (ts) => {
    if (!ts) return 'Chưa xác định';
    const m = new Date(ts).getMonth() + 1;
    if (m >= 11 || m <= 1) return 'Mùa lạnh - khô (T11–T1)';
    if (m >= 2 && m <= 4) return 'Mùa nắng / giao mùa (T2–T4)';
    return 'Mùa mưa - ẩm (T5–T10)';
};

const matchHarvestToHouse = (log, house) => {
    const areaNorm = normalizeKey(log.area);
    const nameNorm = normalizeKey(house.name);
    const idNorm = normalizeKey(house.id);
    if (!areaNorm && !log.houseId) return false;
    if (log.houseId && log.houseId === house.id) return true;
    return areaNorm === nameNorm || areaNorm === idNorm;
};

const buildHouseProductionStats = (houses, supplies, harvestLogs, houseAId, mode, monthFilter) => {
    const prodHouses = houses
        .filter(h => {
            if (h.id !== houseAId) return true;
            return harvestLogs.some(l => matchHarvestToHouse(l, h));
        })
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi', { numeric: true }));

    const rawRows = prodHouses.map(h => {
        const exportsToHouse = supplies
            .filter(s => s.type === 'EXPORT' && s.to === h.id && Number(s.qty) > 0)
            .sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));

        // Tách chu kỳ gần nhất nếu khoảng cách giữa 2 đợt xuất phôi vào nhà > 45 ngày
        let latestCycleStart = null;
        let latestCycleExportQty = 0;
        if (exportsToHouse.length > 0) {
            let cycleStartIdx = 0;
            for (let i = 1; i < exportsToHouse.length; i++) {
                const gapDays = ((Number(exportsToHouse[i].time) || 0) - (Number(exportsToHouse[i - 1].time) || 0)) / 86400000;
                if (gapDays > 45) cycleStartIdx = i;
            }
            latestCycleStart = Number(exportsToHouse[cycleStartIdx].time) || null;
            latestCycleExportQty = exportsToHouse.slice(cycleStartIdx).reduce((s, x) => s + (Number(x.qty) || 0), 0);
        }

        const totalAllExports = exportsToHouse.reduce((s, x) => s + (Number(x.qty) || 0), 0);
        const houseHarvestsAll = harvestLogs
            .filter(l => matchHarvestToHouse(l, h) && Number(l.total) > 0)
            .sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));

        let filteredHarvests = houseHarvestsAll;
        let spawnQty = Number(h.batchQty) || 0;

        if (mode === 'CURRENT') {
            if (latestCycleStart !== null) {
                filteredHarvests = houseHarvestsAll.filter(l => (Number(l.time) || 0) >= latestCycleStart - 7 * 86400000);
            }
            if (spawnQty <= 0) spawnQty = latestCycleExportQty || totalAllExports;
        } else if (mode === 'ALL') {
            spawnQty = totalAllExports > 0 ? totalAllExports : (Number(h.batchQty) || 0);
        } else if (mode === 'MONTH' && monthFilter) {
            filteredHarvests = houseHarvestsAll.filter(l => getMonthKey(l.time) === monthFilter);
            if (spawnQty <= 0) spawnQty = latestCycleExportQty || totalAllExports;
        }

        const totalKg = filteredHarvests.reduce((s, l) => s + (Number(l.total) || 0), 0);
        const harvestDaySet = new Set(filteredHarvests.map(l => toDateKey(l.time)));
        const firstHarvestTs = filteredHarvests.length ? Number(filteredHarvests[0].time) : null;
        const lastHarvestTs = filteredHarvests.length ? Number(filteredHarvests[filteredHarvests.length - 1].time) : null;
        const spanDays = (firstHarvestTs && lastHarvestTs)
            ? Math.max(1, Math.round((lastHarvestTs - firstHarvestTs) / 86400000) + 1)
            : 0;

        // Gom chi tiết phân loại nấm (nếu có)
        const detailsMap = {};
        filteredHarvests.forEach(l => {
            if (l.details && typeof l.details === 'object') {
                Object.entries(l.details).forEach(([k, v]) => {
                    const num = Number(v) || 0;
                    if (num > 0) detailsMap[k] = (detailsMap[k] || 0) + num;
                });
            }
        });

        const yieldKgPerBag = (spawnQty > 0 && totalKg > 0) ? (totalKg / spawnQty) : 0;
        const yieldGramPerBag = yieldKgPerBag * 1000;
        const autoSeason = getAutoSeasonName(firstHarvestTs || latestCycleStart);

        return {
            id: h.id,
            name: h.name || h.id,
            status: h.status || '',
            currentBatch: h.currentBatch || '',
            spawnQty,
            totalKg,
            yieldKgPerBag,
            yieldGramPerBag,
            firstHarvestTs,
            lastHarvestTs,
            spanDays,
            harvestSessions: harvestDaySet.size,
            detailsMap,
            autoSeason,
            seasonTag: h.seasonTag || '',
            directorNote: h.directorNote || '',
            directorNoteTime: h.directorNoteTime || null
        };
    });

    // Tính năng suất trung bình toàn trại (trên các nhà có cả phôi và sản lượng) để làm chuẩn so sánh mùa vụ
    const evaluatedRows = rawRows.filter(r => r.spawnQty > 0 && r.totalKg > 0);
    const totalFarmKg = evaluatedRows.reduce((s, r) => s + r.totalKg, 0);
    const totalFarmBags = evaluatedRows.reduce((s, r) => s + r.spawnQty, 0);
    const farmAvgGram = totalFarmBags > 0 ? (totalFarmKg / totalFarmBags) * 1000 : 0;

    const rows = rawRows.map(r => {
        let assessment = 'Đang nuôi / chưa thu hoạch';
        let badgeColor = 'bg-slate-100 text-slate-500';

        if (r.totalKg > 0 && r.spawnQty > 0) {
            if (r.spanDays > 0 && r.spanDays < 15 && r.yieldGramPerBag < farmAvgGram * 0.7) {
                assessment = 'Mới vào đợt thu đầu — Tiếp tục theo dõi';
                badgeColor = 'bg-blue-50 text-blue-700';
            } else if (farmAvgGram > 0) {
                const diffPct = ((r.yieldGramPerBag - farmAvgGram) / farmAvgGram) * 100;
                if (diffPct >= 10) {
                    assessment = `Vượt chuẩn (+${diffPct.toFixed(0)}% so với TB trại) — Thời tiết & phôi rất thuận`;
                    badgeColor = 'bg-green-100 text-green-700';
                } else if (diffPct <= -15) {
                    assessment = `Thấp hơn TB trại (${diffPct.toFixed(0)}%) — Cần rà soát nhiệt/ẩm hoặc lô phôi`;
                    badgeColor = 'bg-red-100 text-red-700';
                } else {
                    assessment = 'Ổn định — Năng suất sát trung bình toàn trại';
                    badgeColor = 'bg-emerald-50 text-emerald-700';
                }
            }
        } else if (r.totalKg > 0 && r.spawnQty === 0) {
            assessment = 'Đã có sản lượng nhưng chưa cập nhật số phôi vào nhà';
            badgeColor = 'bg-amber-50 text-amber-700';
        }

        return { ...r, assessment, badgeColor };
    });

    // Thống kê tổng quan theo mùa vụ từ toàn bộ harvest_logs
    const seasonTotals = {};
    harvestLogs.forEach(l => {
        const kg = Number(l.total) || 0;
        if (kg <= 0) return;
        const sName = getAutoSeasonName(l.time);
        if (!seasonTotals[sName]) seasonTotals[sName] = { kg: 0, days: new Set() };
        seasonTotals[sName].kg += kg;
        seasonTotals[sName].days.add(toDateKey(l.time));
    });

    return {
        rows,
        totalKgAll: rawRows.reduce((s, r) => s + r.totalKg, 0),
        totalBagsAll: rawRows.reduce((s, r) => s + r.spawnQty, 0),
        farmAvgGram,
        seasonTotals
    };
};

// ============================================================================
// 3. LOGIC THỐNG KÊ CHẤM CÔNG & NHẬN VIỆC CỦA NHÂN VIÊN THEO THÁNG
// ============================================================================
const getWorkingDaysInMonth = (monthKey) => {
    const [yStr, mStr] = monthKey.split('-');
    const year = Number(yStr);
    const month = Number(mStr); // 1..12
    const now = new Date();
    const curY = now.getFullYear();
    const curM = now.getMonth() + 1;

    if (year > curY || (year === curY && month > curM)) return 0;
    const lastDay = (year === curY && month === curM)
        ? now.getDate()
        : new Date(year, month, 0).getDate();

    let workDays = 0;
    for (let d = 1; d <= lastDay; d++) {
        // Nghỉ Chủ Nhật theo quy định chấm công của app
        if (new Date(year, month - 1, d).getDay() !== 0) workDays++;
    }
    return workDays;
};

const buildHRMonthlyStats = (employees, tasks, monthKey) => {
    const workDays = getWorkingDaysInMonth(monthKey);
    const monthTasks = tasks.filter(t => getMonthKey(t.time) === monthKey);

    const rows = employees
        .slice()
        .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'vi'))
        .map(emp => {
            const empId = emp._id || emp.id;
            const empName = (emp.name || '').trim();
            const empNameNorm = normalizeKey(empName);

            const checkinDates = new Set();
            const lateDates = new Set();
            const assignedTaskDates = new Set();
            const acceptedTaskDates = new Set();
            const unacceptedTaskDates = new Set();

            let approvedLeaveDays = 0;
            let pendingLeaveCount = 0;
            let unexcusedSystemLogs = 0;
            let totalTasks = 0;
            let doneTasks = 0;
            let doingTasks = 0;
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
                    else if (t.status === 'PENDING') pendingLeaveCount += 1;
                } else if ((!t.type || t.type === 'TASK') && matchById) {
                    if (titleLower.includes('nghỉ không phép')) {
                        unexcusedSystemLogs += 1;
                    } else {
                        totalTasks += 1;
                        assignedTaskDates.add(dKey);
                        if (t.status === 'PENDING') {
                            pendingTasks += 1;
                            unacceptedTaskDates.add(dKey);
                        } else if (t.status === 'DOING') {
                            doingTasks += 1;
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

            // Ngày có giao việc nhưng nhân viên không bấm nhận việc nào trong ngày đó
            let daysNotAcceptTask = 0;
            unacceptedTaskDates.forEach(d => {
                if (!acceptedTaskDates.has(d)) daysNotAcceptTask++;
            });

            const completionRate = totalTasks > 0 ? ((doneTasks / totalTasks) * 100).toFixed(0) : '--';

            return {
                id: empId,
                name: empName,
                role: emp.role || 'nhân viên',
                score: Math.round(emp.score || 0),
                workedDays,
                onTimeDays,
                lateDays,
                approvedLeaveDays,
                pendingLeaveCount,
                noCheckinDays,
                unexcusedSystemLogs,
                totalTasks,
                doneTasks,
                doingTasks,
                pendingTasks,
                incompleteTasks,
                failedTasks,
                daysNotAcceptTask,
                completionRate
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
    setHouseMode: (val) => {
        if (!window._tempReportIsDirector) return;
        selectedHouseMode = val || 'CURRENT';
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    setHouseMonth: (val) => {
        if (!window._tempReportIsDirector) return;
        selectedHouseMonth = val;
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    setHRMonth: (val) => {
        if (!window._tempReportIsDirector) return;
        selectedHRMonth = val;
        if (window._tempReportArgs) Report.render(window._tempReportArgs.data, window._tempReportArgs.user);
    },
    editHouseNote: (houseId) => {
        if (!window._tempReportIsDirector) return Utils.toast("Chỉ Giám đốc mới có quyền ghi chú!", "err");
        const row = (window._tempReportHouseRows || []).find(r => r.id === houseId);
        if (!row) return;

        const seasonOptions = [
            { val: '', label: `-- Tự động (${row.autoSeason}) --` },
            { val: 'Mùa lạnh - khô (Chính vụ)', label: 'Mùa lạnh - khô (Chính vụ)' },
            { val: 'Mùa nắng / giao mùa', label: 'Mùa nắng / giao mùa' },
            { val: 'Mùa mưa - ẩm', label: 'Mùa mưa - ẩm' },
            { val: 'Trái vụ / Thử nghiệm', label: 'Trái vụ / Thử nghiệm' }
        ];

        Utils.modal(`GHI CHÚ GIÁM ĐỐC - ${escapeHTML(row.name)}`, `
            <div class="space-y-3 text-left">
                <div class="bg-slate-50 p-2.5 rounded-xl border border-slate-200 text-[11px] space-y-1">
                    <div class="flex justify-between"><span class="text-slate-500">Số lượng phôi:</span><b class="text-slate-800">${row.spawnQty.toLocaleString()} bịch</b></div>
                    <div class="flex justify-between"><span class="text-slate-500">Sản lượng nấm:</span><b class="text-green-700">${row.totalKg.toFixed(1)} kg</b></div>
                    <div class="flex justify-between"><span class="text-slate-500">Năng suất TB:</span><b class="text-blue-700">${row.yieldGramPerBag > 0 ? Math.round(row.yieldGramPerBag) + ' g/bịch' : '--'}</b></div>
                </div>
                <div>
                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Nhãn mùa vụ:</label>
                    <select id="gd-season-tag" class="w-full p-2.5 border border-slate-300 rounded-xl text-xs font-bold text-slate-700 outline-none focus:border-blue-500">
                        ${seasonOptions.map(o => `<option value="${escapeHTML(o.val)}" ${row.seasonTag === o.val ? 'selected' : ''}>${escapeHTML(o.label)}</option>`).join('')}
                    </select>
                </div>
                <div>
                    <label class="block text-[10px] font-bold text-slate-500 uppercase mb-1">Ghi chú theo dõi của Giám đốc:</label>
                    <textarea id="gd-house-note" rows="4" class="w-full p-2.5 border border-slate-300 rounded-xl text-xs outline-none focus:border-blue-500" placeholder="Ghi nhận tình trạng tơ, độ ẩm, thời tiết, chất lượng phôi, lưu ý đợt sau...">${escapeHTML(row.directorNote)}</textarea>
                </div>
                <button id="btn-save-gd-note" class="w-full py-3 bg-blue-600 active:bg-blue-700 text-white font-bold rounded-xl text-xs shadow-md">LƯU GHI CHÚ THEO DÕI</button>
            </div>
        `, []);

        setTimeout(() => {
            const btn = document.getElementById('btn-save-gd-note');
            if (btn) btn.onclick = async () => {
                try {
                    btn.disabled = true;
                    const noteVal = document.getElementById('gd-house-note').value.trim();
                    const seasonVal = document.getElementById('gd-season-tag').value;
                    const batchDb = writeBatch(db);
                    batchDb.set(doc(db, `${ROOT_PATH}/houses`, houseId), {
                        directorNote: noteVal,
                        seasonTag: seasonVal,
                        directorNoteTime: Date.now()
                    }, { merge: true });
                    await batchDb.commit();
                    Utils.modal(null);
                    Utils.toast("✅ Đã lưu ghi chú Giám đốc!");
                } catch (err) {
                    Utils.toast("❌ Lỗi lưu ghi chú: " + err.message, "err");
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
        if (!rows.length) return Utils.toast("Chưa có dữ liệu sản xuất nhà!", "err");
        let csv = '\uFEFF"Nhà Trồng","Mã Lô","Số Lượng Phôi (bịch)","Thời Gian Thu Hoạch","Số Ngày Thu","Sản Lượng (kg)","Năng Suất (g/bịch)","Năng Suất (kg/bịch)","Mùa Vụ","Nhận Định Hệ Thống","Ghi Chú Giám Đốc"\n';
        rows.forEach(r => {
            const timeRange = r.firstHarvestTs ? `${formatDateShort(r.firstHarvestTs)} - ${formatDateShort(r.lastHarvestTs)}` : 'Chưa thu';
            csv += [
                toCSV(r.name), toCSV(r.currentBatch || '--'), toCSV(r.spawnQty), toCSV(timeRange),
                toCSV(r.spanDays), toCSV(r.totalKg.toFixed(1)),
                toCSV(r.yieldGramPerBag > 0 ? Math.round(r.yieldGramPerBag) : 0),
                toCSV(r.yieldKgPerBag > 0 ? r.yieldKgPerBag.toFixed(3) : 0),
                toCSV(r.seasonTag || r.autoSeason), toCSV(r.assessment), toCSV(r.directorNote || '')
            ].join(',') + '\n';
        });
        const now = new Date();
        downloadCSV(csv, `BaoCao_SanXuatNha_${now.getDate()}_${now.getMonth() + 1}_${now.getFullYear()}.csv`);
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
            window._tempReportHR = null;
            c.innerHTML = '<div class="p-10 text-center text-red-500 font-bold text-sm">🔒 Khu vực báo cáo tổng hợp chỉ dành riêng cho Giám đốc.</div>';
            return;
        }

        window._tempReportArgs = { data, user };

        const houses = Array.isArray(data.houses) ? data.houses : [];
        const supplies = Array.isArray(data.supplies) ? data.supplies : [];
        const racks = Array.isArray(data.nuoisoi_A) ? data.nuoisoi_A : [];
        const harvestLogs = Array.isArray(data.harvest_logs) ? data.harvest_logs : [];
        const employees = Array.isArray(data.employees) ? data.employees : [];
        const tasks = Array.isArray(data.tasks) ? data.tasks : [];

        const houseA = houses.find(h => ['nhà a', 'kho a', 'kho phôi', 'kho tổng', 'nuôi sợi'].some(n => (h.name || '').toLowerCase().includes(n)));
        const currentMonthKey = getMonthKey(Date.now());
        if (!selectedHRMonth) selectedHRMonth = currentMonthKey;
        if (!selectedHouseMonth) selectedHouseMonth = currentMonthKey;

        // Danh sách tháng có dữ liệu
        const harvestMonthsSet = new Set([currentMonthKey]);
        harvestLogs.forEach(l => { if (l.time) harvestMonthsSet.add(getMonthKey(l.time)); });
        const harvestMonths = Array.from(harvestMonthsSet).sort((a, b) => b.localeCompare(a));

        const hrMonthsSet = new Set([currentMonthKey]);
        tasks.forEach(t => { if (t.time) hrMonthsSet.add(getMonthKey(t.time)); });
        const hrMonths = Array.from(hrMonthsSet).sort((a, b) => b.localeCompare(a));

        // 1. Tính dữ liệu Sản xuất nhà
        const houseStats = buildHouseProductionStats(houses, supplies, harvestLogs, houseA?.id, selectedHouseMode, selectedHouseMonth);
        window._tempReportHouseRows = houseStats.rows;

        // 2. Tính dữ liệu Nuôi sợi
        const allNuoiSoiStats = buildNuoiSoiStats(supplies, racks, houseA?.id);
        const filteredNuoiSoi = selectedNuoiSoiMonth === 'ALL'
            ? allNuoiSoiStats
            : allNuoiSoiStats.filter(m => m.monthKey === selectedNuoiSoiMonth);
        window._tempReportNuoiSoi = filteredNuoiSoi;

        // 3. Tính dữ liệu Chấm công & Nhân sự
        const hrStats = buildHRMonthlyStats(employees, tasks, selectedHRMonth);
        window._tempReportHR = hrStats;

        // --- THANH CHUYỂN 3 PHÂN MỤC BÁO CÁO ---
        const tabBtnClass = (key) => activeReportSubTab === key
            ? 'flex-1 py-2 text-[11px] font-black bg-indigo-600 text-white rounded-xl shadow-sm transition'
            : 'flex-1 py-2 text-[11px] font-bold text-slate-500 hover:text-indigo-600 rounded-xl transition';

        let bodyHtml = '';

        // ==================== SUB-TAB 1: SẢN XUẤT TỪNG NHÀ ====================
        if (activeReportSubTab === 'house') {
            const seasonInsightItems = Object.entries(houseStats.seasonTotals)
                .sort((a, b) => b[1].kg - a[1].kg)
                .map(([name, info]) => {
                    const avgPerDay = info.days.size > 0 ? (info.kg / info.days.size).toFixed(1) : '0';
                    return `<div class="bg-white/80 border border-indigo-100 rounded-xl p-2 flex justify-between items-center text-[11px]">
                        <span class="font-bold text-slate-700">${escapeHTML(name)}</span>
                        <span class="font-black text-indigo-700">${info.kg.toFixed(1)} kg <span class="text-[9px] font-semibold text-slate-400">(${avgPerDay} kg/ngày hái)</span></span>
                    </div>`;
                }).join('');

            const houseCardsHtml = houseStats.rows.length ? houseStats.rows.map(r => {
                const timeText = r.firstHarvestTs
                    ? `${formatDateShort(r.firstHarvestTs)} ➔ ${formatDateShort(r.lastHarvestTs)} (${r.spanDays} ngày / ${r.harvestSessions} phiên)`
                    : 'Chưa phát sinh thu hoạch';
                const detailStr = Object.entries(r.detailsMap).map(([k, v]) => `${escapeHTML(k)}: ${v.toFixed(1)}kg`).join(' • ');
                const seasonDisplay = r.seasonTag || r.autoSeason;

                return `
                <div class="bg-white rounded-2xl border border-slate-200 shadow-sm p-3 space-y-2">
                    <div class="flex justify-between items-start gap-2 border-b border-slate-100 pb-2">
                        <div>
                            <div class="font-black text-sm text-slate-800 flex items-center gap-1.5">
                                🏠 ${escapeHTML(r.name)}
                                ${r.currentBatch ? `<span class="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded font-bold">${escapeHTML(r.currentBatch)}</span>` : ''}
                            </div>
                            <div class="text-[10px] text-slate-500 mt-0.5">🗓️ Thu hoạch: <b>${timeText}</b></div>
                        </div>
                        <button onclick="window.Report_Action.editHouseNote('${r.id}')" class="text-[10px] bg-indigo-50 active:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold px-2.5 py-1.5 rounded-lg whitespace-nowrap flex items-center gap-1">
                            <i class="fas fa-pen"></i> Ghi chú GĐ
                        </button>
                    </div>

                    <div class="grid grid-cols-3 gap-2 text-center">
                        <div class="bg-slate-50 rounded-xl p-2 border border-slate-100">
                            <div class="text-[9px] text-slate-400 font-bold uppercase">Số lượng phôi</div>
                            <div class="text-sm font-black text-slate-800">${r.spawnQty > 0 ? r.spawnQty.toLocaleString() : '--'}</div>
                            <div class="text-[9px] text-slate-400">bịch</div>
                        </div>
                        <div class="bg-green-50 rounded-xl p-2 border border-green-100">
                            <div class="text-[9px] text-green-600 font-bold uppercase">Sản lượng nấm</div>
                            <div class="text-sm font-black text-green-700">${r.totalKg.toFixed(1)}</div>
                            <div class="text-[9px] text-green-600">kg</div>
                        </div>
                        <div class="bg-blue-50 rounded-xl p-2 border border-blue-100">
                            <div class="text-[9px] text-blue-600 font-bold uppercase">Năng suất TB</div>
                            <div class="text-sm font-black text-blue-700">${r.yieldGramPerBag > 0 ? Math.round(r.yieldGramPerBag) + 'g' : '--'}</div>
                            <div class="text-[9px] text-blue-500">${r.yieldKgPerBag > 0 ? r.yieldKgPerBag.toFixed(2) + ' kg/bịch' : 'chưa có'}</div>
                        </div>
                    </div>

                    ${detailStr ? `<div class="text-[10px] text-slate-500 bg-slate-50 px-2.5 py-1 rounded-lg">🍄 Chi tiết: ${detailStr}</div>` : ''}

                    <div class="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                        <span class="text-[10px] font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-md">🌤️ ${escapeHTML(seasonDisplay)}</span>
                        <span class="text-[10px] font-bold px-2 py-0.5 rounded-md ${r.badgeColor}">${escapeHTML(r.assessment)}</span>
                    </div>

                    ${r.directorNote ? `
                    <div class="bg-amber-50/80 border border-amber-200 rounded-xl p-2.5 text-[11px] text-amber-900">
                        <div class="flex justify-between items-center text-[9px] font-black text-amber-700 uppercase mb-0.5">
                            <span>📌 Ghi chú theo dõi của Giám đốc</span>
                            <span>${r.directorNoteTime ? formatDateShort(r.directorNoteTime) : ''}</span>
                        </div>
                        <div class="whitespace-pre-line">${escapeHTML(r.directorNote)}</div>
                    </div>` : `
                    <div onclick="window.Report_Action.editHouseNote('${r.id}')" class="border border-dashed border-slate-200 rounded-xl px-2.5 py-1.5 text-[10px] text-slate-400 italic cursor-pointer hover:border-indigo-300">
                        + Chạm để bổ sung ghi chú theo dõi của Giám đốc cho nhà này...
                    </div>`}
                </div>`;
            }).join('') : '<div class="text-center text-slate-400 text-xs py-8">Chưa có dữ liệu nhà trồng</div>';

            bodyHtml = `
            <div class="space-y-3">
                <div class="bg-white p-3 rounded-2xl border border-slate-200 shadow-sm flex flex-wrap justify-between items-center gap-2">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <select onchange="window.Report_Action.setHouseMode(this.value)" class="text-[11px] font-bold bg-slate-100 text-slate-700 px-2.5 py-1.5 rounded-lg outline-none">
                            <option value="CURRENT" ${selectedHouseMode === 'CURRENT' ? 'selected' : ''}>Chu kỳ hiện tại</option>
                            <option value="ALL" ${selectedHouseMode === 'ALL' ? 'selected' : ''}>Toàn bộ lịch sử</option>
                            <option value="MONTH" ${selectedHouseMode === 'MONTH' ? 'selected' : ''}>Theo tháng thu hoạch</option>
                        </select>
                        ${selectedHouseMode === 'MONTH' ? `
                        <select onchange="window.Report_Action.setHouseMonth(this.value)" class="text-[11px] font-bold bg-blue-50 text-blue-700 px-2.5 py-1.5 rounded-lg outline-none border border-blue-200">
                            ${harvestMonths.map(m => `<option value="${m}" ${selectedHouseMonth === m ? 'selected' : ''}>${formatMonthLabel(m)}</option>`).join('')}
                        </select>` : ''}
                    </div>
                    <button onclick="window.Report_Action.exportHouseCSV()" class="text-[10px] font-bold bg-green-600 active:bg-green-700 text-white px-3 py-1.5 rounded-lg shadow-sm flex items-center gap-1">
                        <i class="fas fa-file-excel"></i> Xuất Excel
                    </button>
                </div>

                <div class="grid grid-cols-3 gap-2">
                    <div class="bg-white p-2.5 rounded-xl border border-slate-200 text-center shadow-sm">
                        <div class="text-[9px] text-slate-400 font-bold uppercase">Tổng Phôi</div>
                        <div class="text-sm font-black text-slate-800">${houseStats.totalBagsAll.toLocaleString()}</div>
                    </div>
                    <div class="bg-white p-2.5 rounded-xl border border-green-200 text-center shadow-sm">
                        <div class="text-[9px] text-green-600 font-bold uppercase">Tổng Sản Lượng</div>
                        <div class="text-sm font-black text-green-700">${houseStats.totalKgAll.toFixed(1)} kg</div>
                    </div>
                    <div class="bg-white p-2.5 rounded-xl border border-blue-200 text-center shadow-sm">
                        <div class="text-[9px] text-blue-600 font-bold uppercase">TB Toàn Trại</div>
                        <div class="text-sm font-black text-blue-700">${houseStats.farmAvgGram > 0 ? Math.round(houseStats.farmAvgGram) + ' g/bịch' : '--'}</div>
                    </div>
                </div>

                ${seasonInsightItems ? `
                <div class="bg-gradient-to-br from-indigo-50 to-blue-50 p-3 rounded-2xl border border-indigo-200 space-y-1.5">
                    <div class="text-[10px] font-black text-indigo-800 uppercase tracking-wide">📊 So sánh sản lượng theo mùa vụ (toàn bộ dữ liệu)</div>
                    <div class="space-y-1">${seasonInsightItems}</div>
                </div>` : ''}

                <div class="space-y-3">${houseCardsHtml}</div>
            </div>`;
        }

        // ==================== SUB-TAB 2: THỐNG KÊ KHU NUÔI SỢI ====================
        else if (activeReportSubTab === 'nuoisoi') {
            const nsMonthOptions = `<option value="ALL" ${selectedNuoiSoiMonth === 'ALL' ? 'selected' : ''}>Tất cả tháng</option>` +
                allNuoiSoiStats.map(m => `<option value="${m.monthKey}" ${selectedNuoiSoiMonth === m.monthKey ? 'selected' : ''}>${formatMonthLabel(m.monthKey)}</option>`).join('');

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
                    <span class="text-white font-black text-xs uppercase tracking-wide flex items-center gap-1.5">
                        <i class="fas fa-boxes"></i> THỐNG KÊ KHU NUÔI SỢI
                    </span>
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
                    * Tỷ lệ % tính riêng theo từng mã lô đã lọc (Đạt + TD + Nhiễm = 100%), sau đó lấy trung bình cộng các lô trong tháng.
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
                    <button onclick="window.Report_Action.switchTab('house')" class="${tabBtnClass('house')}">🏠 Sản Xuất Nhà</button>
                    <button onclick="window.Report_Action.switchTab('nuoisoi')" class="${tabBtnClass('nuoisoi')}">📦 Nuôi Sợi</button>
                    <button onclick="window.Report_Action.switchTab('hr')" class="${tabBtnClass('hr')}">👥 Chấm Công</button>
                </div>
            </div>
            ${bodyHtml}
        </div>`;
    }
};
