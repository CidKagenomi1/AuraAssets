/**
 * SettingsPage.js - Comprehensive Full-Page Game & Account Management
 * Replaces modal popup with an intuitive, modern, responsive full-page settings terminal.
 * Directly bound 1:1 to User Account and synchronized with authoritative Supabase database.
 */

import gameState from '../../core/GameState.js';
import roleManager, { ROLES } from '../../core/RoleManager.js';
import ui from '../UIManager.js';
import { Icons } from '../Icons.js';
import { supabase } from '../../core/SupabaseClient.js';

const SettingsIcons = {
    save: (size = 15) => Icons.svg('<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>', size, 'currentColor', 2.2),
    edit: (size = 14) => Icons.svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>', size, 'currentColor', 2.2),
    key: (size = 14) => Icons.svg('<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>', size, 'currentColor', 2),
    compass: (size = 16) => Icons.svg('<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>', size, 'currentColor', 2),
    upload: (size = 15) => Icons.svg('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>', size, 'currentColor', 2.2),
    logout: (size = 15) => Icons.svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>', size, 'currentColor', 2.2),
    trash: (size = 15) => Icons.svg('<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>', size, 'currentColor', 2.2),
    volumeOn: (size = 16) => Icons.svg('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>', size, 'currentColor', 2)
};

class SettingsPage {
    renderSwitch(id, checked) {
        return `
            <label class="settings-switch">
                <input type="checkbox" id="${id}" ${checked ? 'checked' : ''}>
                <span class="settings-switch-slider">
                    <span class="settings-switch-knob"></span>
                </span>
            </label>
        `;
    }

