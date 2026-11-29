/**
 * TransferManager.js - Peer-to-Peer Transfer & Community Donation Box System
 * Handles P2P targeted transfers between players and Community Donation Grants
 * with real-time Supabase Cloud Realtime broadcast and local offline persistence.
 */

import gameState from '../core/GameState.js';
import financeManager from './FinanceManager.js';
import ui from '../ui/UIManager.js';
import {
    supabase,
    isCloudConfigured,
    ensureCloudAuthSession,
    getCloudAccounts
} from '../core/SupabaseClient.js';
import { createFloatingText } from '../ui/Animations.js';
import { escapeHtml } from '../core/SecurityUtils.js';

class TransferManager {
    constructor() {
        this.channel = null;
        this.isListening = false;
        this.currentUserId = null;
        this._authListenerBound = false;
    }

    init() {
        this.initRealtime();
        this.refreshCloudSessionAndInbox();

        if (!this._authListenerBound) {
            this._authListenerBound = true;
            gameState.on('login', () => {
                this.refreshCloudSessionAndInbox();
            });
        }
    }

    async refreshCloudSessionAndInbox() {
        if (isCloudConfigured && supabase && gameState.currentUser) {
            try {
                const lower = gameState.currentUser.toLowerCase();
                const acc = gameState.getAccounts()?.[lower];
                const { user } = await ensureCloudAuthSession(gameState.currentUser, acc?.password || '');
                this.currentUserId = user?.id || null;
            } catch (e) {}
        }
        await this.checkPendingInbox();
    }

    /**
     * Format Supabase/Postgres RPC error messages into user-friendly Indonesian messages
     */
    _formatRpcError(err) {
        const raw = String(err?.message || err || 'Terjadi kesalahan pada server transfer.');
        if (raw.includes('Could not find the function') || raw.includes('does not exist')) {
            return 'Fungsi transfer di database Supabase belum terpasang. Jalankan migrasi 010_atomic_p2p_transfers.sql di Supabase SQL Editor terlebih dahulu.';
        }
        const prefixes = [
            'AUTH_REQUIRED:',
            'INVALID_RECIPIENT:',
            'INVALID_AMOUNT:',
            'SENDER_NOT_SYNCED:',
            'RECIPIENT_NOT_FOUND:',
            'SELF_TRANSFER:',
            'INSUFFICIENT_BALANCE:',
            'TRANSFER_NOT_FOUND:'
        ];
        for (const p of prefixes) {
            const idx = raw.indexOf(p);
            if (idx !== -1) {
                return raw.slice(idx + p.length).trim();
            }
        }
        return raw;
    }

    /**
     * Verify online status, active Supabase Auth session, and force-sync latest balance to cloud.
     */
    async _ensureReadyForCloudAction() {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('Anda sedang offline! Sambungkan koneksi internet untuk melanjutkan transaksi.');
        }
        if (!isCloudConfigured || !supabase) {
            throw new Error('Koneksi cloud Supabase belum dikonfigurasi.');
        }

        const lower = (gameState.currentUser || '').toLowerCase();
        const acc = gameState.getAccounts()?.[lower];
        const sessionRes = await ensureCloudAuthSession(gameState.currentUser || '', acc?.password || '');
        if (sessionRes.error || !sessionRes.user) {
            throw sessionRes.error || new Error('Sesi login cloud tidak aktif. Silakan logout lalu login ulang.');
        }
        this.currentUserId = sessionRes.user.id;

        const syncRes = await gameState.forceSave(true);
        if (!syncRes.cloud) {
            throw syncRes.error || new Error('Gagal menyinkronkan profil Anda ke cloud sebelum transaksi.');
        }

