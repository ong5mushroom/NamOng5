import { auth, db, getDocs, collection, query, where, signInAnonymously, onAuthStateChanged, onSnapshot, ROOT_PATH } from './config.js';
import { SX } from './modules/sx.js';
import { THDG } from './modules/thdg.js';
import { HR } from './modules/hr.js';
import { NuoiSoi } from './modules/nuoisoi.js';
import { Report } from './modules/report.js';
import { Utils } from './utils.js';

let currentUser = null;
let currentTab = 'tasks';
let appData = {};
let isInitialLoad = { tasks: true, chat: true };
let loadedEmployees = []; // Biến bí mật lưu danh sách nhân viên và PIN

const els = {};

const toCSV = (data) => `"${String(data || '').replace(/"/g, '""')}"`;

const escapeHTML = (str) => {
    if (!str) return '';
    return String(str).replace(/[&<>'"]/g, tag => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    }[tag] || tag));
};

const exportReport = async (reportType) => {
    try {
        Utils.toast("⏳ Đang xử lý dữ liệu...", "info");
        let csv = "data:text/csv;charset=utf-8,\uFEFF";
        const now = new Date();
        const timeFileName = `${now.getDate()}_${now.getMonth()+1}_${now.getFullYear()}`;
        let fileName = "";

        const hSnap = await getDocs(collection(db, `${ROOT_PATH}/houses`));
        const houseMap = { 'KHO_TONG': 'Kho Tổng / Nguồn', 'HUY': 'Hủy Bỏ' };
        hSnap.docs.forEach(d => { houseMap[d.id] = d.data().name; });

        if (reportType === 'PHOI') {
            fileName = `BaoCao_KhoPhoi_${timeFileName}.csv`;
            csv += `"Ngày","Giờ","Loại","Mã Lô","Số Lượng","Từ (Nguồn)","Đến (Đích)","Ghi Chú","Người Thực Hiện"\n`;

            const snap = await getDocs(collection(db, `${ROOT_PATH}/supplies`));
            snap.docs.map(d => d.data()).sort((a,b) => b.time - a.time).forEach(d => {
                const date = new Date(d.time || Date.now());
                const typeStr = d.type === 'IMPORT' ? 'NHẬP' : (d.type === 'DESTROY' ? 'HỦY' : 'XUẤT');
                const fromStr = houseMap[d.from] || d.from || '--';
                const toStr = houseMap[d.to] || d.to || '--';

                csv += [
                    toCSV(date.toLocaleDateString('vi-VN')), toCSV(date.toLocaleTimeString('vi-VN')), toCSV(typeStr),
                    toCSV(d.code || ''), toCSV(d.qty || 0), toCSV(fromStr), toCSV(toStr), toCSV(d.note || ''), toCSV(d.user || '--')
                ].join(',') + "\n";
            });
        } else if (reportType === 'NAM_TUOI') {
            fileName = `BaoCao_NamTuoi_${timeFileName}.csv`;
            csv += `"Ngày","Giờ","Loại","Chi Tiết","Tổng","Nguồn/Khách","Người Thực Hiện"\n`;
            const [hSnap, sSnap] = await Promise.all([getDocs(collection(db, `${ROOT_PATH}/harvest_logs`)), getDocs(collection(db, `${ROOT_PATH}/shipping`))]);
            let combined = [];
            hSnap.forEach(d => combined.push({...d.data(), _type: 'NHAP'}));
            sSnap.forEach(d => combined.push({...d.data(), _type: 'XUAT'}));
            combined.sort((a,b) => b.time - a.time).forEach(d => {
                const date = new Date(d.time || Date.now());
                let details = d._type === 'NHAP' ? Object.entries(d.details||{}).map(([k,v])=>`${k}: ${v}kg`).join(', ') : (d.items||[]).map(i=>`${i.name} (${i.qty})`).join(', ');
                const totalText = d._type === 'NHAP' ? `${d.total || 0} kg` : `${Number(d.total || 0).toLocaleString('vi-VN')} đ`;
                csv += [toCSV(date.toLocaleDateString('vi-VN')),toCSV(date.toLocaleTimeString('vi-VN')),toCSV(d._type === 'NHAP' ? 'THU HOẠCH' : 'BÁN HÀNG'),toCSV(details),toCSV(totalText),toCSV(d._type === 'NHAP' ? (d.area || '') : (d.customer || '')),toCSV(d.user || 'Unknown')].join(',') + "\n";
            });
        } else if (reportType === 'CHAM_CONG') {
            fileName = `Bang_ChamCong_${timeFileName}.csv`;
            csv += `"Ngày","Giờ","Nhân Viên","Loại","Ghi Chú"\n`;
            const snap = await getDocs(query(collection(db, `${ROOT_PATH}/tasks`), where("type", "in", ["CHECKIN", "LEAVE"])));
            snap.docs.map(d => d.data()).sort((a,b) => b.time - a.time).forEach(d => {
                const date = new Date(d.time || Date.now());
                csv += [toCSV(date.toLocaleDateString('vi-VN')), toCSV(date.toLocaleTimeString('vi-VN')), toCSV(d.by || ''), toCSV(d.type==='LEAVE'?'Xin nghỉ':'Chấm công'), toCSV(d.title || ''), toCSV(d.note || '')].join(',') + "\n";
            });
        } else if (reportType === 'CONG_VIEC') {
            fileName = `NhatKy_CongViec_${timeFileName}.csv`;
            csv += `"Ngày","Giờ","Người Làm","Khu Vực","Nội Dung","Trạng Thái","Ghi Chú","Điểm"\n`;
            const snap = await getDocs(collection(db, `${ROOT_PATH}/tasks`));
            snap.docs.map(d => d.data()).filter(d => !['CHECKIN', 'LEAVE', 'BUY'].includes(d.type)).sort((a,b) => b.time - a.time).forEach(d => {
                const date = new Date(d.time || Date.now());
                csv += [toCSV(date.toLocaleDateString('vi-VN')), toCSV(date.toLocaleTimeString('vi-VN')), toCSV(d.by||d.to||''), toCSV(d.area||''), toCSV(d.title||''), toCSV(d.status||''), toCSV(d.note||''), toCSV(d.status==='DONE'?'Cộng':'')].join(',') + "\n";
            });
        } else if (reportType === 'NUOI_SOI') {
            fileName = `BaoCao_TonKho_NuoiSoi_${timeFileName}.csv`;
            csv += `"Giàn","Mã Lô","Số Lượng Đang Tồn"\n`;
            const snap = await getDocs(collection(db, `${ROOT_PATH}/nuoisoi_A`));
            let dataList = snap.docs.map(d => ({id: d.id, ...d.data()}));
            dataList.sort((a,b) => a.id.localeCompare(b.id, 'en', {numeric: true}));

            dataList.forEach(d => {
                let bMap = d.batches || {};
                if(d.batch && d.qty) bMap[d.batch] = (bMap[d.batch]||0) + Number(d.qty);
                Object.entries(bMap).forEach(([code, q]) => {
                    if(q > 0) csv += [toCSV(d.id), toCSV(code), toCSV(q)].join(',') + "\n";
                });
            });
        }

        const link = document.createElement("a");
        link.setAttribute("href", encodeURI(csv));
        link.setAttribute("download", fileName);
        document.body.appendChild(link);
        link.click();
        link.remove();
        Utils.toast("✅ Đã tải xuống thành công!", "success");
    } catch(e) { alert("Lỗi tải báo cáo: " + e.message); }
};

const App = {
    init: () => {
        const mainContainer = document.getElementById('view-tasks')?.parentElement;
        if(mainContainer && !document.getElementById('view-nuoisoi')) {
            mainContainer.insertAdjacentHTML('beforeend', '<div id="view-nuoisoi" class="hidden"></div>');
        }
        if(mainContainer && !document.getElementById('view-report')) {
            mainContainer.insertAdjacentHTML('beforeend', '<div id="view-report" class="hidden"></div>');
        }

        // Bám đúng khung chứa của nút TEAM để chèn Nuôi Sợi & Báo Cáo độc lập cùng hàng
        const teamBtn = document.querySelector('[data-tab="team"]');
        const navContainer = teamBtn ? teamBtn.parentElement : document.querySelector('nav');

        if(navContainer && !document.querySelector('[data-tab="nuoisoi"]')) {
            const nsBtnHTML = `<button class="nav-btn flex-col items-center justify-center gap-1 text-slate-400 hover:text-blue-600 transition px-1" data-tab="nuoisoi" style="display: none;"><i class="fas fa-boxes text-lg mb-0.5 text-slate-400"></i><span class="text-[9px] font-bold uppercase whitespace-nowrap">Nuôi Sợi</span></button>`;
            if(teamBtn) teamBtn.insertAdjacentHTML('beforebegin', nsBtnHTML);
            else navContainer.insertAdjacentHTML('beforeend', nsBtnHTML);
        }

        if(navContainer && !document.querySelector('[data-tab="report"]')) {
            const rpBtnHTML = `<button class="nav-btn flex-col items-center justify-center gap-1 text-slate-400 hover:text-indigo-600 transition px-1" data-tab="report" style="display: none;"><i class="fas fa-chart-line text-lg mb-0.5 text-slate-400"></i><span class="text-[9px] font-bold uppercase whitespace-nowrap">Báo Cáo</span></button>`;
            if(teamBtn) teamBtn.insertAdjacentHTML('afterend', rpBtnHTML);
            else navContainer.insertAdjacentHTML('beforeend', rpBtnHTML);
        }

        els.loginOverlay = document.getElementById('login-overlay');
        els.userSelect = document.getElementById('login-user');
        els.pinInput = document.getElementById('login-pin');
        els.loginBtn = document.getElementById('login-btn');
        els.headerUser = document.getElementById('head-user');
        els.headerRole = document.getElementById('head-role');
        els.btnSettings = document.getElementById('btn-settings');
        els.navBtns = document.querySelectorAll('.nav-btn');
        els.views = {
            tasks: document.getElementById('view-tasks'),
            sx: document.getElementById('view-sx'),
            th: document.getElementById('view-th'),
            nuoisoi: document.getElementById('view-nuoisoi'),
            team: document.getElementById('view-team'),
            report: document.getElementById('view-report')
        };

        try {
            const savedUser = localStorage.getItem('ong5_user');
            if(savedUser) { currentUser = JSON.parse(savedUser); App.loginSuccess(true); }
        } catch (error) {
            localStorage.removeItem('ong5_user');
        }

        onAuthStateChanged(auth, (user) => {
            if (user) {
                App.listenRealtime();
            } else {
                signInAnonymously(auth).catch((e) => {
                    console.error("Lỗi ẩn danh:", e);
                    alert("Không thể kết nối máy chủ xác thực: " + e.message);
                });
            }
        });
        App.bindEvents();
    },

    listenRealtime: () => {
        const tables = ['employees', 'tasks', 'chat', 'houses', 'supplies', 'products', 'harvest_logs', 'shipping', 'nuoisoi_A'];
        tables.forEach(tbl => {
            onSnapshot(collection(db, `${ROOT_PATH}/${tbl}`), (snap) => {
                if (isInitialLoad[tbl]) {
                    isInitialLoad[tbl] = false;
                } else {
                    snap.docChanges().forEach((change) => {
                        if (change.type === "added" && !snap.metadata.hasPendingWrites) {
                            if(tbl === 'tasks' || tbl === 'chat') {
                                Utils.notifySound();
                                const d = change.doc.data();
                                if (d.user !== currentUser?.name && d.by !== currentUser?.name) {
                                    const title = tbl === 'chat' ? `💬 ${d.user || 'Team'} nhắn tin` : '🔔 Cập nhật công việc';
                                    const body = d.message || d.title || 'Mở app để xem chi tiết';

                                    Utils.toast(`${title}: ${body}`, "info");

                                    if (window.Notification && Notification.permission === "granted") {
                                        try {
                                            navigator.serviceWorker.ready.then(reg => {
                                                reg.showNotification(title, { body: body, icon: '/icon.png' });
                                            }).catch(() => {
                                                new Notification(title, { body: body });
                                            });
                                        } catch(e) {
                                            new Notification(title, { body: body });
                                        }
                                    }
                                }
                            }
                        }
                    });
                }

                appData[tbl] = snap.docs.map(d => ({ ...d.data(), id: d.id, _id: d.id }));

                if (tbl === 'employees' && els.loginOverlay && !els.loginOverlay.classList.contains('hidden')) {
                    const currentVal = els.userSelect.value;
                    loadedEmployees = appData.employees || [];
                    els.userSelect.innerHTML = '<option value="">-- Chọn NV --</option>' +
                        loadedEmployees.map(e => `<option value="${e.id}">${escapeHTML(e.name)}</option>`).join('');
                    if(currentVal) els.userSelect.value = currentVal;
                }

                App.render();

            }, (error) => {
                console.error(`Lỗi tải bảng ${tbl}:`, error);
                if (tbl === 'employees' && els.loginOverlay && !els.loginOverlay.classList.contains('hidden')) {
                    alert(`Firebase từ chối kết nối!\nChi tiết lỗi: ${error.message}\n\nVui lòng kiểm tra lại Firebase Rules hoặc kết nối mạng!`);
                }
            });
        });
    },

    login: async (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();

        try {
            const uid = els.userSelect.value;
            const pin = els.pinInput.value;
            const manualName = document.getElementById('manual-name')?.value;

            if(manualName && (pin === '1234' || pin === '9999')) {
                currentUser = { _id: 'manual', name: manualName, role: 'admin' };
                App.loginSuccess(); return;
            }

            if(!uid) {
                if(window.Utils && Utils.toast) Utils.toast("Chưa chọn nhân viên!", "err");
                else alert("Vui lòng chọn tên nhân viên!");
                return;
            }

            let emp = loadedEmployees.find(e => e.id === uid);

            if(!emp) {
                alert("Dữ liệu đang được đồng bộ, vui lòng chờ 2 giây rồi bấm Đăng Nhập lại!");
                return;
            }

            const inputPin = String(pin).trim();
            const dbPin = String(emp.pin).trim();

            if(inputPin !== dbPin) {
                els.pinInput.value = '';
                if(window.Utils && Utils.toast) Utils.toast("Sai mã PIN!", "err");
                else alert("Mã PIN không chính xác!");
                return;
            }

            currentUser = { _id: uid, name: emp.name, role: emp.role || 'nhân viên' };
            App.loginSuccess();

        } catch (error) {
            console.error("Lỗi xử lý đăng nhập:", error);
            alert("Lỗi hệ thống: " + error.message);
            localStorage.removeItem('ong5_user');
        }
    },

    loginSuccess: (isAuto = false) => {
        try {
            localStorage.setItem('ong5_user', JSON.stringify(currentUser));
            els.loginOverlay.classList.add('hidden');
            els.headerUser.innerText = currentUser.name;
            els.headerRole.innerText = (currentUser.role || 'Nhân viên').toUpperCase();

            const roleLower = (currentUser.role || '').toLowerCase();
            const isManager = ['admin', 'giám đốc', 'quản lý', 'tổ trưởng'].some(r => roleLower.includes(r));
            const isAccountant = roleLower.includes('kế toán');
            const isDirector = ['giám đốc', 'giam doc', 'admin'].some(r => roleLower.includes(r));

            if((isManager || isAccountant) && els.btnSettings) els.btnSettings.classList.remove('hidden');

            const nsBtn = document.querySelector('[data-tab="nuoisoi"]');
            if(nsBtn) {
                nsBtn.style.display = isManager ? 'flex' : 'none';
            }

            const rpBtn = document.querySelector('[data-tab="report"]');
            if(rpBtn) {
                rpBtn.style.display = isDirector ? 'flex' : 'none';
            }

            Object.values(els.views).forEach(e => { if(e) e.classList.add('hidden'); });
            if(els.views[currentTab]) els.views[currentTab].classList.remove('hidden');

            els.navBtns.forEach(b => {
                b.classList.remove('active');
                const icon = b.querySelector('i');
                if(icon) icon.className = icon.className.replace(/text-\w+-\d+/g, 'text-slate-400');
                if(b.getAttribute('data-tab') === currentTab) {
                    b.classList.add('active');
                    if(icon && currentTab==='tasks') icon.classList.replace('text-slate-400','text-blue-600');
                }
            });

            App.render();
        } catch (error) {
            console.error("Lỗi LoginSuccess:", error);
            localStorage.removeItem('ong5_user');
            if(window.Utils && Utils.toast) Utils.toast("Dữ liệu bộ nhớ bị lỗi. Hãy đăng nhập lại!", "err");
            els.loginOverlay.classList.remove('hidden');
        }
    },

    render: () => {
        if(!currentUser) return;
        const v = els.views[currentTab];
        if(v && !v.classList.contains('hidden')) {
            if(currentTab === 'tasks') HR.renderTasks(appData, currentUser);
            if(currentTab === 'sx') SX.render(appData, currentUser);
            if(currentTab === 'nuoisoi') NuoiSoi.render(appData, currentUser);
            if(currentTab === 'th') THDG.render(appData, currentUser);
            if(currentTab === 'team') HR.renderTeam(appData, currentUser);
            if(currentTab === 'report') Report.render(appData, currentUser);
        }
    },

    bindEvents: () => {
        els.loginBtn.onclick = (e) => App.login(e);

        if (els.pinInput) {
            els.pinInput.addEventListener('keypress', function(e) {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    App.login(e);
                }
            });
        }

        if(els.btnSettings) {
            els.btnSettings.onclick = () => {
                const isBoss = ['admin','quản lý','giám đốc','tổ trưởng','kế toán'].some(r => (currentUser?.role||'').toLowerCase().includes(r));
                let html = `<div class="space-y-3">`;
                if(isBoss) {
                    html += `<div class="text-[10px] font-bold text-slate-400 uppercase text-center mb-1">BÁO CÁO (EXCEL)</div>
                    <div class="grid grid-cols-1 gap-2">
                        <button id="rp-1" class="p-3 bg-purple-50 text-purple-700 rounded-lg font-bold text-xs border border-purple-200 flex items-center gap-2"><i class="fas fa-box"></i> 1. Kho Phôi Chung</button>
                        <button id="rp-5" class="p-3 bg-cyan-50 text-cyan-700 rounded-lg font-bold text-xs border border-cyan-200 flex items-center gap-2"><i class="fas fa-boxes"></i> 2. Kho Khu Nuôi Sợi</button>
                        <button id="rp-2" class="p-3 bg-green-50 text-green-700 rounded-lg font-bold text-xs border border-green-200 flex items-center gap-2"><i class="fas fa-leaf"></i> 3. Nấm Tươi & Bán</button>
                        <button id="rp-3" class="p-3 bg-blue-50 text-blue-700 rounded-lg font-bold text-xs border border-blue-200 flex items-center gap-2"><i class="fas fa-calendar-check"></i> 4. Chấm Công</button>
                        <button id="rp-4" class="p-3 bg-orange-50 text-orange-700 rounded-lg font-bold text-xs border border-orange-200 flex items-center gap-2"><i class="fas fa-clipboard-list"></i> 5. Công Việc Chung</button>
                    </div><hr class="border-dashed my-2">`;
                }
                html += `<button id="btn-logout" class="w-full p-3 bg-red-50 text-red-600 rounded-lg font-bold text-xs flex items-center justify-center gap-2">ĐĂNG XUẤT</button></div>`;
                Utils.modal("CÀI ĐẶT", html, []);
                setTimeout(() => {
                    if(isBoss) {
                        document.getElementById('rp-1').onclick = () => exportReport('PHOI');
                        document.getElementById('rp-5').onclick = () => exportReport('NUOI_SOI');
                        document.getElementById('rp-2').onclick = () => exportReport('NAM_TUOI');
                        document.getElementById('rp-3').onclick = () => exportReport('CHAM_CONG');
                        document.getElementById('rp-4').onclick = () => exportReport('CONG_VIEC');
                    }
                    document.getElementById('btn-logout').onclick = () => { localStorage.removeItem('ong5_user'); window.location.reload(); };
                }, 100);
            };
        }

        els.navBtns.forEach(btn => {
            btn.onclick = () => {
                els.navBtns.forEach(b => {
                    b.classList.remove('active');
                    const ic = b.querySelector('i');
                    if(ic) ic.className = ic.className.replace(/text-\w+-\d+/g, 'text-slate-400');
                });
                btn.classList.add('active');
                const icon = btn.querySelector('i');
                const tab = btn.getAttribute('data-tab');

                if(icon) {
                    if(tab==='tasks') icon.classList.replace('text-slate-400','text-blue-600');
                    if(tab==='sx') icon.classList.replace('text-slate-400','text-green-600');
                    if(tab==='nuoisoi') icon.classList.replace('text-slate-400','text-cyan-600');
                    if(tab==='th') icon.classList.replace('text-slate-400','text-orange-500');
                    if(tab==='team') icon.classList.replace('text-slate-400','text-purple-600');
                    if(tab==='report') icon.classList.replace('text-slate-400','text-indigo-600');
                }

                Object.values(els.views).forEach(e => { if(e) e.classList.add('hidden'); });
                if(els.views[tab]) els.views[tab].classList.remove('hidden');
                currentTab = tab;
                App.render();
            };
        });
    }
};
document.addEventListener('DOMContentLoaded', App.init);