    render(containerEl) {
        if (!containerEl) return;

        const role = roleManager.getRoleData();
        const allRoles = roleManager.getAllRoles();

        const accounts = gameState.getAccounts() || {};
        const lowerUser = (gameState.currentUser || '').toLowerCase();
        const activeAcc = accounts[lowerUser] || {};
        const currentAvatar = activeAcc.avatar || '👤';

        const hideBalance = gameState.get('settings.hideBalance') === true;
        const soundEnabled = gameState.get('settings.soundEnabled') !== false;
        const toastNotifications = gameState.get('settings.toastNotifications') !== false;
        const defaultTimeframe = gameState.get('settings.defaultTimeframe') || '1d';
        const smoothChart = gameState.get('settings.smoothChart') !== false;

        // Render role cards
        const roleCardsHTML = allRoles.map(r => {
            const isActive = role?.id === r.id;
            return `
                <div class="settings-role-card ${isActive ? 'active' : ''}" data-role="${r.id}" style="--role-accent: ${r.color};">
                    ${isActive ? `
                        <div class="settings-role-badge">
                            ${Icons.checkCircle(12, r.color)} AKTIF
                        </div>
                    ` : ''}
                    <div class="settings-role-body">
                        <div class="settings-role-head">
                            <span class="settings-role-icon">${r.icon}</span>
                            <div>
                                <div class="settings-role-title">${r.label}</div>
                                <div class="settings-role-capital" style="color: ${r.color};">
                                    Modal Awal: $ ${r.minStartingBalance.toLocaleString()} – $ ${r.maxStartingBalance.toLocaleString()}
                                </div>
                            </div>
                        </div>
                        <p class="settings-role-desc">${r.desc}</p>
                    </div>
                    <div class="settings-role-strategy">
                        <span class="settings-role-strategy-icon">${SettingsIcons.compass(13)}</span>
                        <span><strong>Strategi:</strong> ${r.strategy}</span>
                    </div>
                </div>
            `;
        }).join('');

        containerEl.innerHTML = `
            <div class="settings-page-wrapper">
                
                <!-- Page Top Navigation Header -->
                <header class="settings-page-header">
                    <div class="settings-header-left">
                        <button id="btn-settings-back" class="btn btn-secondary settings-back-btn">
                            ${Icons.arrowLeft(16, 'currentColor')}
                            <span>Beranda</span>
                        </button>
                        <div class="settings-title-block">
                            <h1 class="settings-page-title">
                                <span class="settings-title-icon">${Icons.settings(20, 'var(--accent-primary)')}</span>
                                Pengaturan Terminal &amp; Akun
                            </h1>
                            <p class="settings-page-subtitle">
                                Kelola identitas akun, profil risiko investor, preferensi grafik, audio, dan cadangan data.
                            </p>
                        </div>
                    </div>
                    <div class="settings-header-actions">
                        <button id="btn-settings-save" class="btn btn-primary settings-save-btn">
                            ${SettingsIcons.save(15)}
                            <span>SIMPAN PROGRES</span>
                        </button>
                    </div>
                </header>

                <!-- Section 1: Hero Akun & Profil Terpadu -->
                <section class="settings-hero-card">
                    <div class="settings-avatar-wrap">
                        <div id="settings-avatar-display" class="settings-avatar-display" title="Klik untuk ganti avatar">${currentAvatar}</div>
                        <button type="button" id="btn-quick-avatar" class="settings-avatar-edit-btn" title="Ganti Avatar" aria-label="Ganti Avatar">
                            ${SettingsIcons.edit(12)}
                        </button>
                    </div>

                    <div class="settings-identity-col">
                        <div class="settings-identity-row">
                            <span class="settings-username">${gameState.currentUser || 'Tamu'}</span>
                            <span class="settings-status-pill is-verified">
                                ${Icons.checkCircle(11, '#10b981')} Terverifikasi
                            </span>
                            <span class="settings-status-pill is-cloud">
                                ${Icons.globe(11, '#818cf8')} Cloud Sync Ready
                            </span>
                        </div>
                        <div class="settings-active-role-line">
                            <span>${role?.icon || '💼'}</span>
                            <span>Profil Risiko:</span>
                            <strong>${role?.label || 'Investor Pasif'}</strong>
                        </div>
                        <div class="settings-sync-meta">
                            <span>${Icons.globe(12, 'var(--text-muted)')} Sinkronisasi: <strong>Supabase Authoritative DB</strong></span>
                            <span>${Icons.box(12, 'var(--text-muted)')} Penyimpanan: <strong>Local &amp; Cloud Sync</strong></span>
                        </div>
                    </div>

                    <div class="settings-account-actions">
                        <button type="button" class="btn btn-secondary btn-sm settings-action-btn" id="btn-change-avatar">
                            ${Icons.camera(14)} <span>Ganti Avatar</span>
                        </button>
                        <button type="button" class="btn btn-secondary btn-sm settings-action-btn" id="btn-change-username">
                            ${SettingsIcons.edit(14)} <span>Ganti Nama Akun</span>
                        </button>
                        <button type="button" class="btn btn-secondary btn-sm settings-action-btn" id="btn-change-password">
                            ${SettingsIcons.key(14)} <span>Ganti Sandi Akun</span>
                        </button>
                    </div>
                </section>

                <!-- Section 2: Profil Risiko Investor -->
                <section class="settings-section-card">
                    <div class="settings-section-head">
                        <div class="settings-section-title-wrap">
                            <div class="settings-section-icon">${SettingsIcons.compass(18)}</div>
                            <div>
                                <h2 class="settings-section-title">Profil Risiko &amp; Karakteristik Investor</h2>
                                <p class="settings-section-desc">
                                    Profil aktif: <strong style="color: ${role.color};">${role.icon} ${role.label}</strong> &mdash; klik kartu untuk berganti profil secara instan.
                                </p>
                            </div>
                        </div>
                        <button type="button" id="btn-retake-assessment" class="btn btn-secondary btn-sm settings-retake-btn">
                            ${Icons.refresh(13)} <span>Ulangi Asesmen</span>
                        </button>
                    </div>

                    <div class="settings-role-grid">
                        ${roleCardsHTML}
                    </div>
                </section>

                <!-- Section 3: Preferensi Tampilan, Privasi & Grafik -->
                <section class="settings-section-card">
                    <div class="settings-section-head is-compact">
                        <div class="settings-section-title-wrap">
                            <div class="settings-section-icon">${Icons.barChart(18)}</div>
                            <div>
                                <h2 class="settings-section-title">Preferensi Tampilan, Privasi &amp; Grafik</h2>
                                <p class="settings-section-desc">Atur privasi nominal saldo dan perilaku default grafik beranda.</p>
                            </div>
                        </div>
                    </div>

                    <div class="settings-rows-list">
                        <div class="settings-row">
                            <div class="settings-row-info">
                                <div class="settings-row-title">
                                    ${Icons.eyeOff(15, 'var(--accent-primary)')}
                                    <span>Sembunyikan Nilai Saldo Kas (Privacy Mode)</span>
                                </div>
                                <p class="settings-row-desc">
                                    Sensor angka saldo pada kartu kas utama (* * * * * * *) untuk keamanan privasi saat layar dilihat orang lain.
                                </p>
                            </div>
                            ${this.renderSwitch('settings-toggle-hide-balance', hideBalance)}
                        </div>

                        <div class="settings-row is-wrap">
                            <div class="settings-row-info">
                                <div class="settings-row-title">
                                    ${Icons.chart(15, 'var(--accent-primary)')}
                                    <span>Rentang Waktu Default Grafik Beranda</span>
                                </div>
                                <p class="settings-row-desc">
                                    Pilih rentang waktu yang langsung aktif saat membuka grafik kekayaan bersih di Beranda.
                                </p>
                            </div>
                            <div class="settings-tf-group" role="group" aria-label="Pilih Rentang Waktu Default">
                                ${['1d', '1w', '1m', 'ytd', '1y', 'all'].map(tf => {
                                    const isSel = (defaultTimeframe.toLowerCase() === tf);
                                    return `
                                        <button type="button" class="btn-timeframe-opt ${isSel ? 'active' : ''}" data-tf="${tf}">
                                            ${tf.toUpperCase()}
                                        </button>
                                    `;
                                }).join('')}
                            </div>
                        </div>

                        <div class="settings-row">
                            <div class="settings-row-info">
                                <div class="settings-row-title">
                                    ${Icons.activity(15, 'var(--accent-primary)')}
                                    <span>Animasi Pergerakan Grafik &amp; Tick Halus</span>
                                </div>
                                <p class="settings-row-desc">
                                    Aktifkan transisi kurva halus saat harga bergerak dan interval waktu berganti.
                                </p>
                            </div>
                            ${this.renderSwitch('settings-toggle-smooth-chart', smoothChart)}
                        </div>
                    </div>
                </section>

                <!-- Section 4: Preferensi Audio & Notifikasi -->
                <section class="settings-section-card">
                    <div class="settings-section-head is-compact">
                        <div class="settings-section-title-wrap">
                            <div class="settings-section-icon">${Icons.bell(18)}</div>
                            <div>
                                <h2 class="settings-section-title">Preferensi Audio &amp; Notifikasi</h2>
                                <p class="settings-section-desc">Sesuaikan efek suara synthesizer dan banner notifikasi transaksi.</p>
                            </div>
                        </div>
                    </div>

                    <div class="settings-rows-list">
                        <div class="settings-row">
                            <div class="settings-row-info">
                                <div class="settings-row-title">
                                    ${SettingsIcons.volumeOn(15)}
                                    <span>Efek Suara Antarmuka &amp; Trading (Audio SFX)</span>
                                </div>
                                <p class="settings-row-desc">
                                    Bunyikan efek audio synthesizer saat navigasi, eksekusi order, dan notifikasi sistem.
                                </p>
                            </div>
                            ${this.renderSwitch('settings-toggle-sound', soundEnabled)}
                        </div>

                        <div class="settings-row">
                            <div class="settings-row-info">
                                <div class="settings-row-title">
                                    ${Icons.megaphone(15, 'var(--accent-primary)')}
                                    <span>Pop-up Notifikasi &amp; Peringatan Transaksi (Toast)</span>
                                </div>
                                <p class="settings-row-desc">
                                    Tampilkan banner ringkas di sudut layar saat menerima transfer, dividen, atau berita bursa.
                                </p>
                            </div>
                            ${this.renderSwitch('settings-toggle-toasts', toastNotifications)}
                        </div>
                    </div>
                </section>

                <!-- Section 5: Cadangan & Pemulihan Data Akun -->
                <section class="settings-section-card">
                    <div class="settings-section-head is-compact">
                        <div class="settings-section-title-wrap">
                            <div class="settings-section-icon">${Icons.box(18)}</div>
                            <div>
                                <h2 class="settings-section-title">Cadangan &amp; Pemulihan Data Akun</h2>
                                <p class="settings-section-desc">
                                    Unduh seluruh progres permainan ke file JSON atau pulihkan dari cadangan sebelumnya.
                                </p>
                            </div>
                        </div>
                    </div>

                    <div class="settings-data-grid">
                        <button type="button" class="btn btn-secondary settings-data-btn" id="btn-export-save">
                            <span class="settings-data-btn-icon is-export">${Icons.download(18)}</span>
                            <span class="settings-data-btn-text">
                                <strong>Ekspor Cadangan (.JSON)</strong>
                                <small>Simpan salinan lokal progres akun saat ini</small>
                            </span>
                        </button>

                        <button type="button" class="btn btn-secondary settings-data-btn" id="btn-import-save-trigger">
                            <span class="settings-data-btn-icon is-import">${SettingsIcons.upload(18)}</span>
                            <span class="settings-data-btn-text">
                                <strong>Impor Data Cadangan (.JSON)</strong>
                                <small>Pulihkan akun dari file cadangan tersimpan</small>
                            </span>
                        </button>
                        <input type="file" id="input-import-save" accept=".json" style="display: none;" />
                    </div>
                </section>

                <!-- Section 6: Zona Keamanan & Sesi -->
                <section class="settings-section-card settings-danger-card">
                    <div class="settings-section-head is-compact">
                        <div class="settings-section-title-wrap">
                            <div class="settings-section-icon is-danger">${Icons.shieldAlert(18, '#ef4444')}</div>
                            <div>
                                <h2 class="settings-section-title is-danger">Zona Keamanan &amp; Sesi Akun</h2>
                                <p class="settings-section-desc">
                                    Aksi berikut memengaruhi sesi login atau mengatur ulang seluruh progres akun ini.
                                </p>
                            </div>
                        </div>
                    </div>

                    <div class="settings-danger-actions">
                        <button type="button" class="btn btn-secondary settings-danger-btn" id="btn-settings-logout">
                            ${SettingsIcons.logout(16)}
                            <span>Keluar dari Akun (Logout)</span>
                        </button>
                        <button type="button" class="btn btn-danger settings-danger-btn" id="btn-settings-reset">
                            ${SettingsIcons.trash(16)}
                            <span>Reset Progres Akun Ini</span>
                        </button>
                    </div>
                </section>

            </div>
        `;

        this.bindEvents(containerEl);
    }