        return sessionRes.user;
    }

    /**
     * Format investor role slug into a human-friendly badge label
     */
    _formatRoleLabel(role) {
        const key = String(role || '').toLowerCase();
        const labels = {
            conservative: '🛡️ Konservatif',
            moderate: '⚖️ Moderat',
            aggressive: '🚀 Agresif',
            speculator: '⚡ Spekulan',
            pebisnis: '🏢 Pebisnis',
            karyawan: '👔 Karyawan'
        };
        return labels[key] || '💼 Investor';
    }

    /**
     * Search valid recipient players in cloud database (or local accounts when offline)
     */
    async findRecipients(query = '', limit = 100) {
        const cleanQuery = String(query || '').trim().replace(/^@+/, '');
        const qLower = cleanQuery.toLowerCase();

        const selfNames = new Set(
            [
                this.getCurrentUsername(),
                gameState.currentUser,
                gameState.get('player.name')
            ]
                .filter(Boolean)
                .map(n => String(n).trim().replace(/^@+/, '').toLowerCase())
        );

        const isSelf = (item) => {
            if (!item) return true;
            if (this.currentUserId && item.player_id && item.player_id === this.currentUserId) {
                return true;
            }
            const u = String(item.username || '').trim().toLowerCase();
            const d = String(item.display_name || '').trim().toLowerCase();
            return (u && selfNames.has(u)) || (d && selfNames.has(d));
        };

        const sortAndFilter = (items) => {
            const deduped = new Map();
            for (const raw of items) {
                if (!raw || isSelf(raw)) continue;
                const uKey = String(raw.username || raw.display_name || '').trim().toLowerCase();
                if (!uKey) continue;
                const existing = deduped.get(uKey);
                if (!existing) {
                    deduped.set(uKey, {
                        player_id: raw.player_id || null,
                        username: raw.username || raw.display_name,
                        display_name: raw.display_name || raw.username,
                        role: raw.role || 'investor'
                    });
                } else if (!existing.player_id && raw.player_id) {
                    existing.player_id = raw.player_id;
                    if (raw.display_name) existing.display_name = raw.display_name;
                    if (raw.role) existing.role = raw.role;
                }
            }

            const filtered = Array.from(deduped.values()).filter(item => {
                if (!qLower) return true;
                const u = item.username.toLowerCase();
                const d = (item.display_name || '').toLowerCase();
                return u.includes(qLower) || d.includes(qLower);
            });

            filtered.sort((a, b) => {
                if (qLower) {
                    const au = a.username.toLowerCase();
                    const ad = (a.display_name || '').toLowerCase();
                    const bu = b.username.toLowerCase();
                    const bd = (b.display_name || '').toLowerCase();

                    const aExact = au === qLower || ad === qLower ? 0 : 1;
                    const bExact = bu === qLower || bd === qLower ? 0 : 1;
                    if (aExact !== bExact) return aExact - bExact;

                    const aPrefix = au.startsWith(qLower) || ad.startsWith(qLower) ? 0 : 1;
                    const bPrefix = bu.startsWith(qLower) || bd.startsWith(qLower) ? 0 : 1;
                    if (aPrefix !== bPrefix) return aPrefix - bPrefix;
                }
                return (a.display_name || a.username).localeCompare(b.display_name || b.username, 'id');
            });

            return filtered.slice(0, limit);
        };

        if (!isCloudConfigured || !supabase) {
            try {
                const localAccs = Object.values(gameState.getAccounts() || {}).map(acc => ({
                    player_id: null,
                    username: acc.username,
                    display_name: acc.username,
                    role: 'investor'
                }));
                return sortAndFilter(localAccs);
            } catch (e) {
                return [];
            }
        }

        if (!this.currentUserId && gameState.currentUser) {
            try {
                const lower = gameState.currentUser.toLowerCase();
                const acc = gameState.getAccounts()?.[lower];
                const { user } = await ensureCloudAuthSession(gameState.currentUser, acc?.password || '');
                if (user?.id) this.currentUserId = user.id;
            } catch (e) {}
        }

        const [rpcRes, boardRes] = await Promise.allSettled([
            supabase.rpc('find_transfer_recipients', { p_query: cleanQuery }),
            getCloudAccounts(limit)
        ]);

        const combined = [];
        if (rpcRes.status === 'fulfilled' && !rpcRes.value?.error && Array.isArray(rpcRes.value?.data)) {
            combined.push(...rpcRes.value.data);
        }
        if (boardRes.status === 'fulfilled' && Array.isArray(boardRes.value)) {
            combined.push(...boardRes.value);
        }

        return sortAndFilter(combined);
    }

    /**
     * Initialize Supabase Realtime Broadcast & Database Sync Channel for transfers & community grants
     */
    initRealtime() {
        if (this.isListening || !supabase) return;

        try {
            this.channel = supabase.channel('aura_transfers_and_grants', {
                config: {
                    broadcast: { self: false } // don't receive our own broadcast
                }
            });

            this.channel
                .on('broadcast', { event: 'player_transfer' }, ({ payload }) => {
                    this.handleIncomingTransfer(payload);
                })
                .on('broadcast', { event: 'community_grant' }, ({ payload }) => {
                    this.handleIncomingCommunityGrant(payload);
                })
                .on('broadcast', { event: 'whale_trade' }, ({ payload }) => {
                    this.handleIncomingWhaleTrade(payload);
                })
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'player_transfers' }, (payload) => {
                    if (payload?.new && !payload.new.claimed) {
                        const data = payload.new;
                        this.handleIncomingTransfer({
                            id: data.id,
                            from: data.from_user,
                            to: data.to_user,
                            from_player_id: data.from_player_id,
                            to_player_id: data.to_player_id,
                            amount: Number(data.amount),
                            adminFee: Number(data.admin_fee || 0),
                            totalDeduction: Number(data.total_deduction || data.amount),
                            note: data.note || '',
                            gameDate: data.game_date,
                            claimed: Boolean(data.claimed)
                        });
                    }
                })
                .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'player_transfers' }, (payload) => {
                    const data = payload?.new;
                    if (data?.id && data.claimed) {
                        this._markLocalNotificationClaimed(data.id, data.claimed_at);
                    }
                })
                .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'community_donations' }, (payload) => {
                    if (payload?.new) {
                        const data = payload.new;
                        this.handleIncomingCommunityGrant({
                            id: data.id,
                            donor: data.donor,
                            totalAmount: Number(data.total_amount),
                            perPlayerGrant: Number(data.per_player_grant),
                            note: data.note || '',
                            gameDate: data.game_date
                        });
                    }
                })
                .subscribe((status) => {
                    if (status === 'SUBSCRIBED') {
                        console.log('🌐 [TransferManager] Connected to Community Transfers & Grants channel!');
                    }
                });

            this.isListening = true;
        } catch (e) {
            console.warn('[TransferManager] Realtime subscription bypassed:', e);
        }
    }

    _markLocalNotificationClaimed(transferId, claimedAt = null) {
        const notifs = gameState.get('notifications') || [];
        let changed = false;
        const updated = notifs.map(n => {
            if (n.id === transferId && !n.rewardClaimed) {
                changed = true;
                return {
                    ...n,
                    rewardClaimed: true,
                    claimedAt: claimedAt ? new Date(claimedAt).getTime() : Date.now()
                };
            }
            return n;
        });
        if (changed) {
            gameState.set('notifications', updated);
        }
        return changed;
    }

    getCurrentUsername() {
        const raw = (gameState.currentUser || gameState.get('player.name') || 'Pemain').trim();
        return raw.replace(/^@+/, '');
    }

    /**
     * Calculate transfer admin fee: $1 per $100 transfer amount (minimum $1)
     */
    calculateAdminFee(amount) {
        const num = Math.round(Number(amount) || 0);
        if (num <= 0) return 0;
        return Math.max(1, Math.ceil(num / 100));
    }

    /**
     * Send targeted P2P Transfer to a specific player (atomic server-first execution)
     */
    async sendTransfer({ toUsername, amount, note = '' }) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('Anda sedang offline! Sambungkan koneksi internet untuk mengirim transfer ke pemain lain.');
        }

        const sender = this.getCurrentUsername();
        const target = (toUsername || '').trim().replace(/^@+/, '');
        const numAmount = Math.round(Number(amount));

        if (!target) {
            throw new Error('Masukkan username pemain tujuan!');
        }

        if (target.toLowerCase() === sender.toLowerCase() || (gameState.currentUser && target.toLowerCase() === gameState.currentUser.toLowerCase())) {
            throw new Error('Anda tidak dapat mentransfer dana ke akun Anda sendiri!');
        }

        if (isNaN(numAmount) || numAmount <= 0) {
            throw new Error('Nominal transfer harus lebih besar dari $ 0!');
        }

        const adminFee = this.calculateAdminFee(numAmount);
        const totalDeduction = numAmount + adminFee;

        const balance = gameState.getBalance();
        if (totalDeduction > balance) {
            throw new Error(`Saldo tidak mencukupi! Diperlukan $ ${financeManager.formatCurrency(totalDeduction)} (Transfer: $ ${financeManager.formatCurrency(numAmount)} + Biaya Admin: $ ${financeManager.formatCurrency(adminFee)}). Saldo kas Anda saat ini: $ ${financeManager.formatCurrency(balance)}`);
        }

        const gameTime = {
            day: gameState.get('gameTime.day') || new Date().getUTCDate(),
            month: gameState.get('gameTime.month') || (new Date().getUTCMonth() + 1),
            year: gameState.get('gameTime.year') || new Date().getUTCFullYear()
        };
        const gameDate = `${gameTime.day}-${gameTime.month}-${gameTime.year}`;
        const cleanNote = note.trim();

        let transferPayload;

        if (isCloudConfigured && supabase) {
            // 1. Ensure authenticated cloud session & latest balance synced before RPC
            await this._ensureReadyForCloudAction();

            // 2. Execute atomic P2P transfer on Supabase first (validates recipient + deducts sender in DB)
            const { data, error } = await supabase.rpc('execute_p2p_transfer', {
                p_to_username: target,
                p_amount: numAmount,
                p_note: cleanNote,
                p_game_date: gameDate
            });

            if (error || !data?.id) {
                throw new Error(this._formatRpcError(error || 'Transfer gagal diproses oleh server.'));
            }

            transferPayload = {
                id: data.id,
                from: data.from || sender,
                to: data.to || target,
                from_player_id: data.from_player_id,
                to_player_id: data.to_player_id,
                amount: Number(data.amount ?? numAmount),
                adminFee: Number(data.adminFee ?? adminFee),
                totalDeduction: Number(data.totalDeduction ?? totalDeduction),
                note: data.note ?? cleanNote,
                timestamp: Number(data.timestamp || Date.now()),
                gameDate: data.gameDate || gameDate
            };
        } else {
            // Pure local offline fallback (only when Supabase is not configured)
            transferPayload = {
                id: 'trf_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
                from: sender,
                to: target,
                amount: numAmount,
                adminFee,
                totalDeduction,
                note: cleanNote,
                timestamp: Date.now(),
                gameDate
            };
            this.savePendingTransferForUser(target, transferPayload);
        }

        // 3. Only AFTER server commit succeeds, deduct local balance & record expense
        financeManager.addExpense(
            transferPayload.totalDeduction,
            'Transfer',
            `Transfer ke @${transferPayload.to} ($ ${financeManager.formatCurrency(transferPayload.amount)} + Biaya Admin $ ${financeManager.formatCurrency(transferPayload.adminFee)})${transferPayload.note ? ' — ' + transferPayload.note : ''}`
        );

        // 4. Optional realtime broadcast fast-path (postgres_changes already delivers to recipient)
        if (this.channel && this.isListening) {
            try {
                this.channel.send({
                    type: 'broadcast',
                    event: 'player_transfer',
                    payload: transferPayload
                });
            } catch (err) {
                console.warn('[TransferManager] Broadcast notice:', err);
            }
        }

        // 5. Save receipt locally for sender & force sync updated save_data (with transaction log)
        this.saveTransferReceipt(transferPayload);
        await gameState.forceSave(true).catch(() => {});

        // 6. Add sent receipt to sender's notifications
        if (typeof ui.addNotification === 'function') {
            ui.addNotification({
                type: 'info',
                title: '📤 Transfer Terkirim',
                message: `Berhasil mentransfer **$ ${financeManager.formatCurrency(transferPayload.amount)}** ke **@${transferPayload.to}** (Biaya Admin: $ ${financeManager.formatCurrency(transferPayload.adminFee)}).`,
                icon: '📤'
            });
        } else {
            ui.info(`Berhasil mentransfer $ ${financeManager.formatCurrency(transferPayload.amount)} ke @${transferPayload.to} (Biaya Admin: $ ${financeManager.formatCurrency(transferPayload.adminFee)}).`, '📤 Transfer Terkirim');
        }

        return transferPayload;
    }

    /**
     * Send donation to the Community Box (distributed to other players)
     */
    async sendCommunityDonation({ amount, note = '' }) {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error('Anda sedang offline! Sambungkan koneksi internet untuk berdonasi ke Kotak Komunitas.');
        }

        const donor = this.getCurrentUsername();
        const numAmount = Math.round(Number(amount));

        if (isNaN(numAmount) || numAmount < 100) {
            throw new Error('Minimal donasi ke Kotak Komunitas adalah $ 100!');
        }

        const balance = gameState.getBalance();
        if (numAmount > balance) {
            throw new Error(`Saldo tidak mencukupi! Saldo kas Anda: $ ${financeManager.formatCurrency(balance)}`);
        }

        const gameTime = {
            day: gameState.get('gameTime.day') || new Date().getUTCDate(),
            month: gameState.get('gameTime.month') || (new Date().getUTCMonth() + 1),
            year: gameState.get('gameTime.year') || new Date().getUTCFullYear()
        };
        const gameDate = `${gameTime.day}-${gameTime.month}-${gameTime.year}`;
        const cleanNote = note.trim() || 'Semoga bermanfaat untuk akselerasi portofolio Anda!';
        const perPlayerGrant = Math.max(50, Math.round(numAmount * 0.20));

        let grantPayload;

        if (isCloudConfigured && supabase) {
            await this._ensureReadyForCloudAction();
            const { data, error } = await supabase.rpc('send_community_donation', {
                p_amount: numAmount,
                p_note: cleanNote,
                p_game_date: gameDate
            });

            if (error || !data?.id) {
                throw new Error(this._formatRpcError(error || 'Donasi komunitas gagal diproses oleh server.'));
            }

            grantPayload = {
                id: data.id,
                donor: data.donor || donor,
                totalAmount: Number(data.totalAmount ?? numAmount),
                perPlayerGrant: Number(data.perPlayerGrant ?? perPlayerGrant),
                note: data.note || cleanNote,
                timestamp: Number(data.timestamp || Date.now()),
                gameDate: data.gameDate || gameDate
            };
        } else {
            grantPayload = {
                id: 'cg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
                donor,
                totalAmount: numAmount,
                perPlayerGrant,
                note: cleanNote,
                timestamp: Date.now(),
                gameDate
            };
            this.savePendingCommunityGrant(grantPayload);
        }

        // Deduct donor's local balance & apply Luck buff
        financeManager.donate(numAmount, 'Kotak Donasi Komunitas', 'Donasi');
        await gameState.forceSave(true).catch(() => {});

        // Broadcast via Supabase Realtime
        if (this.channel && this.isListening) {
            try {
                this.channel.send({
                    type: 'broadcast',
                    event: 'community_grant',
                    payload: grantPayload
                });
            } catch (err) {
                console.warn('[TransferManager] Broadcast grant error:', err);
            }
        }

        return grantPayload;
    }

    /**
     * Handle incoming targeted transfer
     */
    handleIncomingTransfer(payload) {
        if (!payload || !payload.to || payload.claimed === true) return;

        const targetLower = String(payload.to).trim().replace(/^@+/, '').toLowerCase();
        const candidateNames = [
            this.getCurrentUsername(),
            gameState.currentUser,
            gameState.get('player.name')
        ]
            .filter(Boolean)
            .map(n => String(n).trim().replace(/^@+/, '').toLowerCase());

        const idMatches = Boolean(payload.to_player_id && this.currentUserId && payload.to_player_id === this.currentUserId);
        const nameMatches = candidateNames.includes(targetLower);
        if (!idMatches && !nameMatches) return;

        // Prevent duplicate processing
        const notifs = gameState.get('notifications') || [];
        if (notifs.some(n => n.id === payload.id)) return;

        const safeFrom = escapeHtml(payload.from || 'Pemain');
        const safeNote = payload.note ? escapeHtml(payload.note) : '';
        const amountFormatted = financeManager.formatCurrency(payload.amount);
        const newNotif = {
            id: payload.id,
            type: 'bonus_check',
            subType: 'transfer',
            title: '💵 Cek Transfer Masuk',
            message: `Anda menerima cek transfer dana tunai sebesar **+$ ${amountFormatted}** dari **@${safeFrom}**!${safeNote ? `<br><em>"${safeNote}"</em>` : ''}`,
            icon: '💵',
            date: payload.gameDate || `${gameState.get('gameTime.day')}-${gameState.get('gameTime.month')}-${gameState.get('gameTime.year')}`,
            unread: true,
            hasReward: true,
            rewardAmount: payload.amount,
            rewardClaimed: false,
            sender: payload.from,
            note: payload.note || '',
            receipt: payload
        };

        // Also save receipt for recipient
        this.saveTransferReceipt(payload);

        const updated = [newNotif, ...notifs].slice(0, 50);
        gameState.set('notifications', updated);
        const unreadCount = (gameState.get('unreadNotificationsCount') || 0) + 1;
        gameState.set('unreadNotificationsCount', unreadCount);
        ui.updateNotificationBadge();

        ui.info(
            `Anda menerima Cek Transfer sebesar +$ ${amountFormatted} dari @${payload.from}! Buka notifikasi untuk mencairkan.`,
            '💵 Cek Dana Masuk'
        );

        try {
            import('../ui/AuraSound.js').then(m => m.default?.playClaimMoney?.());
        } catch (e) {}

        return true;
    }

    /**
     * Handle incoming community box grant
     */
    handleIncomingCommunityGrant(payload) {
        if (!payload) return;
        const current = this.getCurrentUsername().toLowerCase();
        const donor = String(payload.donor || '').trim().replace(/^@+/, '').toLowerCase();
        if (donor && donor === current) return;

        // Prevent duplicate processing
        const notifs = gameState.get('notifications') || [];
        if (notifs.some(n => n.id === payload.id)) return;

        const grantFormatted = financeManager.formatCurrency(payload.perPlayerGrant);
        const newNotif = {
            id: payload.id,
            type: 'bonus_check',
            subType: 'community_grant',
            title: '🎁 Cek Bonus Kotak Donasi',
            message: `Dermawan **@${payload.donor}** menyumbangkan dana ke Kotak Donasi Komunitas! Anda memperoleh jatah cek modal **+$ ${grantFormatted}**.${payload.note ? `<br><em>"${payload.note}"</em>` : ''}`,
            icon: '🎁',
            date: payload.gameDate || `${gameState.get('gameTime.day')}-${gameState.get('gameTime.month')}-${gameState.get('gameTime.year')}`,
            unread: true,
            hasReward: true,
            rewardAmount: payload.perPlayerGrant,
            rewardClaimed: false,
            sender: payload.donor,
            note: payload.note || ''
        };

        const updated = [newNotif, ...notifs].slice(0, 50);
        gameState.set('notifications', updated);
        const unreadCount = (gameState.get('unreadNotificationsCount') || 0) + 1;
        gameState.set('unreadNotificationsCount', unreadCount);
        ui.updateNotificationBadge();

        ui.success(
            `Kabar gembira! @${payload.donor} mendonasikan dana komunitas. Anda mendapatkan Cek Bonus +$ ${grantFormatted}!`,
            '🎁 Cek Donasi Komunitas'
        );

        try {
            import('../ui/AuraSound.js').then(m => m.default?.playClaimMoney?.());
        } catch (e) {}
    }

    /**
     * Broadcast a whale transaction to other players ONLY if amount >= $1,000,000
     */
    async broadcastWhaleTrade(tradeData) {
        if (!tradeData || !tradeData.amount || Number(tradeData.amount) < 1000000) {
            return false; // User requirement: "broadcast hanya pembelian di atas 1 juta"
        }

        const trader = this.getCurrentUsername();
        const payload = {
            id: 'whale_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
            symbol: (tradeData.symbol || '').toUpperCase(),
            market: tradeData.market || 'crypto',
            side: tradeData.side || 'BUY',
            amount: Math.round(Number(tradeData.amount)),
            shares: tradeData.shares || null,
            price: tradeData.price || null,
            trader,
            timestamp: Date.now()
        };

        if (this.channel && this.isListening) {
            try {
                await this.channel.send({
                    type: 'broadcast',
                    event: 'whale_trade',
                    payload
                });
                return true;
            } catch (err) {
                console.warn('[TransferManager] Whale broadcast error:', err);
                return false;
            }
        }
        return false;
    }

    /**
     * Handle incoming whale order from another player
     */
    handleIncomingWhaleTrade(payload) {
        if (!payload || !payload.symbol || !payload.amount) return;
        const current = this.getCurrentUsername().toLowerCase();
        if (payload.trader && payload.trader.toLowerCase() === current) return;

        const isBuy = payload.side === 'BUY';
        const formattedAmount = financeManager.formatCurrency(payload.amount);
        const actionText = isBuy ? 'memborong' : 'melepas';
        const actionEmoji = isBuy ? '🟢' : '🔴';

        ui.info(
            `🚨 **WHALE ALERT ${actionEmoji}:** Trader **@${payload.trader}** mengeksekusi ${actionText} **$ ${formattedAmount}** pada aset **${payload.symbol}**!`,
            '🐋 Transaksi Paus Pasar'
        );

        try {
            import('../ui/AuraSound.js').then(m => m.default?.playNotification?.());
        } catch (e) {}

        // Apply price and volume impact to local market so all screens sync!
        if (payload.market === 'crypto') {
            import('../trading/CryptoMarket.js').then(m => {
                const cm = m.default || m.cryptoMarket;
                const c = cm?.cryptos?.[payload.symbol];
                if (c) {
                    const liquidityDepth = (c.price > 1000) ? 50000000 : 5000000;
                    const rawImpact = (payload.amount / liquidityDepth) * 0.22;
                    const impact = Math.min(0.18, Math.max(0.0005, rawImpact));
                    c.previousPrice = c.price;
                    c.price = isBuy ? c.price * (1 + impact) : Math.max(0.0001, c.price * (1 - impact));
                    c.change = ((c.price - c.basePrice) / (c.basePrice || 1)) * 100;
                    if (isBuy) {
                        c.recentBuyVolume = (c.recentBuyVolume || 0) + payload.amount;
                        if (c.price > (c.high24h || c.price)) c.high24h = c.price;
                    } else {
                        c.recentSellVolume = (c.recentSellVolume || 0) + payload.amount;
                        if (c.price < (c.low24h || c.price)) c.low24h = c.price;
                    }
                    c.volume24h = (c.volume24h || 1000000) + payload.amount;
                    if (!c.priceHistory) c.priceHistory = [];
                    c.priceHistory.push(c.price);
                    if (c.priceHistory.length > 300) c.priceHistory.shift();

                    import('../trading/PriceHistoryStore.js').then(phs => {
                        phs.default?.recordTick?.(payload.symbol, c.price, payload.amount / (c.price || 1), Date.now());
                    }).catch(() => {});
                    gameState.emit('cryptosUpdate', cm.cryptos);
                }
            }).catch(() => {});
        } else {
            import('../trading/StockMarket.js').then(m => {
                const sm = m.default || m.stockMarket;
                const s = sm?.stocks?.[payload.symbol];
                if (s) {
                    const impact = Math.min(0.10, (payload.amount / 50000000) * 0.20);
                    s.previousPrice = s.price;
                    s.price = parseFloat((isBuy ? s.price * (1 + impact) : Math.max(0.01, s.price * (1 - impact))).toFixed(2));
                    s.change = parseFloat((((s.price - s.basePrice) / (s.basePrice || 1)) * 100).toFixed(2));
                    if (isBuy) {
                        s.recentBuyVolume = (s.recentBuyVolume || 0) + payload.amount;
                        if (s.price > (s.high24h || s.price)) s.high24h = s.price;
                    } else {
                        s.recentSellVolume = (s.recentSellVolume || 0) + payload.amount;
                        if (s.price < (s.low24h || s.price)) s.low24h = s.price;
                    }
                    s.volume24h = (s.volume24h || 100000) + (payload.shares || 100);
                    if (!s.priceHistory) s.priceHistory = [];
                    s.priceHistory.push(s.price);
                    if (s.priceHistory.length > 300) s.priceHistory.shift();

                    import('../trading/PriceHistoryStore.js').then(phs => {
                        phs.default?.recordTick?.(payload.symbol, s.price, payload.shares || 100, Date.now());
                    }).catch(() => {});
                    gameState.emit('stocksUpdate', sm.stocks);
                }
            }).catch(() => {});
        }
    }

    /**
     * Check pending local inbox and Supabase Cloud transfers & community grants.
     * Returns true if any new notifications or claim-status updates occurred.
     */
    async checkPendingInbox() {
        const username = this.getCurrentUsername();
        if (!username || username === 'Pemain') return false;

        let changed = false;
        const lowerUser = username.toLowerCase();
        const storageKey = `aura_pending_transfers_${lowerUser}`;

        // 1. Local fallback inbox check (used only when Supabase cloud is not configured)
        if (!isCloudConfigured) {
            try {
                const raw = localStorage.getItem(storageKey);
                if (raw) {
                    const list = JSON.parse(raw);
                    if (Array.isArray(list) && list.length > 0) {
                        list.forEach(payload => {
                            if (this.handleIncomingTransfer(payload)) changed = true;
                        });
                        localStorage.removeItem(storageKey);
                    }
                }
            } catch (e) {}

            try {
                const poolRaw = localStorage.getItem('aura_community_grants_pool');
                if (poolRaw) {
                    const pool = JSON.parse(poolRaw);
                    if (Array.isArray(pool)) {
                        pool.forEach(grant => {
                            this.handleIncomingCommunityGrant(grant);
                        });
                    }
                }
            } catch (e) {}
            return changed;
        }

        // 2. Fetch from Supabase Cloud Database (cross-device support HP <-> Laptop)
        if (supabase) {
            try {
                if (!this.currentUserId && gameState.currentUser) {
                    const acc = gameState.getAccounts()?.[gameState.currentUser.toLowerCase()];
                    const { user } = await ensureCloudAuthSession(gameState.currentUser, acc?.password || '');
                    this.currentUserId = user?.id || null;
                }

                // Fetch pending unclaimed transfers directed to this player (RLS scopes to participant rows)
                const { data: cloudTransfers, error: trfErr } = await supabase
                    .from('player_transfers')
                    .select('*')
                    .eq('claimed', false)
                    .order('created_at', { ascending: false })
                    .limit(30);

                if (!trfErr && Array.isArray(cloudTransfers)) {
                    cloudTransfers.forEach(data => {
                        if (this.currentUserId && data.from_player_id === this.currentUserId) return;
                        const added = this.handleIncomingTransfer({
                            id: data.id,
                            from: data.from_user,
                            to: data.to_user,
                            from_player_id: data.from_player_id,
                            to_player_id: data.to_player_id,
                            amount: Number(data.amount),
                            adminFee: Number(data.admin_fee || 0),
                            totalDeduction: Number(data.total_deduction || data.amount),
                            note: data.note || '',
                            gameDate: data.game_date,
                            claimed: Boolean(data.claimed)
                        });
                        if (added) changed = true;
                    });
                }

                // Reconcile local unclaimed transfer notifications that were already claimed on another device
                const localNotifs = gameState.get('notifications') || [];
                const localUnclaimedTransferIds = localNotifs
                    .filter(n => n.subType === 'transfer' && n.hasReward && !n.rewardClaimed && n.id)
                    .map(n => n.id);

                if (localUnclaimedTransferIds.length > 0) {
                    const { data: claimedRows, error: claimedErr } = await supabase
                        .from('player_transfers')
                        .select('id, claimed, claimed_at')
                        .in('id', localUnclaimedTransferIds)
                        .eq('claimed', true);

                    if (!claimedErr && Array.isArray(claimedRows)) {
                        claimedRows.forEach(row => {
                            if (this._markLocalNotificationClaimed(row.id, row.claimed_at)) {
                                changed = true;
                            }
                        });
                    }
                }

                // Fetch recent community donations (last 10 grants)
                const { data: cloudGrants, error: grantErr } = await supabase
                    .from('community_donations')
                    .select('*')
                    .order('created_at', { ascending: false })
                    .limit(10);

                if (!grantErr && Array.isArray(cloudGrants)) {
                    cloudGrants.forEach(data => {
                        this.handleIncomingCommunityGrant({
                            id: data.id,
                            donor: data.donor,
                            totalAmount: Number(data.total_amount),
                            perPlayerGrant: Number(data.per_player_grant),
                            note: data.note || '',
                            gameDate: data.game_date
                        });
                    });
                }
            } catch (err) {
                console.warn('[TransferManager] Cloud checkPendingInbox error:', err);
            }
        }

        return changed;
    }

    savePendingTransferForUser(username, payload) {
        try {
            const lowerUser = username.toLowerCase();
            const storageKey = `aura_pending_transfers_${lowerUser}`;
            const existing = JSON.parse(localStorage.getItem(storageKey) || '[]');
            existing.push(payload);
            localStorage.setItem(storageKey, JSON.stringify(existing.slice(-20)));
        } catch (e) {}
    }

    savePendingCommunityGrant(payload) {
        try {
            const storageKey = 'aura_community_grants_pool';
            const existing = JSON.parse(localStorage.getItem(storageKey) || '[]');
            existing.unshift(payload);
            localStorage.setItem(storageKey, JSON.stringify(existing.slice(0, 10)));
        } catch (e) {}
    }

    /**
     * Claim a specific bonus check (atomic DB claim for P2P transfers)
     */
    async claimCheck(notificationId, btnEl = null) {
        const notifs = gameState.get('notifications') || [];
        const notif = notifs.find(n => n.id === notificationId);

        if (!notif) {
            ui.error('Cek tidak ditemukan!');
            return false;
        }

        if (!notif.hasReward || notif.rewardClaimed) {
            ui.info('Cek dana ini sudah pernah dicairkan.');
            return false;
        }

        let amount = Math.round(Number(notif.rewardAmount) || 0);
        if (amount <= 0) return false;

        // For P2P transfers when cloud is configured, claim atomically in Supabase first
        if (notif.subType === 'transfer' && isCloudConfigured && supabase) {
            try {
                await this._ensureReadyForCloudAction();
                const { data, error } = await supabase.rpc('claim_transfer_check', {
                    p_transfer_id: notificationId
                });

                if (error) {
                    ui.error(this._formatRpcError(error));
                    return false;
                }

                if (data?.already_claimed) {
                    notif.rewardClaimed = true;
                    notif.claimedAt = Date.now();
                    gameState.set('notifications', [...notifs]);
                    ui.info('Cek transfer ini sudah pernah dicairkan di perangkat/sesi lain.');
                    return true;
                }

                if (!data?.ok) {
                    ui.error('Gagal mencairkan cek transfer dari server.');
                    return false;
                }

                if (data.amount !== undefined) {
                    amount = Math.round(Number(data.amount) || amount);
                }
            } catch (err) {
                ui.error(this._formatRpcError(err));
                return false;
            }
        }

        // Credit to local balance
        const description = notif.subType === 'transfer'
            ? `Pencairan Cek Transfer dari @${notif.sender}`
            : `Pencairan Cek Kotak Donasi dari @${notif.sender}`;

        financeManager.addIncome(amount, 'Bonus', description);

        // Update notification status
        notif.rewardClaimed = true;
        notif.claimedAt = Date.now();
        gameState.set('notifications', [...notifs]);
        await gameState.forceSave(true).catch(() => {});

        // Feedback sound and visual
        try {
            import('../ui/AuraSound.js').then(m => m.default?.playClaimMoney?.());
        } catch (e) {}

        if (btnEl) {
            createFloatingText(btnEl, `+$ ${financeManager.formatCurrency(amount)}`, 'var(--accent-primary)');
        }

        ui.success(
            `Cek sebesar +$ ${financeManager.formatCurrency(amount)} berhasil dicairkan langsung ke saldo kas Anda!`,
            '💵 Cek Berhasil Dicairkan'
        );

        // Re-render if notification modal is active
        import('../ui/HomeScreen.js').then(m => {
            m.default.renderMilestones();
            m.default.updateBalanceCard();
        });

        return true;
    }

    /**
     * Claim all unclaimed checks in one action (atomic DB claim for P2P transfers)
     */
    async claimAllChecks() {
        const notifs = gameState.get('notifications') || [];
        const unclaimed = notifs.filter(n => n.hasReward && !n.rewardClaimed);

        if (unclaimed.length === 0) {
            ui.info('Tidak ada cek yang perlu dicairkan.');
            return 0;
        }

        const transferUnclaimed = unclaimed.filter(n => n.subType === 'transfer');
        const otherUnclaimed = unclaimed.filter(n => n.subType !== 'transfer');

        let totalClaimed = 0;
        let claimedCount = 0;

        if (transferUnclaimed.length > 0 && isCloudConfigured && supabase) {
            try {
                await this._ensureReadyForCloudAction();
                const { data, error } = await supabase.rpc('claim_all_transfer_checks');
                if (error) {
                    ui.error(this._formatRpcError(error));
                    return 0;
                }

                const serverClaimedIds = new Set(Array.isArray(data?.claimedIds) ? data.claimedIds : []);
                const serverTotal = Math.round(Number(data?.totalAmount) || 0);

                transferUnclaimed.forEach(n => {
                    // Mark claimed in UI either way (if already claimed elsewhere, server excludes it from totalAmount)
                    n.rewardClaimed = true;
                    n.claimedAt = Date.now();
                    if (serverClaimedIds.has(n.id)) {
                        claimedCount++;
                    }
                });

                totalClaimed += serverTotal;
            } catch (err) {
                ui.error(this._formatRpcError(err));
                return 0;
            }
        } else {
            transferUnclaimed.forEach(n => {
                const amt = Math.round(Number(n.rewardAmount) || 0);
                if (amt > 0) {
                    totalClaimed += amt;
                    claimedCount++;
                    n.rewardClaimed = true;
                    n.claimedAt = Date.now();
                }
            });
        }

        otherUnclaimed.forEach(n => {
            const amt = Math.round(Number(n.rewardAmount) || 0);
            if (amt > 0) {
                totalClaimed += amt;
                claimedCount++;
                n.rewardClaimed = true;
                n.claimedAt = Date.now();
            }
        });

        gameState.set('notifications', [...notifs]);

        if (totalClaimed > 0) {
            financeManager.addIncome(
                totalClaimed,
                'Bonus',
                `Pencairan Sekaligus ${claimedCount} Cek Dana Masuk`
            );
            await gameState.forceSave(true).catch(() => {});

            try {
                import('../ui/AuraSound.js').then(m => m.default?.playClaimMoney?.());
            } catch (e) {}

            ui.success(
                `Berhasil mencairkan ${claimedCount} cek sekaligus dengan total +$ ${financeManager.formatCurrency(totalClaimed)} ke saldo Anda!`,
                '🎉 Seluruh Cek Dicairkan'
            );

            import('../ui/HomeScreen.js').then(m => {
                m.default.renderMilestones();
                m.default.updateBalanceCard();
            });
        } else {
            ui.info('Semua cek transfer tersebut sudah pernah dicairkan sebelumnya.');
        }

        return totalClaimed;
    }

    /**
     * Show P2P Transfer Dialog Modal
     */
    showTransferModal(prefillUsername = '') {
        const balance = gameState.getBalance();
        const currentSender = this.getCurrentUsername();

        const content = `
            <div style="display:flex; flex-direction:column; gap:1.25rem;">
                <div style="background:rgba(16,185,129,0.06); border:1px solid rgba(16,185,129,0.2); border-radius:12px; padding:0.9rem 1.1rem; display:flex; justify-content:space-between; align-items:center;">
                    <span style="font-size:0.85rem; color:var(--text-muted);">💰 Saldo Kas Tersedia</span>
                    <strong style="font-size:1.05rem; color:#10b981;">$ ${financeManager.formatCurrency(balance, true)}</strong>
                </div>

                <div style="display:flex; flex-direction:column; gap:0.5rem;">
                    <label style="font-size:0.8rem; font-weight:700; color:var(--text-secondary);">👤 Cari & Pilih Penerima (Target Player):</label>

                    <!-- Selected Recipient Card (shown when a valid recipient is selected) -->
                    <div id="transfer-selected-card" style="display:none; align-items:center; justify-content:space-between; gap:0.75rem; padding:0.7rem 0.9rem; border-radius:12px; background:rgba(16,185,129,0.1); border:1px solid rgba(16,185,129,0.38);">
                        <div style="display:flex; align-items:center; gap:0.65rem; min-width:0;">
                            <div id="transfer-selected-avatar" style="width:36px; height:36px; border-radius:10px; background:linear-gradient(135deg, #10b981, #059669); color:#fff; font-weight:800; font-size:0.88rem; display:flex; align-items:center; justify-content:center; flex-shrink:0;">?</div>
                            <div style="min-width:0;">
                                <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
                                    <span id="transfer-selected-name" style="font-size:0.88rem; font-weight:800; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">-</span>
                                    <span style="font-size:0.65rem; font-weight:800; color:#10b981; background:rgba(16,185,129,0.16); padding:1px 7px; border-radius:999px;">✓ Terverifikasi</span>
                                </div>
                                <div style="display:flex; align-items:center; gap:0.45rem; font-size:0.72rem; color:var(--text-muted); margin-top:2px;">
                                    <span id="transfer-selected-username">@-</span>
                                    <span>•</span>
                                    <span id="transfer-selected-role">💼 Investor</span>
                                </div>
                            </div>
                        </div>
                        <button type="button" id="btn-change-recipient" style="
                            padding:5px 10px; border-radius:8px; background:rgba(255,255,255,0.07); border:1px solid var(--border-color);
                            color:var(--text-secondary); font-size:0.72rem; font-weight:700; cursor:pointer; font-family:inherit; flex-shrink:0;
                        ">Ganti</button>
                    </div>

                    <!-- Search Input -->
                    <div style="position:relative;">
                        <span style="position:absolute; left:12px; top:50%; transform:translateY(-50%); font-size:0.9rem; opacity:0.6; pointer-events:none;">🔍</span>
                        <input type="text" id="transfer-target-username" value="${escapeHtml(prefillUsername)}" autocomplete="off" placeholder="Cari nama atau username pemain..." style="
                            width:100%; padding:0.75rem 2.3rem 0.75rem 2.25rem; border-radius:10px; background:rgba(255,255,255,0.05); border:1px solid var(--border-color); color:#fff; font-size:0.9rem; font-family:inherit; outline:none; transition:border-color 0.2s;
                        " onfocus="this.style.borderColor='var(--accent-primary)'" onblur="this.style.borderColor='var(--border-color)'">
                        <button type="button" id="btn-clear-recipient-search" title="Hapus pencarian" style="
                            display:${prefillUsername ? 'flex' : 'none'}; position:absolute; right:8px; top:50%; transform:translateY(-50%);
                            width:24px; height:24px; border-radius:999px; border:none; background:rgba(255,255,255,0.1);
                            color:var(--text-muted); font-size:0.75rem; font-weight:800; cursor:pointer; align-items:center; justify-content:center;
                        ">✕</button>
                    </div>

                    <div id="transfer-recipient-status" style="font-size:0.72rem; color:var(--text-muted); min-height:1rem;">
                        ${isCloudConfigured ? '🔍 Memuat daftar pengguna terdaftar di server...' : 'Mode lokal aktif'}
                    </div>

                    <!-- Scrollable Directory of Registered Recipients -->
                    <div id="transfer-recipient-directory" style="background:rgba(255,255,255,0.02); border:1px solid var(--border-color); border-radius:12px; padding:0.6rem;">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.45rem; padding:0 0.2rem;">
                            <span style="font-size:0.74rem; font-weight:800; color:var(--text-secondary); display:flex; align-items:center; gap:5px;">
                                <span>👥 Daftar Pengguna</span>
                                <span id="transfer-recipient-count" style="font-size:0.68rem; color:var(--text-muted); font-weight:700;">(0)</span>
                            </span>
                            <button type="button" id="btn-refresh-recipients" title="Muat ulang daftar pengguna" style="
                                padding:2px 8px; border-radius:6px; background:rgba(255,255,255,0.05); border:1px solid var(--border-color);
                                color:var(--text-muted); font-size:0.72rem; font-weight:700; cursor:pointer; font-family:inherit;
                            ">↻ Muat Ulang</button>
                        </div>
                        <div id="transfer-recipient-list" style="max-height:185px; overflow-y:auto; display:flex; flex-direction:column; gap:6px; padding-right:2px;">
                            <div style="text-align:center; padding:1rem 0.5rem; font-size:0.76rem; color:var(--text-muted);">
                                Memuat daftar pemain...
                            </div>
                        </div>
                    </div>
                </div>

                <div style="display:flex; flex-direction:column; gap:0.4rem;">
                    <label style="font-size:0.8rem; font-weight:700; color:var(--text-secondary);">💵 Nominal Transfer ($ USD):</label>
                    <div style="position:relative;">
                        <span style="position:absolute; left:12px; top:50%; transform:translateY(-50%); font-weight:800; color:var(--text-muted);">$</span>
                        <input type="number" id="transfer-amount" min="1" max="${balance}" placeholder="0" style="
                            width:100%; padding:0.75rem 1rem 0.75rem 2.2rem; border-radius:10px; background:rgba(255,255,255,0.05); border:1px solid var(--border-color); color:#fff; font-size:1rem; font-weight:700; font-family:inherit; outline:none; transition:border-color 0.2s;
                        " onfocus="this.style.borderColor='var(--accent-primary)'" onblur="this.style.borderColor='var(--border-color)'">
                    </div>
                    <div style="display:flex; gap:0.5rem; margin-top:4px;">
                        <button type="button" class="btn-quick-amount" data-pct="0.10" style="flex:1; padding:4px 8px; font-size:0.72rem; border-radius:6px; background:rgba(255,255,255,0.04); border:1px solid var(--border-color); color:var(--text-muted); cursor:pointer;">10%</button>
                        <button type="button" class="btn-quick-amount" data-pct="0.25" style="flex:1; padding:4px 8px; font-size:0.72rem; border-radius:6px; background:rgba(255,255,255,0.04); border:1px solid var(--border-color); color:var(--text-muted); cursor:pointer;">25%</button>
                        <button type="button" class="btn-quick-amount" data-pct="0.50" style="flex:1; padding:4px 8px; font-size:0.72rem; border-radius:6px; background:rgba(255,255,255,0.04); border:1px solid var(--border-color); color:var(--text-muted); cursor:pointer;">50%</button>
                        <button type="button" class="btn-quick-amount" data-pct="1.00" style="flex:1; padding:4px 8px; font-size:0.72rem; border-radius:6px; background:rgba(255,255,255,0.04); border:1px solid var(--border-color); color:var(--accent-primary); font-weight:700; cursor:pointer;">MAX</button>
                    </div>
                </div>

                <!-- Breakdown Biaya & Total -->
                <div style="background:rgba(255,255,255,0.025); border:1px solid var(--border-color); border-radius:10px; padding:0.75rem 1rem; font-size:0.78rem; display:flex; flex-direction:column; gap:0.35rem;">
                    <div style="display:flex; justify-content:space-between; color:var(--text-muted);">
                        <span>Nominal Transfer:</span>
                        <span id="summary-transfer-amount" style="color:#fff; font-weight:700;">$ 0</span>
                    </div>
                    <div style="display:flex; justify-content:space-between; color:var(--text-muted);">
                        <span>Biaya Admin ($1 per $100):</span>
                        <span id="summary-admin-fee" style="color:#f59e0b; font-weight:700;">$ 0</span>
                    </div>
                    <div style="height:1px; background:rgba(255,255,255,0.06); margin:2px 0;"></div>
                    <div style="display:flex; justify-content:space-between; font-weight:800;">
                        <span style="color:var(--text-secondary);">Total Terpotong:</span>
                        <span id="summary-total-deduction" style="color:#10b981;">$ 0</span>
                    </div>
                </div>

                <div style="display:flex; flex-direction:column; gap:0.4rem;">
                    <label style="font-size:0.8rem; font-weight:700; color:var(--text-secondary);">📝 Pesan / Berita Transfer (Opsional):</label>
                    <input type="text" id="transfer-note" maxlength="80" placeholder="Misal: Modal patungan properti, bonus trading" style="
                        width:100%; padding:0.65rem 1rem; border-radius:10px; background:rgba(255,255,255,0.05); border:1px solid var(--border-color); color:#fff; font-size:0.85rem; font-family:inherit; outline:none; transition:border-color 0.2s;
                    " onfocus="this.style.borderColor='var(--accent-primary)'" onblur="this.style.borderColor='var(--border-color)'">
                </div>

                <div style="padding:0.75rem; background:rgba(255,255,255,0.02); border:1px dashed var(--border-color); border-radius:10px; font-size:0.75rem; color:var(--text-dim); line-height:1.5;">
                    💡 Dana akan dikirimkan sebagai <strong>Cek Transfer Resmi</strong> ke panel notifikasi @penerima secara instan dan dapat dicairkan kapan saja.
                </div>

                <div style="display:flex; gap:0.75rem; margin-top:0.5rem;">
                    <button type="button" id="btn-cancel-transfer" style="
                        flex:1; padding:0.75rem; border-radius:10px; background:rgba(255,255,255,0.06); border:1px solid var(--border-color); color:var(--text-secondary); font-weight:700; cursor:pointer; font-family:inherit;
                    ">Batal</button>
                    <button type="button" id="btn-submit-transfer" style="
                        flex:2; padding:0.75rem; border-radius:10px; background:linear-gradient(135deg, #10b981 0%, #059669 100%); border:none; color:#fff; font-weight:800; cursor:pointer; font-family:inherit; box-shadow:0 4px 14px rgba(16,185,129,0.3); transition:all 0.2s;
                    " onmouseenter="this.style.filter='brightness(1.1)'" onmouseleave="this.style.filter=''">
                        🚀 Kirim Transfer Sekarang
                    </button>
                </div>
            </div>
        `;

        ui.showModal({
            title: '💸 Transfer Dana Antar Player',
            content,
            onShow: () => {
                const targetInput = document.getElementById('transfer-target-username');
                const amountInput = document.getElementById('transfer-amount');
                const noteInput = document.getElementById('transfer-note');
                const submitBtn = document.getElementById('btn-submit-transfer');
                const cancelBtn = document.getElementById('btn-cancel-transfer');
                const statusEl = document.getElementById('transfer-recipient-status');
                const listEl = document.getElementById('transfer-recipient-list');
                const countEl = document.getElementById('transfer-recipient-count');
                const refreshBtn = document.getElementById('btn-refresh-recipients');
                const clearBtn = document.getElementById('btn-clear-recipient-search');
                const selectedCard = document.getElementById('transfer-selected-card');
                const selectedAvatar = document.getElementById('transfer-selected-avatar');
                const selectedName = document.getElementById('transfer-selected-name');
                const selectedUsername = document.getElementById('transfer-selected-username');
                const selectedRole = document.getElementById('transfer-selected-role');
                const changeRecipientBtn = document.getElementById('btn-change-recipient');

                let lookupTimer = null;
                let lookupSeq = 0;
                let allRecipients = [];
                let currentFiltered = [];

                const getInitials = (name) => {
                    const clean = String(name || '?').trim();
                    const parts = clean.split(/\s+/).filter(Boolean);
                    if (parts.length >= 2) {
                        return (parts[0][0] + parts[1][0]).toUpperCase();
                    }
                    return clean.slice(0, 2).toUpperCase() || '?';
                };

                const filterLocal = (items, queryText) => {
                    const q = String(queryText || '').trim().replace(/^@+/, '').toLowerCase();
                    if (!q) return items;
                    return items.filter(p => {
                        const u = (p.username || '').toLowerCase();
                        const d = (p.display_name || '').toLowerCase();
                        return u.includes(q) || d.includes(q);
                    });
                };

                const updateSelectedCard = (matchedUser) => {
                    if (!selectedCard) return;
                    if (!matchedUser) {
                        selectedCard.style.display = 'none';
                        return;
                    }
                    const dname = matchedUser.display_name || matchedUser.username || '-';
                    const uname = matchedUser.username || dname;
                    if (selectedAvatar) selectedAvatar.textContent = getInitials(dname);
                    if (selectedName) selectedName.textContent = dname;
                    if (selectedUsername) selectedUsername.textContent = `@${uname}`;
                    if (selectedRole) selectedRole.textContent = this._formatRoleLabel(matchedUser.role);
                    selectedCard.style.display = 'flex';
                };

                const renderDirectory = (list, queryText) => {
                    if (!listEl || !statusEl) return;
                    const q = String(queryText || '').trim().replace(/^@+/, '').toLowerCase();
                    currentFiltered = list;

                    if (clearBtn) {
                        clearBtn.style.display = targetInput?.value ? 'flex' : 'none';
                    }
                    if (countEl) {
                        countEl.textContent = `(${list.length})`;
                    }

                    const exactMatch = q
                        ? list.find(p =>
                            (p.username || '').toLowerCase() === q ||
                            (p.display_name || '').toLowerCase() === q
                        )
                        : null;

                    updateSelectedCard(exactMatch);

                    if (!q) {
                        statusEl.style.color = 'var(--text-muted)';
                        statusEl.textContent = list.length > 0
                            ? 'Klik pengguna di daftar atau ketik untuk mencari:'
                            : (isCloudConfigured
                                ? 'Belum ada pengguna lain tersinkron di cloud.'
                                : 'Mode lokal aktif: belum ada akun lokal lain.');
                    } else if (q === currentSender.toLowerCase() || (gameState.currentUser && q === gameState.currentUser.toLowerCase())) {
                        statusEl.style.color = '#ef4444';
                        statusEl.textContent = '⚠️ Tidak dapat mentransfer ke akun Anda sendiri.';
                    } else if (exactMatch) {
                        const shown = escapeHtml(exactMatch.display_name || exactMatch.username);
                        statusEl.style.color = '#10b981';
                        statusEl.textContent = `✓ Penerima terverifikasi: @${shown}`;
                    } else if (list.length > 0) {
                        statusEl.style.color = '#f59e0b';
                        statusEl.textContent = `Ditemukan ${list.length} pengguna yang cocok — klik salah satu untuk memilih:`;
                    } else {
                        statusEl.style.color = '#f59e0b';
                        statusEl.textContent = '⚠️ Pengguna tidak ditemukan di daftar server.';
                    }

                    if (list.length === 0) {
                        const safeQ = escapeHtml(String(queryText || '').trim());
                        listEl.innerHTML = `
                            <div style="text-align:center; padding:1rem 0.5rem; font-size:0.76rem; color:var(--text-muted); line-height:1.45;">
                                ${safeQ
                                    ? `Tidak ada pengguna dengan kata kunci "<strong>${safeQ}</strong>".`
                                    : 'Belum ada pengguna lain yang tersedia.'}
                            </div>
                        `;
                        return;
                    }

                    listEl.innerHTML = list.map(p => {
                        const uname = p.username || '';
                        const dname = p.display_name || uname;
                        const initials = getInitials(dname);
                        const roleLabel = this._formatRoleLabel(p.role);
                        const isSelected = Boolean(
                            q && (uname.toLowerCase() === q || dname.toLowerCase() === q)
                        );
                        return `
                            <button type="button" class="transfer-user-row" data-username="${escapeHtml(uname)}" style="
                                width:100%; display:flex; align-items:center; justify-content:space-between; gap:0.65rem;
                                padding:0.55rem 0.7rem; border-radius:10px; text-align:left; cursor:pointer; font-family:inherit;
                                background:${isSelected ? 'rgba(16,185,129,0.12)' : 'rgba(255,255,255,0.03)'};
                                border:1px solid ${isSelected ? 'rgba(16,185,129,0.45)' : 'rgba(255,255,255,0.07)'};
                                transition:all 0.15s;
                            ">
                                <div style="display:flex; align-items:center; gap:0.6rem; min-width:0; flex:1;">
                                    <div style="width:32px; height:32px; border-radius:9px; background:${isSelected ? 'rgba(16,185,129,0.22)' : 'rgba(99,102,241,0.16)'}; border:1px solid ${isSelected ? 'rgba(16,185,129,0.4)' : 'rgba(99,102,241,0.3)'}; color:#fff; font-size:0.78rem; font-weight:800; display:flex; align-items:center; justify-content:center; flex-shrink:0;">
                                        ${escapeHtml(initials)}
                                    </div>
                                    <div style="min-width:0; flex:1;">
                                        <div style="font-size:0.83rem; font-weight:700; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                                            ${escapeHtml(dname)}
                                        </div>
                                        <div style="font-size:0.7rem; color:var(--text-muted); display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
                                            <span>@${escapeHtml(uname)}</span>
                                            <span>•</span>
                                            <span>${escapeHtml(roleLabel)}</span>
                                        </div>
                                    </div>
                                </div>
                                <span style="font-size:0.72rem; font-weight:800; color:${isSelected ? '#10b981' : '#818cf8'}; flex-shrink:0;">
                                    ${isSelected ? '✓ Dipilih' : 'Pilih ›'}
                                </span>
                            </button>
                        `;
                    }).join('');

                    listEl.querySelectorAll('.transfer-user-row').forEach(row => {
                        row.addEventListener('click', () => {
                            selectRecipient(row.dataset.username || '');
                        });
                    });
                };

                const selectRecipient = (username) => {
                    if (!targetInput) return;
                    targetInput.value = username;
                    const merged = filterLocal(allRecipients, username);
                    renderDirectory(merged, username);
                    amountInput?.focus();
                };

                const runRecipientLookup = async (queryText, forceServerRefresh = false) => {
                    const seq = ++lookupSeq;
                    if (forceServerRefresh || allRecipients.length === 0) {
                        const baseList = await this.findRecipients('', 100);
                        if (seq !== lookupSeq) return;
                        allRecipients = baseList;
                    }

                    const q = String(queryText || '').trim();
                    if (q) {
                        const serverMatches = await this.findRecipients(q, 100);
                        if (seq !== lookupSeq) return;
                        // Merge any newly found server matches into allRecipients cache
                        const known = new Set(allRecipients.map(x => (x.username || '').toLowerCase()));
                        for (const item of serverMatches) {
                            const key = (item.username || '').toLowerCase();
                            if (key && !known.has(key)) {
                                known.add(key);
                                allRecipients.push(item);
                            }
                        }
                        renderDirectory(serverMatches, q);
                    } else {
                        renderDirectory(allRecipients, '');
                    }
                };

                runRecipientLookup(targetInput?.value || '', true);

                targetInput?.addEventListener('input', () => {
                    const val = targetInput.value;
                    // Instant local filtering from cached directory while typing
                    renderDirectory(filterLocal(allRecipients, val), val);
                    clearTimeout(lookupTimer);
                    lookupTimer = setTimeout(() => runRecipientLookup(val, false), 250);
                });

                targetInput?.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        const q = targetInput.value.trim().replace(/^@+/, '').toLowerCase();
                        const exact = currentFiltered.find(p =>
                            (p.username || '').toLowerCase() === q ||
                            (p.display_name || '').toLowerCase() === q
                        );
                        const pick = exact || currentFiltered[0];
                        if (pick?.username) {
                            selectRecipient(pick.username);
                        }
                    }
                });

                clearBtn?.addEventListener('click', () => {
                    if (!targetInput) return;
                    targetInput.value = '';
                    renderDirectory(allRecipients, '');
                    targetInput.focus();
                });

                changeRecipientBtn?.addEventListener('click', () => {
                    if (!targetInput) return;
                    targetInput.value = '';
                    renderDirectory(allRecipients, '');
                    targetInput.focus();
                });

                refreshBtn?.addEventListener('click', async () => {
                    if (refreshBtn.disabled) return;
                    refreshBtn.disabled = true;
                    refreshBtn.textContent = 'Memuat...';
                    await runRecipientLookup(targetInput?.value || '', true);
                    refreshBtn.disabled = false;
                    refreshBtn.textContent = '↻ Muat Ulang';
                });

                const updateSummary = () => {
                    const val = parseFloat(amountInput.value) || 0;
                    const num = Math.max(0, Math.round(val));
                    const fee = this.calculateAdminFee(num);
                    const total = num + fee;

                    const elAmount = document.getElementById('summary-transfer-amount');
                    const elFee = document.getElementById('summary-admin-fee');
                    const elTotal = document.getElementById('summary-total-deduction');

                    if (elAmount) elAmount.textContent = `$ ${financeManager.formatCurrency(num)}`;
                    if (elFee) elFee.textContent = `$ ${financeManager.formatCurrency(fee)}`;
                    if (elTotal) {
                        elTotal.textContent = `$ ${financeManager.formatCurrency(total)}`;
                        elTotal.style.color = (total > balance) ? '#ef4444' : '#10b981';
                    }
                };

                amountInput?.addEventListener('input', updateSummary);

                document.querySelectorAll('.btn-quick-amount').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const pct = parseFloat(btn.dataset.pct);
                        if (pct >= 1.00) {
                            // Calculate maximum transferable while accounting for $1/$100 admin fee
                            let maxTransfer = Math.floor(balance * 100 / 101);
                            while (maxTransfer > 0 && (maxTransfer + this.calculateAdminFee(maxTransfer)) > balance) {
                                maxTransfer--;
                            }
                            amountInput.value = Math.max(0, maxTransfer);
                        } else {
                            amountInput.value = Math.floor(balance * pct);
                        }
                        updateSummary();
                    });
                });

                cancelBtn?.addEventListener('click', () => ui.closeModal());

                submitBtn?.addEventListener('click', async () => {
                    const toUser = targetInput.value.trim();
                    const amount = parseFloat(amountInput.value);
                    const note = noteInput.value.trim();

                    if (!toUser) {
                        ui.error('Masukkan username penerima!');
                        targetInput.focus();
                        return;
                    }

                    if (!amount || amount <= 0) {
                        ui.error('Masukkan nominal transfer yang valid!');
                        amountInput.focus();
                        return;
                    }

                    submitBtn.disabled = true;
                    submitBtn.textContent = 'Memproses...';

                    try {
                        const payload = await this.sendTransfer({ toUsername: toUser, amount, note });
                        ui.closeModal();
                        import('../ui/HomeScreen.js').then(m => {
                            m.default.updateBalanceCard();
                            m.default.updateRecentTransactions();
                        });
                        // Automatically pop up official transfer receipt modal
                        setTimeout(() => {
                            this.showTransferReceiptModal(payload);
                        }, 250);
                    } catch (e) {
                        submitBtn.disabled = false;
                        submitBtn.textContent = '🚀 Kirim Transfer Sekarang';
                        ui.error(e.message);
                    }
                });
            }
        });
    }

    /**
     * Save transfer receipt to local storage
     */
    saveTransferReceipt(receipt) {
        if (!receipt || !receipt.id) return;
        try {
            const key = 'aura_saved_transfer_receipts';
            const existing = JSON.parse(localStorage.getItem(key) || '[]');
            const filtered = existing.filter(r => r.id !== receipt.id);
            filtered.unshift(receipt);
            localStorage.setItem(key, JSON.stringify(filtered.slice(0, 50)));
        } catch (e) {
            console.warn('[TransferManager] Failed to save receipt:', e);
        }
    }

    /**
     * Retrieve list of saved transfer receipts
     */
    getSavedReceipts() {
        try {
            const key = 'aura_saved_transfer_receipts';
            return JSON.parse(localStorage.getItem(key) || '[]');
        } catch (e) {
            return [];
        }
    }

    /**
     * Display digital transfer receipt modal with instant download PNG button
     */
    showTransferReceiptModal(receipt) {
        if (!receipt) {
            ui.error('Bukti transfer tidak tersedia.');
            return;
        }

        const adminFee = receipt.adminFee !== undefined ? receipt.adminFee : this.calculateAdminFee(receipt.amount);
        const totalDeduction = receipt.totalDeduction || (receipt.amount + adminFee);
        const formattedAmount = financeManager.formatCurrency(receipt.amount);
        const formattedAdminFee = financeManager.formatCurrency(adminFee);
        const formattedTotal = financeManager.formatCurrency(totalDeduction);

        const safeSender = escapeHtml(receipt.from || this.getCurrentUsername());
        const safeTarget = escapeHtml(receipt.to || 'Pemain');
        const safeNote = receipt.note ? escapeHtml(receipt.note) : '';
        const safeId = escapeHtml(receipt.id || 'TRF-' + Date.now());
        const safeGameDate = escapeHtml(String(receipt.gameDate || 'Terkini'));
        const dateStr = new Date(receipt.timestamp || Date.now()).toLocaleString('id-ID', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });

        const content = `
            <div style="display:flex; flex-direction:column; gap:1.1rem; align-items:stretch;">
                <!-- Real Digital Bank Receipt Slip (Clean Paper Style) -->
                <div style="background:#ffffff; color:#0f172a; border-radius:14px; padding:1.5rem 1.4rem; box-shadow:0 10px 30px rgba(0,0,0,0.35); border:1px solid #e2e8f0; font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
                    <!-- Brand Header -->
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; padding-bottom:0.9rem; border-bottom:1px solid #e2e8f0;">
                        <div>
                            <div style="font-size:1.15rem; font-weight:900; letter-spacing:0.5px; color:#0f172a; line-height:1.2;">AURA ASSETS</div>
                            <div style="font-size:0.68rem; color:#64748b; font-weight:700; text-transform:uppercase; letter-spacing:0.6px; margin-top:3px;">Bukti Transfer Dana (P2P)</div>
                        </div>
                        <div style="background:#f1f5f9; border:1px solid #e2e8f0; padding:4px 8px; border-radius:6px; font-size:0.68rem; font-weight:700; color:#475569; font-family:monospace;">
                            BUKTI TRANSAKSI
                        </div>
                    </div>

                    <!-- Status & Amount -->
                    <div style="text-align:center; padding:1.25rem 0 0.85rem 0;">
                        <div style="width:48px; height:48px; border-radius:50%; background:#16a34a; color:#ffffff; display:flex; align-items:center; justify-content:center; margin:0 auto 0.65rem auto; font-size:1.35rem; font-weight:900; box-shadow:0 4px 12px rgba(22,163,74,0.25);">
                            ✓
                        </div>
                        <div style="font-size:0.8rem; font-weight:800; color:#16a34a; text-transform:uppercase; letter-spacing:0.6px;">
                            Transfer Berhasil
                        </div>
                        <div style="font-size:2.2rem; font-weight:900; color:#0f172a; margin:0.35rem 0 0.15rem 0; letter-spacing:-0.5px;">
                            $ ${formattedAmount}
                        </div>
                        <div style="font-size:0.72rem; color:#64748b; font-weight:500;">
                            ${dateStr}
                        </div>
                    </div>

                    <!-- Dashed Line -->
                    <div style="border-top:1px dashed #cbd5e1; margin:0.65rem 0 0.85rem 0;"></div>

                    <!-- Rows Details -->
                    <div style="display:flex; flex-direction:column; gap:0.65rem; font-size:0.82rem;">
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="color:#64748b;">No. Referensi</span>
                            <span style="color:#0f172a; font-family:monospace; font-weight:700; font-size:0.75rem;">${safeId}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="color:#64748b;">Tanggal Game</span>
                            <span style="color:#0f172a; font-weight:600;">Hari ${safeGameDate}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="color:#64748b;">Pengirim</span>
                            <span style="color:#0f172a; font-weight:700;">@${safeSender}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="color:#64748b;">Penerima</span>
                            <span style="color:#0f172a; font-weight:700;">@${safeTarget}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="color:#64748b;">Nominal Transfer</span>
                            <span style="color:#0f172a; font-weight:700;">$ ${formattedAmount}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="color:#64748b;">Biaya Admin ($1 / $100)</span>
                            <span style="color:#b45309; font-weight:700;">$ ${formattedAdminFee}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center; padding-top:5px; border-top:1px solid #f1f5f9;">
                            <span style="color:#0f172a; font-weight:800;">Total Terdebit</span>
                            <span style="color:#0f172a; font-weight:900; font-size:0.95rem;">$ ${formattedTotal}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="color:#64748b;">Status Transaksi</span>
                            <span style="color:#16a34a; font-weight:800;">✓ BERHASIL</span>
                        </div>
                        ${safeNote ? `
                            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.75rem; margin-top:2px;">
                                <span style="color:#64748b; white-space:nowrap;">Catatan</span>
                                <span style="color:#334155; text-align:right; font-style:italic;">"${safeNote}"</span>
                            </div>
                        ` : ''}
                    </div>

                    <!-- Dashed Line -->
                    <div style="border-top:1px dashed #cbd5e1; margin:0.9rem 0 0.75rem 0;"></div>

                    <!-- Receipt Footer Note -->
                    <div style="text-align:center; font-size:0.7rem; color:#64748b; line-height:1.45;">
                        Simpan bukti transfer ini sebagai referensi transaksi yang sah.<br>
                        <span style="color:#94a3b8; font-size:0.65rem;">Aura Assets Financial Services • Jaringan Transfer Realtime</span>
                    </div>
                </div>

                <!-- Actions -->
                <div style="display:flex; gap:0.75rem; margin-top:0.25rem;">
                    <button type="button" id="btn-close-receipt-modal" style="
                        flex:1; padding:0.8rem; border-radius:10px; background:rgba(255,255,255,0.06); border:1px solid var(--border-color); color:var(--text-secondary); font-weight:700; cursor:pointer; font-family:inherit;
                    ">Tutup</button>
                    <button type="button" id="btn-download-receipt-png" style="
                        flex:2; padding:0.8rem; border-radius:10px; background:linear-gradient(135deg, #16a34a 0%, #15803d 100%); border:none; color:#ffffff; font-weight:800; cursor:pointer; font-family:inherit; box-shadow:0 4px 14px rgba(22,163,74,0.35); transition:all 0.2s; display:flex; align-items:center; justify-content:center; gap:6px;
                    " onmouseenter="this.style.filter='brightness(1.1)'" onmouseleave="this.style.filter=''">
                        📥 Unduh Bukti Transfer (PNG)
                    </button>
                </div>
            </div>
        `;

        ui.showModal({
            title: '🧾 Bukti Transfer Resmi',
            content,
            onShow: () => {
                document.getElementById('btn-close-receipt-modal')?.addEventListener('click', () => {
                    ui.closeModal();
                });

                document.getElementById('btn-download-receipt-png')?.addEventListener('click', () => {
                    this.downloadTransferReceipt(receipt);
                });
            }
        });
    }

    /**
     * Export Transfer Receipt as clean, minimalist white-paper PNG (2x Retina Canvas)
     */
    downloadTransferReceipt(receipt) {
        if (!receipt) {
            ui.error('Data bukti transfer tidak ditemukan!');
            return;
        }

        try {
            const adminFee = receipt.adminFee !== undefined ? receipt.adminFee : this.calculateAdminFee(receipt.amount);
            const totalDeduction = receipt.totalDeduction || (receipt.amount + adminFee);
            const formattedAmount = financeManager.formatCurrency(receipt.amount);
            const formattedAdminFee = financeManager.formatCurrency(adminFee);
            const formattedTotal = financeManager.formatCurrency(totalDeduction);

            const dateStr = new Date(receipt.timestamp || Date.now()).toLocaleString('id-ID', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit'
            });

            const W = 540;
            const H = 740;
            const canvas = document.createElement('canvas');
            canvas.width = W * 2;
            canvas.height = H * 2;
            canvas.style.width = W + 'px';
            canvas.style.height = H + 'px';
            const ctx = canvas.getContext('2d');
            ctx.scale(2, 2);

            // 1. Clean Minimalist White Paper Background
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, W, H);

            // Outer subtle border
            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 1;
            ctx.strokeRect(16, 16, W - 32, H - 32);

            // 2. Top Header
            ctx.textAlign = 'left';
            ctx.fillStyle = '#0f172a';
            ctx.font = '900 18px system-ui, -apple-system, sans-serif';
            ctx.fillText('AURA ASSETS', 40, 54);

            ctx.fillStyle = '#64748b';
            ctx.font = '700 9.5px system-ui, -apple-system, sans-serif';
            ctx.fillText('BUKTI TRANSFER DANA (P2P)', 40, 71);

            // Top Right Badge
            ctx.fillStyle = '#f1f5f9';
            this._roundRect(ctx, W - 150, 40, 110, 24, 6, true, false);
            ctx.textAlign = 'center';
            ctx.fillStyle = '#475569';
            ctx.font = '700 9px monospace';
            ctx.fillText('BUKTI TRANSAKSI', W - 95, 55);

            // Solid Divider Line
            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(40, 88);
            ctx.lineTo(W - 40, 88);
            ctx.stroke();

            // 3. Success Circle & Status
            const circleY = 138;
            ctx.beginPath();
            ctx.arc(W / 2, circleY, 24, 0, Math.PI * 2);
            ctx.fillStyle = '#16a34a';
            ctx.fill();

            // White Checkmark
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 3.5;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.beginPath();
            ctx.moveTo(W / 2 - 9, circleY);
            ctx.lineTo(W / 2 - 2, circleY + 7);
            ctx.lineTo(W / 2 + 10, circleY - 6);
            ctx.stroke();

            // Status Text
            ctx.textAlign = 'center';
            ctx.font = '800 12.5px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = '#16a34a';
            ctx.fillText('TRANSFER BERHASIL', W / 2, 186);

            // Big Bold Amount
            ctx.font = '900 32px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = '#0f172a';
            ctx.fillText(`$ ${formattedAmount}`, W / 2, 226);

            // Timestamp
            ctx.font = '500 11px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = '#64748b';
            ctx.fillText(dateStr, W / 2, 246);

            // 4. Dashed Separator
            ctx.setLineDash([5, 4]);
            ctx.strokeStyle = '#cbd5e1';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(40, 272);
            ctx.lineTo(W - 40, 272);
            ctx.stroke();
            ctx.setLineDash([]);

            // 5. Clean Rows Data
            const rows = [
                { label: 'No. Referensi', val: receipt.id || 'N/A', isMono: true },
                { label: 'Tanggal Game', val: `Hari ${receipt.gameDate || 'Terkini'}` },
                { label: 'Pengirim', val: `@${receipt.from || this.getCurrentUsername()}`, isBold: true },
                { label: 'Penerima', val: `@${receipt.to || 'Tujuan'}`, isBold: true },
                { label: 'Nominal Transfer', val: `$ ${formattedAmount}`, isBold: true },
                { label: 'Biaya Admin ($1 / $100)', val: `$ ${formattedAdminFee}`, color: '#b45309' },
                { label: 'Total Terdebit', val: `$ ${formattedTotal}`, isBold: true, isHighlight: true },
                { label: 'Status Transaksi', val: 'BERHASIL', color: '#16a34a', isBold: true },
                { label: 'Catatan / Berita', val: receipt.note ? `"${receipt.note}"` : '—', isItalic: true }
            ];

            let curY = 308;
            rows.forEach((r, idx) => {
                // Label on Left
                ctx.textAlign = 'left';
                ctx.font = r.isHighlight ? '800 12px system-ui, -apple-system, sans-serif' : '600 11.5px system-ui, -apple-system, sans-serif';
                ctx.fillStyle = r.isHighlight ? '#0f172a' : '#64748b';
                ctx.fillText(r.label, 42, curY);

                // Value on Right
                ctx.textAlign = 'right';
                if (r.isMono) {
                    ctx.font = '700 11px monospace';
                    ctx.fillStyle = '#0f172a';
                } else if (r.isHighlight) {
                    ctx.font = '900 13px system-ui, -apple-system, sans-serif';
                    ctx.fillStyle = '#0f172a';
                } else if (r.isBold) {
                    ctx.font = '700 12px system-ui, -apple-system, sans-serif';
                    ctx.fillStyle = r.color || '#0f172a';
                } else if (r.isItalic) {
                    ctx.font = '500 11.5px system-ui, -apple-system, sans-serif';
                    ctx.fillStyle = '#334155';
                } else {
                    ctx.font = '600 11.5px system-ui, -apple-system, sans-serif';
                    ctx.fillStyle = r.color || '#334155';
                }

                // Truncate note if too long
                let displayVal = r.val;
                if (r.isItalic && displayVal.length > 30) {
                    displayVal = displayVal.substring(0, 28) + '..."';
                }
                ctx.fillText(displayVal, W - 42, curY);

                if (idx < rows.length - 1) {
                    ctx.strokeStyle = '#f1f5f9';
                    ctx.beginPath();
                    ctx.moveTo(40, curY + 10);
                    ctx.lineTo(W - 40, curY + 10);
                    ctx.stroke();
                }

                curY += 37;
            });

            // 6. Dashed Separator
            ctx.setLineDash([5, 4]);
            ctx.strokeStyle = '#cbd5e1';
            ctx.beginPath();
            ctx.moveTo(40, 650);
            ctx.lineTo(W - 40, 650);
            ctx.stroke();
            ctx.setLineDash([]);

            // 7. Footer
            ctx.textAlign = 'center';
            const authCode = 'KODE OTORISASI: AA-' + (receipt.id || '').substring(4, 14).toUpperCase();
            ctx.font = '700 9px monospace';
            ctx.fillStyle = '#64748b';
            ctx.fillText(authCode, W / 2, 674);

            ctx.font = '500 10px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = '#64748b';
            ctx.fillText('Simpan bukti transfer ini sebagai referensi transaksi yang sah.', W / 2, 694);

            ctx.font = '500 9px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = '#94a3b8';
            ctx.fillText(`Aura Assets Financial Services • Jaringan Realtime • ${new Date().getFullYear()}`, W / 2, 710);

            // 8. Auto Download PNG
            const link = document.createElement('a');
            const filenameSafeTarget = (receipt.to || 'user').replace(/[^a-zA-Z0-9_-]/g, '');
            const filenameSafeId = (receipt.id || 'id').substring(0, 14);
            link.download = `Bukti_Transfer_${filenameSafeTarget}_${filenameSafeId}.png`;
            link.href = canvas.toDataURL('image/png');
            link.click();

            ui.success('Bukti transfer berhasil diunduh (PNG)!', '📥 Bukti Transfer Disimpan');
        } catch (err) {
            console.error('[TransferManager] Download receipt failed:', err);
            ui.error('Gagal membuat gambar bukti transfer.');
        }
    }

    _roundRect(ctx, x, y, width, height, radius, fill, stroke) {
        ctx.beginPath();
        ctx.moveTo(x + radius, y);
        ctx.lineTo(x + width - radius, y);
        ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
        ctx.lineTo(x + width, y + height - radius);
        ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
        ctx.lineTo(x + radius, y + height);
        ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
        ctx.lineTo(x, y + radius);
        ctx.quadraticCurveTo(x, y, x + radius, y);
        ctx.closePath();
        if (fill) ctx.fill();
        if (stroke) ctx.stroke();
    }
}

// Expose globally for convenience
if (typeof window !== 'undefined') {
    window.downloadTransferReceipt = (receipt) => transferManager.downloadTransferReceipt(receipt);
    window.showTransferReceiptModal = (receipt) => transferManager.showTransferReceiptModal(receipt);
}

export const transferManager = new TransferManager();
export default transferManager;

