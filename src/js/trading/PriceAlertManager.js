/**
 * PriceAlertManager.js - Persistent Watchlist Price Target Alerts
 * Allows players to set price triggers (above/below) for stocks & crypto,
 * notifying via toast, notification center, and sound when triggered.
 */

import gameState from '../core/GameState.js';
import stockMarket from './StockMarket.js';
import cryptoMarket from './CryptoMarket.js';
import ui from '../ui/UIManager.js';

const STORAGE_KEY = 'auraAssets_priceAlerts';

class PriceAlertManager {
    constructor() {
        this._initialized = false;
        this._alerts = this._loadAlerts();
    }

    _normalizeType(type) {
        return (type === 'stocks' || type === 'stock') ? 'stock' : 'crypto';
    }

    _loadAlerts() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
        } catch (_) {
            return [];
        }
    }

    _saveAlerts() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(this._alerts));
        } catch (_) {}
    }

    _formatPrice(price) {
        const p = Number(price) || 0;
        if (p >= 1000) return `$ ${new Intl.NumberFormat('en-US').format(Math.round(p))}`;
        if (p >= 1) return `$ ${p.toFixed(2)}`;
        return `$ ${p.toFixed(4)}`;
    }

    init() {
        if (this._initialized) return;
        this._initialized = true;

        gameState.on('stocksUpdate', () => this.checkAlerts('stock'));
        gameState.on('cryptoUpdate', () => this.checkAlerts('crypto'));
    }

    getAlerts(type = null, symbol = null) {
        if (!type && !symbol) return [...this._alerts];
        const normType = type ? this._normalizeType(type) : null;
        return this._alerts.filter(a => {
            if (normType && a.type !== normType) return false;
            if (symbol && a.symbol !== symbol) return false;
            return true;
        });
    }

    addAlert({ type, symbol, targetPrice, direction }) {
        const normType = this._normalizeType(type);
        const target = Number(targetPrice);
        if (!symbol || !target || isNaN(target) || target <= 0) {
            throw new Error('Harga target alert tidak valid');
        }
        const dir = direction === 'below' ? 'below' : 'above';
        const alert = {
            id: typeof crypto !== 'undefined' && crypto.randomUUID
                ? crypto.randomUUID()
                : `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            type: normType,
            symbol,
            targetPrice: target,
            direction: dir,
            createdAt: Date.now()
        };
        this._alerts.push(alert);
        this._saveAlerts();
        window.dispatchEvent(new CustomEvent('priceAlertsUpdated', { detail: { type: normType, symbol } }));
        return alert;
    }

    removeAlert(id) {
        const prevLen = this._alerts.length;
        this._alerts = this._alerts.filter(a => a.id !== id);
        if (this._alerts.length !== prevLen) {
            this._saveAlerts();
            window.dispatchEvent(new CustomEvent('priceAlertsUpdated'));
        }
    }

    checkAlerts(type) {
        if (this._alerts.length === 0) return;
        const normType = this._normalizeType(type);
        const triggeredIds = new Set();

        for (const alert of this._alerts) {
            if (alert.type !== normType) continue;
            const asset = normType === 'stock'
                ? stockMarket.getStock(alert.symbol)
                : cryptoMarket.getCrypto(alert.symbol);
            if (!asset || typeof asset.price !== 'number') continue;

            const hit = alert.direction === 'above'
                ? asset.price >= alert.targetPrice
                : asset.price <= alert.targetPrice;

            if (hit) {
                triggeredIds.add(alert.id);
                const dirText = alert.direction === 'above' ? 'naik mencapai' : 'turun mencapai';
                const msg = `Target Harga Tercapai: ${alert.symbol} ${dirText} ${this._formatPrice(asset.price)} (Target: ${this._formatPrice(alert.targetPrice)})`;
                ui.success(msg, `Alert Harga ${alert.symbol}`, { deviceNotify: true });

                try {
                    const notifications = gameState.get('notifications') || [];
                    notifications.unshift({
                        id: `alert_${Date.now()}_${alert.symbol}`,
                        title: `Alert Harga ${alert.symbol}`,
                        message: msg,
                        type: 'info',
                        timestamp: Date.now(),
                        read: false
                    });
                    gameState.set('notifications', notifications.slice(0, 50));
                    gameState.set('unreadNotificationsCount', (gameState.get('unreadNotificationsCount') || 0) + 1);
                    ui.updateNotificationBadge?.();
                } catch (_) {}

                try {
                    import('../ui/AuraSound.js').then(m => m.default?.playClick?.());
                } catch (_) {}
            }
        }

        if (triggeredIds.size > 0) {
            this._alerts = this._alerts.filter(a => !triggeredIds.has(a.id));
            this._saveAlerts();
            window.dispatchEvent(new CustomEvent('priceAlertsUpdated'));
        }
    }
}

export const priceAlertManager = new PriceAlertManager();
export default priceAlertManager;