    bindEvents(containerEl) {
        if (!containerEl) return;

        const lowerUser = (gameState.currentUser || '').toLowerCase();

        // 1. Back button -> Return to home view
        document.getElementById('btn-settings-back')?.addEventListener('click', () => {
            import('./ViewManager.js').then(m => m.default.switchView('home'));
        });

        // 2. Save Progress Button
        document.getElementById('btn-settings-save')?.addEventListener('click', (e) => {
            const success = gameState.save();
            if (success) {
                ui.success(`Progres akun @${gameState.currentUser || 'Pemain'} berhasil disimpan!`, 'Sukses Menyimpan');
                try {
                    import('../Animations.js').then(anim => {
                        anim.createFloatingText(e.target, 'DISIMPAN!', '#10b981');
                    });
                } catch (err) {}
            } else {
                ui.error('Data baru saja disimpan atau memori browser sedang sibuk.', 'Info');
            }
        });

        // 3. Change Account Avatar
        const handleAvatarChange = () => {
            const avatars = ['👤', '💼', '🦁', '🦅', '🦊', '🐉', '🚀', '💡', '🛡️', '👑', '💎', '📈', '🏎️', '🤖'];
            const accounts = gameState.getAccounts();
            const currentAvatar = accounts[lowerUser]?.avatar || '👤';
            const nextIdx = (avatars.indexOf(currentAvatar) + 1) % avatars.length;
            const newAvatar = avatars[nextIdx];

            gameState.changeAccountAvatar(newAvatar);
            ui.success(`Avatar akun berhasil diubah ke ${newAvatar}!`, 'Sukses');
            this.render(containerEl);
        };
        document.getElementById('btn-change-avatar')?.addEventListener('click', handleAvatarChange);
        document.getElementById('btn-quick-avatar')?.addEventListener('click', handleAvatarChange);
        document.getElementById('settings-avatar-display')?.addEventListener('click', handleAvatarChange);

        // 4. Change Account Username
        document.getElementById('btn-change-username')?.addEventListener('click', () => {
            if (!gameState.currentUser) return;
            const newName = prompt('Masukkan nama akun baru Anda:', gameState.currentUser);
            if (newName === null) return;
            if (!newName.trim()) {
                ui.error('Nama akun tidak boleh kosong!');
                return;
            }
            try {
                gameState.changeAccountUsername(newName);
                ui.success('Nama akun berhasil diubah!', 'Sukses');
                setTimeout(() => location.reload(), 1000);
            } catch (err) {
                ui.error(err.message);
            }
        });

        // 5. Change Account Password
        document.getElementById('btn-change-password')?.addEventListener('click', () => {
            if (!gameState.currentUser) return;
            const newPass = prompt('Masukkan password baru Anda (minimal 4 karakter):');
            if (newPass === null) return;
            if (!newPass.trim() || newPass.length < 4) {
                ui.error('Password minimal 4 karakter!');
                return;
            }
            try {
                gameState.changeAccountPassword(newPass);
                ui.success('Password akun berhasil diperbarui!', 'Sukses');
            } catch (err) {
                ui.error(err.message);
            }
        });

        // 6. Role card selection
        containerEl.querySelectorAll('.settings-role-card[data-role]').forEach(card => {
            card.addEventListener('click', async () => {
                const newRole = card.dataset.role;
                if (newRole === roleManager.getRole()) return;
                const targetData = roleManager.getRoleData(newRole);
                const confirmed = await ui.confirm({
                    title: `Ubah ke ${targetData?.label}?`,
                    message: `Profil risiko akun Anda akan diubah ke ${targetData?.label}. Portofolio dan saldo yang sudah dimiliki tetap aman.`,
                    confirmText: 'Ya, Ubah Profil',
                    danger: false
                });
                if (confirmed) {
                    roleManager.setRole(newRole);
                    roleManager.applyVisibility();
                    ui.success(`Profil Risiko aktif: ${targetData?.label}`);
                    this.render(containerEl);
                }
            });
        });

        // 7. Retake Assessment Questionnaire
        document.getElementById('btn-retake-assessment')?.addEventListener('click', () => {
            if (window.game?.showRiskAssessment) {
                new Promise(resolve => {
                    window.game.showRiskAssessment(resolve, 0, []);
                }).then(() => {
                    this.render(containerEl);
                });
            } else {
                ui.info('Buka asesmen profil risiko dari menu beranda.');
            }
        });

        // 8. Toggle Hide Balance
        const hideBalanceChk = document.getElementById('settings-toggle-hide-balance');
        hideBalanceChk?.addEventListener('change', (e) => {
            const checked = e.target.checked;
            gameState.set('settings.hideBalance', checked);
            ui.success(checked ? 'Saldo Disembunyikan' : 'Saldo Ditampilkan');
            import('../HomeScreen.js').then(m => m.default.updateBalanceCard());
        });

        // 9. Timeframe Switchers
        containerEl.querySelectorAll('.btn-timeframe-opt').forEach(btn => {
            btn.addEventListener('click', () => {
                const tf = btn.dataset.tf;
                gameState.set('settings.defaultTimeframe', tf);
                containerEl.querySelectorAll('.btn-timeframe-opt').forEach(b => {
                    b.classList.toggle('active', b.dataset.tf === tf);
                });
                ui.success(`Rentang waktu default diatur ke ${tf.toUpperCase()}`);
            });
        });

        // 10. Toggle Smooth Chart
        const smoothChartChk = document.getElementById('settings-toggle-smooth-chart');
        smoothChartChk?.addEventListener('change', (e) => {
            const checked = e.target.checked;
            gameState.set('settings.smoothChart', checked);
            ui.success(checked ? 'Animasi grafik diaktifkan' : 'Animasi grafik dinonaktifkan');
        });

        // 11. Toggle Sound SFX
        const soundChk = document.getElementById('settings-toggle-sound');
        soundChk?.addEventListener('change', (e) => {
            const checked = e.target.checked;
            gameState.set('settings.soundEnabled', checked);
            ui.success(checked ? 'Efek Suara Diaktifkan' : 'Efek Suara Disenyapkan');
        });

        // 12. Toggle In-game Toasts
        const toastChk = document.getElementById('settings-toggle-toasts');
        toastChk?.addEventListener('change', (e) => {
            const checked = e.target.checked;
            gameState.set('settings.toastNotifications', checked);
            ui.success(checked ? 'Notifikasi Pop-up Diaktifkan' : 'Notifikasi Pop-up Disenyapkan');
        });

        // 13. Export Save Data JSON
        document.getElementById('btn-export-save')?.addEventListener('click', () => {
            try {
                const stateData = gameState.state;
                const blob = new Blob([JSON.stringify(stateData, null, 2)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                const dateStr = new Date().toISOString().split('T')[0];
                a.href = url;
                a.download = `AuraAssets_Save_${gameState.currentUser || 'Pemain'}_${dateStr}.json`;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                ui.success('File cadangan data berhasil diunduh!', 'Ekspor Berhasil');
            } catch (err) {
                ui.error('Gagal mengekspor data: ' + err.message);
            }
        });

        // 14. Import Save Data JSON
        const importInput = document.getElementById('input-import-save');
        document.getElementById('btn-import-save-trigger')?.addEventListener('click', () => {
            importInput?.click();
        });
        importInput?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = async (evt) => {
                try {
                    const parsed = JSON.parse(evt.target.result);
                    if (!parsed || typeof parsed !== 'object' || !parsed.player) {
                        throw new Error('Format file cadangan tidak valid!');
                    }
                    const confirmed = await ui.confirm({
                        title: 'Pulihkan Data Cadangan?',
                        message: 'Data permainan saat ini akan digantikan dengan data dari file cadangan yang Anda unggah.',
                        confirmText: 'Ya, Pulihkan Data',
                        danger: true
                    });
                    if (confirmed) {
                        gameState.state = gameState.mergeState(gameState.getDefaultState(), parsed);
                        gameState.save();
                        ui.success('Data berhasil dipulihkan! Memuat ulang...', 'Impor Berhasil');
                        setTimeout(() => location.reload(), 1200);
                    }
                } catch (err) {
                    ui.error('Gagal memulihkan file: ' + err.message);
                }
            };
            reader.readAsText(file);
        });

        // 15. Logout Button
        document.getElementById('btn-settings-logout')?.addEventListener('click', () => {
            gameState.logout();
        });

        // 16. Reset Account Progress Button
        document.getElementById('btn-settings-reset')?.addEventListener('click', () => {
            const userName = gameState.currentUser || 'Pemain';
            if (confirm(`Yakin ingin mereset progress akun "${userName}"? Seluruh modal kas, saham, dan portofolio akun ini akan dikembalikan ke kondisi awal!`)) {
                gameState.reset();
                location.reload();
            }
        });
    }
}

export const settingsPage = new SettingsPage();
export default settingsPage;
