/**
 * TradingPage.js - Modular Full-Screen Trading Terminal Orchestrator
 * Coordinates:
 *  - ChartEngine: Plotly.js chart display (Line / Candlestick & Volume toggle)
 *  - CandleGenerator: Mathematical OHLC series generator across timeframes (1h, 1d, 1w, 1m)
 *  - OrderPanel: Order form execution (Market/Limit), allocation sliders, position cards
 *  - TradeHistoryPanel: Transaction ledger, filters, and high-res Canvas PNG report generators
 *  - AssetSearchModal: Live query asset search and sector recommendations
 */

import stockMarket from './StockMarket.js';
import cryptoMarket from './CryptoMarket.js';
import financeManager from '../finance/FinanceManager.js';
import gameState from '../core/GameState.js';
import ui from '../ui/UIManager.js';
import { slideInFromRight } from '../ui/Animations.js';
import ChartEngine from './ChartEngine.js';
import candleGenerator from './CandleGenerator.js';
import orderPanel from './panels/OrderPanel.js';
import tradeHistoryPanel from './panels/TradeHistoryPanel.js';
import assetSearchModal from './panels/AssetSearchModal.js';
import { Icons } from '../ui/Icons.js';
import auraEconomy from './AuraEconomyEngine.js';
import { isWatchlisted } from '../ui/views/MarketRows.js';
import priceAlertManager from './PriceAlertManager.js';

class TradingPage {
  constructor() {
    this.currentAsset = null;
    this.assetType = null;
    this.priceHistory = [];
    this.updateInterval = null;
    this.activeTimeframe = '1d';
    this.chart = null;
    this._resizeListener = null;
    this._lastPrice = null;
  }

  /**
   * Helper to fetch active asset object from market
   */
  getAsset() {
    if (!this.currentAsset) return null;
    const isStock = this.assetType === 'stock' || this.assetType === 'stocks';
    const asset = isStock
      ? stockMarket.getStock(this.currentAsset)
      : cryptoMarket.getCrypto(this.currentAsset);
    if (asset && !asset.symbol) {
      asset.symbol = this.currentAsset;
    }
    return asset;
  }

  /**
   * Open trading terminal for a specific asset
   * @param {string} symbol - Asset symbol (e.g. 'AAPL', 'BTC')
   * @param {'stock' | 'crypto'} type - Market type
   */
  open(symbol, type = 'stock') {
    this.currentAsset = symbol;
    this.assetType = type === 'stocks' ? 'stock' : type;

    const asset = this.getAsset();
    if (!asset) {
      ui.error('Asset not found');
      return;
    }

    // Synthesize history if insufficient
    candleGenerator.generatePriceHistory(asset, 300);
    this.priceHistory = [...(asset.priceHistory || [])];

    this.render(asset);
    document.body.classList.add('trading-page-active');

    setTimeout(() => {
      const page = document.getElementById('trading-page');
      if (page) slideInFromRight(page);
      this.startRealTimeUpdates();
      document.dispatchEvent(new CustomEvent('tradingOpened', { detail: { symbol, type: this.assetType } }));
    }, 50);
  }

  /**
   * Render trading terminal layout & subpanels
   */
  render(asset) {
    const initialVol = Math.random() * 1e9;
    const high24h = asset.high24h || asset.price * 1.04;
    const low24h = asset.low24h || asset.price * 0.96;
    const obRatio = this.getOrderBookRatio(asset, this.currentAsset, this.assetType);
    const favActive = isWatchlisted(this.assetType, this.currentAsset);
    const hasAlert = priceAlertManager.getAlerts(this.assetType, this.currentAsset).length > 0;
    this._lastPrice = asset.price;

    const tradingPageHTML = `
      <div id="trading-page" class="trading-page" style="position: absolute; inset: 0; display: flex; flex-direction: column; background: var(--bg-root); z-index: 1000; overflow: hidden; border-radius: 0;">

        <!-- ══ TOP ASSET HEADER (IDENTITAS SAHAM / TOKEN DI ATAS CHART) ════════════════ -->
        <div class="trading-top-asset-header">
          <div class="asset-info-left">
            <button id="btn-search-asset-topbar" class="btn-back trading-asset-switcher" title="Cari Aset (Pindah Chart)">
              <span class="asset-switcher-icon">${this.assetType === 'stock' ? stockMarket.getStockIcon(asset.sector) : asset.icon}</span>
              <span class="asset-switcher-symbol">${this.currentAsset}</span>
              <span class="asset-switcher-caret">${Icons.chevronDown(12)}</span>
            </button>
            <div class="asset-identity-meta">
              <span class="asset-name-text" title="${asset.name}">${asset.name}</span>
              <span class="asset-category-text" title="${asset.category || asset.sector || ''}">
                ${asset.category || asset.sector || (this.assetType === 'stock' ? 'Equities' : 'Crypto')}
              </span>
            </div>
          </div>

          <div class="asset-price-right">
            <div class="trading-header-actions">
              <button type="button" id="btn-trading-alert" class="btn-trading-alert ${hasAlert ? 'has-alert' : ''}" aria-label="Atur Alert Harga" title="Atur Alert Harga Target">
                ${Icons.bell(16)}
                <span class="alert-active-dot" style="display: ${hasAlert ? 'block' : 'none'};"></span>
              </button>
              <button type="button" id="btn-trading-watchlist" class="btn-trading-watchlist ${favActive ? 'active' : ''}" aria-label="${favActive ? 'Hapus dari Watchlist' : 'Tambah ke Watchlist'}" title="${favActive ? 'Hapus dari Watchlist' : 'Tambah ke Watchlist'}">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="${favActive ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
              </button>
            </div>
            <div class="trading-header-price-block">
              <div id="strip-price" class="trading-header-price">
                ${this.formatPrice(asset.price)}
              </div>
              <div id="strip-change" class="trading-header-change" style="
                background: ${(asset.change || 0) >= 0 ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)'};
                color: ${(asset.change || 0) >= 0 ? '#10b981' : '#ef4444'};
              ">
                ${(asset.change || 0) >= 0 ? '+' : ''}${(asset.change || 0).toFixed(2)}%
              </div>
            </div>
          </div>
        </div>

        <!-- ══ MAIN BODY COLUMNS ══════════════════════════════════════ -->
        <div id="trading-main-layout" class="trading-main-layout">
          
          <!-- LEFT COLUMN: CHART & TRADE HISTORY -->
          <div class="trading-left-col">
            
            <!-- Professional Trading Chart Card -->
            <div class="trading-chart-card">
              <div class="trading-chart-toolbar">
                <div class="trading-chart-toolbar-left">
                  <div class="trading-timeframe-toggle" role="group" aria-label="Pilih Timeframe Grafik">
                    <button type="button" class="btn-timeframe ${this.activeTimeframe === '1h' ? 'active' : ''}" data-tf="1h" title="Timeframe 1 Jam">1H</button>
                    <button type="button" class="btn-timeframe ${this.activeTimeframe === '1d' ? 'active' : ''}" data-tf="1d" title="Timeframe 1 Hari">1D</button>
                    <button type="button" class="btn-timeframe ${this.activeTimeframe === '1w' ? 'active' : ''}" data-tf="1w" title="Timeframe 1 Minggu">1W</button>
                    <button type="button" class="btn-timeframe ${this.activeTimeframe === '1m' ? 'active' : ''}" data-tf="1m" title="Timeframe 1 Bulan">1M</button>
                  </div>
                </div>

                <div class="trading-chart-toolbar-right">
                  <div class="trading-chart-type-toggle" role="group" aria-label="Pilih Tipe Grafik">
                    <button type="button" id="btn-chart-type-line" class="btn-chart-type active" title="Grafik Area / Garis">
                      ${Icons.chart(13)}<span>Area</span>
                    </button>
                    <button type="button" id="btn-chart-type-candle" class="btn-chart-type" title="Grafik Candlestick (OHLC)">
                      ${Icons.candle(13)}<span>Candle</span>
                    </button>
                  </div>

                  <button type="button" id="btn-toggle-volume" class="trading-chart-tool-btn" title="Tampilkan / Sembunyikan Volume">
                    ${Icons.volume(13)}<span>Vol</span>
                  </button>

                  <button type="button" id="btn-chart-fit" class="trading-chart-tool-btn trading-chart-fit-btn" title="Reset Zoom / Fit Grafik" aria-label="Reset tampilan grafik">
                    ${Icons.refresh(13)}
                  </button>
                </div>
              </div>

              <div class="trading-chart-stage">
                <div id="chart-ohlc-hud" class="chart-ohlc-hud" aria-live="polite"></div>
                <div id="trading-chart-container">
                  <!-- TradingView Lightweight Charts injected here -->
                </div>
              </div>

              <div class="trading-chart-footer">
                <span class="trading-chart-hint">
                  <span class="trading-chart-hint-dot"></span>
                  Scroll / Pinch untuk Zoom &bull; Geser untuk Pan
                </span>
                <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer" class="trading-tv-credit">
                  Chart by TradingView
                </a>
              </div>
            </div>

            <!-- ══ PARAMETER PASAR & ANALISIS STATISTIK (DI BAWAH CHART) ════════════════ -->
            <div class="trading-params-card">
              <div class="trading-params-header">
                <span style="display: flex; align-items: center; gap: 6px;">
                  <span style="color: var(--accent-primary); display: inline-flex; align-items: center;">${Icons.barChart(15, 'var(--accent-primary)')}</span> Statistik & Parameter Pasar (24h)
                </span>
                <span style="font-size: 0.65rem; color: var(--text-muted); font-weight: 600;">Data Real-time</span>
              </div>

              <div class="trading-params-grid">
                <!-- 24h High -->
                <div class="trading-param-tile">
                  <span class="trading-param-label">
                    <span style="display: inline-flex; align-items: center;">${Icons.arrowUpRight(13, '#10b981')}</span> 24h High
                  </span>
                  <span id="strip-high" class="trading-param-value" style="color: #10b981;">
                    ${this.formatPrice(high24h)}
                  </span>
                </div>

                <!-- 24h Low -->
                <div class="trading-param-tile">
                  <span class="trading-param-label">
                    <span style="display: inline-flex; align-items: center;">${Icons.arrowDownRight(13, '#ef4444')}</span> 24h Low
                  </span>
                  <span id="strip-low" class="trading-param-value" style="color: #ef4444;">
                    ${this.formatPrice(low24h)}
                  </span>
                </div>

                <!-- 24h Volume -->
                <div class="trading-param-tile">
                  <span class="trading-param-label">
                    <span style="display: inline-flex; align-items: center;">${Icons.box(13, 'var(--accent-primary)')}</span> Volume (24h)
                  </span>
                  <span id="strip-volume" class="trading-param-value">
                    ${this.formatVolume(initialVol)}
                  </span>
                </div>

                <!-- Avg Volume -->
                <div class="trading-param-tile">
                  <span class="trading-param-label">
                    <span style="display: inline-flex; align-items: center;">${Icons.activity(13, 'var(--accent-primary)')}</span> Avg Volume
                  </span>
                  <span id="stat-avg-volume" class="trading-param-value">
                    0
                  </span>
                </div>

                <!-- Volatility -->
                <div class="trading-param-tile">
                  <span class="trading-param-label">
                    <span style="display: inline-flex; align-items: center;">${Icons.zap(13, '#10b981')}</span> Volatilitas
                  </span>
                  <span id="stat-volatility" class="trading-param-value" style="color: #10b981;">
                    LOW
                  </span>
                </div>

                <!-- Market Cap (AuraEconomy) -->
                <div class="trading-param-tile">
                  <span class="trading-param-label">
                    <span style="display: inline-flex; align-items: center;">${Icons.coins(13, 'var(--accent-primary)')}</span> Market Cap
                  </span>
                  <span id="strip-market-cap" class="trading-param-value" style="color: #60a5fa; font-weight: 600;">
                    -
                  </span>
                </div>

                <!-- Available Supply Float (AuraEconomy) -->
                <div class="trading-param-tile">
                  <span class="trading-param-label">
                    <span style="display: inline-flex; align-items: center;">${Icons.layers(13, 'var(--accent-primary)')}</span> Suplai Beredar
                  </span>
                  <span id="strip-available-supply" class="trading-param-value" style="font-weight: 600;">
                    -
                  </span>
                </div>
              </div>

              <!-- ══ RASIO VOLUME ORDER BOOK (TEKANAN BELI VS JUAL) ════════════════ -->
              <div class="trading-orderbook-ratio-section">
                <div class="ob-ratio-header">
                  <!-- Beli (Bid) -->
                  <div class="ob-side-stat">
                    <span class="ob-side-label buy" style="display: inline-flex; align-items: center; gap: 4px;">${Icons.circleFilled(7, '#10b981')} Beli (Bid)</span>
                    <span id="ob-buy-pct" class="ob-side-pct buy">${obRatio.buyPct}%</span>
                    <span id="ob-buy-vol" class="ob-side-vol">(${this.formatVolume(obRatio.bidVol)})</span>
                  </div>

                  <!-- Majority Badge -->
                  <span id="ob-majority-badge" class="ob-sentiment-badge ${obRatio.buyPct >= 53 ? 'buy' : (obRatio.sellPct >= 53 ? 'sell' : 'neutral')}" style="display: inline-flex; align-items: center; gap: 4px;">
                    ${obRatio.buyPct >= 53 
                      ? `${Icons.flame(13, '#10b981')} Mayoritas Beli` 
                      : (obRatio.sellPct >= 53 
                        ? `${Icons.arrowDown(13, '#ef4444')} Mayoritas Jual` 
                        : `${Icons.scale(13, '#38bdf8')} Seimbang`)}
                  </span>

                  <!-- Jual (Ask) -->
                  <div class="ob-side-stat">
                    <span id="ob-sell-vol" class="ob-side-vol">(${this.formatVolume(obRatio.askVol)})</span>
                    <span id="ob-sell-pct" class="ob-side-pct sell">${obRatio.sellPct}%</span>
                    <span class="ob-side-label sell" style="display: inline-flex; align-items: center; gap: 4px;">Jual (Ask) ${Icons.circleFilled(7, '#ef4444')}</span>
                  </div>
                </div>

                <!-- Dual-tone Depth Bar -->
                <div class="ob-dual-bar-track" title="Order Book Depth: Tekanan Beli (${obRatio.buyPct}%) vs Jual (${obRatio.sellPct}%)">
                  <div id="ob-buy-bar" class="ob-bar-buy" style="width: ${obRatio.buyPct}%;"></div>
                  <div id="ob-sell-bar" class="ob-bar-sell" style="width: ${obRatio.sellPct}%;"></div>
                </div>

                <!-- Guidance Hint for Trader -->
                <div class="ob-hint-row">
                  <span id="ob-hint-text">
                    ${obRatio.buyPct >= 53
                      ? `${Icons.lightbulb(14, '#f59e0b')} <strong>Mayoritas Beli (${obRatio.buyPct}%):</strong> Trader cenderung akumulasi di order book, tekanan beli dominan.`
                      : (obRatio.sellPct >= 53
                        ? `${Icons.lightbulb(14, '#f59e0b')} <strong>Mayoritas Jual (${obRatio.sellPct}%):</strong> Antrean jual lebih tebal di ask, tekanan distribusi lebih dominan.`
                        : `${Icons.lightbulb(14, '#f59e0b')} <strong>Order Book Seimbang:</strong> Volume penawaran dan permintaan setara, pasar berkonsolidasi.`)
                    }
                  </span>
                  <span style="font-size: 0.62rem; opacity: 0.7; flex-shrink: 0; margin-left: 0.5rem;">Order Book</span>
                </div>
              </div>
            </div>

          </div>

          <!-- RIGHT COLUMN: MODULAR ORDER PANEL, POSITION CARD & TRADE HISTORY -->
          <div class="tp-right-col">
            <div id="trading-order-panel-container">
              ${orderPanel.render(asset, this.assetType)}
            </div>

            <!-- Modular Trade History Panel (Di Bawah Panel Order) -->
            <div id="trading-history-panel-container">
              ${tradeHistoryPanel.render()}
            </div>
          </div>
        </div>

        <!-- ══ MOBILE STICKY QUICK BUY/SELL BAR ═══════════════════════════ -->
        <div id="trading-mobile-sticky-bar" class="trading-mobile-sticky-bar">
          <button type="button" id="btn-mobile-quick-buy" class="trading-sticky-btn trading-sticky-buy">
            ${Icons.arrowUp(15, '#fff')}
            <span>BELI ${this.currentAsset}</span>
          </button>
          <button type="button" id="btn-mobile-quick-sell" class="trading-sticky-btn trading-sticky-sell">
            ${Icons.arrowDown(15, '#fff')}
            <span>JUAL ${this.currentAsset}</span>
          </button>
        </div>
      </div>
    `;

    if (this.chart) {
      this.chart.destroy();
      this.chart = null;
    }

    const viewContainer = document.querySelector('.view-container');
    const existingPage = document.getElementById('trading-page');
    if (existingPage) existingPage.remove();

    // Hide all other view panels to prevent overlap
    document.querySelectorAll('.view-panel').forEach(p => p.style.display = 'none');
    
    // Also hide home sections if visible
    const homeSections = ['view-home', 'balance-card', 'market-pulse-widget', '.quick-actions', 'footer-dashboard-grid'];
    homeSections.forEach(sel => {
      const el = document.querySelector(sel) || document.getElementById(sel);
      if (el) el.style.display = 'none';
    });

    viewContainer.insertAdjacentHTML('beforeend', tradingPageHTML);

    // Global Topbar Back Button
    const topbarLeft = document.querySelector('.app-topbar .topbar-left');
    if (topbarLeft) {
      document.getElementById('btn-close-trading-topbar-global')?.remove();
      const backBtnHTML = `
        <button id="btn-close-trading-topbar-global" class="btn-back" style="width: 38px; height: 38px; display: flex; align-items: center; justify-content: center; background: rgba(255, 255, 255, 0.05); border: 1px solid var(--border-color); border-radius: var(--radius-md); color: var(--text-main); font-size: 1.1rem; font-weight: 700; cursor: pointer; transition: all var(--transition); margin-right: 0.5rem;">
          ←
        </button>
      `;
      topbarLeft.insertAdjacentHTML('afterbegin', backBtnHTML);
      document.getElementById('btn-close-trading-topbar-global')?.addEventListener('click', () => this.close());
    }

    // Initialize Plotly Chart Engine
    this.chart = new ChartEngine('trading-chart-container');
    this.chart.init();
    this.updateChartData();

    // Hide mobile bottom navigation
    const bottomNav = document.querySelector('.app-bottom-nav');
    if (bottomNav) bottomNav.style.display = 'none';

    this.bindEvents();
  }

  /**
   * Start 3-second live ticker updates
   */
  startRealTimeUpdates() {
    if (this.updateInterval) clearInterval(this.updateInterval);
    this.updateInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      this.updatePrice();
    }, 3000);
  }

  /**
   * Stop real-time ticker updates
   */
  stopRealTimeUpdates() {
    if (this.updateInterval) {
      clearInterval(this.updateInterval);
      this.updateInterval = null;
    }
  }

  /**
   * Calculate live or dynamic Order Book Buy vs Sell Ratio
   */
  getOrderBookRatio(asset, symbol, assetType) {
    let bidVol = 0;
    let askVol = 0;

    // 1. Check live authoritative order book if available
    if (assetType === 'stock' && stockMarket?.getOrderBook) {
      const book = stockMarket.getOrderBook(symbol);
      if (book && (book.bids?.length > 0 || book.asks?.length > 0)) {
        bidVol = (book.bids || []).reduce((sum, b) => sum + (Number(b.quantity) || 0), 0);
        askVol = (book.asks || []).reduce((sum, a) => sum + (Number(a.quantity) || 0), 0);
      }
    }

    // 2. If real order book has volume, calculate direct ratio
    if (bidVol + askVol > 0) {
      const buyPct = Math.round((bidVol / (bidVol + askVol)) * 100);
      const sellPct = 100 - buyPct;
      return { buyPct, sellPct, bidVol, askVol, isLive: true };
    }

    // 3. Dynamic order book depth simulation based on price momentum, breaking news & trade flow
    const buyPressure = asset?.recentBuyVolume || 0;
    const sellPressure = asset?.recentSellVolume || 0;
    const netFlow = buyPressure + sellPressure;
    let flowShift = 0;
    if (netFlow > 0) {
      flowShift = ((buyPressure - sellPressure) / netFlow) * 20; // up to ±20% shift from actual trading volume
    }

    const change = asset?.change || 0;
    // Map -5% to +5% change to ~35% - 65% buying pressure + flowShift
    const baseBuy = 50 + Math.max(-25, Math.min(25, change * 2.5)) + flowShift;
    // Subtle tick jitter for organic live exchange depth feel
    const timeFactor = Date.now() / 4000;
    const jitter = Math.sin(timeFactor) * 2 + Math.cos(timeFactor * 1.3) * 1.5;
    const buyPct = Math.max(10, Math.min(90, Math.round(baseBuy + jitter)));
    const sellPct = 100 - buyPct;

    const baseUnit = assetType === 'stock' ? 2500 : 150000;
    const totalEstVol = Math.round(baseUnit * (1 + Math.abs(change) * 0.2) + netFlow * 0.1);
    const estBidVol = Math.round(totalEstVol * (buyPct / 100));
    const estAskVol = totalEstVol - estBidVol;

    return { buyPct, sellPct, bidVol: estBidVol, askVol: estAskVol, isLive: false };
  }

  /**
   * Update Order Book Buy vs Sell Ratio UI elements
   */
  updateOrderBookRatioUI(asset) {
    if (!asset) return;
    const obRatio = this.getOrderBookRatio(asset, this.currentAsset, this.assetType);
    const buyPctEl = document.getElementById('ob-buy-pct');
    const sellPctEl = document.getElementById('ob-sell-pct');
    const buyVolEl = document.getElementById('ob-buy-vol');
    const sellVolEl = document.getElementById('ob-sell-vol');
    const buyBarEl = document.getElementById('ob-buy-bar');
    const sellBarEl = document.getElementById('ob-sell-bar');
    const badgeEl = document.getElementById('ob-majority-badge');
    const hintEl = document.getElementById('ob-hint-text');

    if (buyPctEl) buyPctEl.textContent = `${obRatio.buyPct}%`;
    if (sellPctEl) sellPctEl.textContent = `${obRatio.sellPct}%`;
    if (buyVolEl) buyVolEl.textContent = `(${this.formatVolume(obRatio.bidVol)})`;
    if (sellVolEl) sellVolEl.textContent = `(${this.formatVolume(obRatio.askVol)})`;
    if (buyBarEl) buyBarEl.style.width = `${obRatio.buyPct}%`;
    if (sellBarEl) sellBarEl.style.width = `${obRatio.sellPct}%`;

    if (badgeEl) {
      if (obRatio.buyPct >= 53) {
        badgeEl.className = 'ob-sentiment-badge buy';
        badgeEl.innerHTML = `${Icons.flame(13, '#10b981')} Mayoritas Beli`;
      } else if (obRatio.sellPct >= 53) {
        badgeEl.className = 'ob-sentiment-badge sell';
        badgeEl.innerHTML = `${Icons.arrowDown(13, '#ef4444')} Mayoritas Jual`;
      } else {
        badgeEl.className = 'ob-sentiment-badge neutral';
        badgeEl.innerHTML = `${Icons.scale(13, '#38bdf8')} Seimbang`;
      }
    }

    if (hintEl) {
      if (obRatio.buyPct >= 53) {
        hintEl.innerHTML = `${Icons.lightbulb(14, '#f59e0b')} <strong>Mayoritas Beli (${obRatio.buyPct}%):</strong> Trader cenderung akumulasi di order book, tekanan beli dominan.`;
      } else if (obRatio.sellPct >= 53) {
        hintEl.innerHTML = `${Icons.lightbulb(14, '#f59e0b')} <strong>Mayoritas Jual (${obRatio.sellPct}%):</strong> Antrean jual lebih tebal di ask, tekanan distribusi lebih dominan.`;
      } else {
        hintEl.innerHTML = `${Icons.lightbulb(14, '#f59e0b')} <strong>Order Book Seimbang:</strong> Volume penawaran dan permintaan setara, pasar berkonsolidasi.`;
      }
    }
  }

  /**
   * Periodic price ticker update loop
   */
  updatePrice() {
    const asset = this.getAsset();
    if (!asset) return;

    // Update Top Asset Header Price & 24h Change
    const stripPriceEl = document.getElementById('strip-price');
    const stripChangeEl = document.getElementById('strip-change');
    const stripHighEl = document.getElementById('strip-high');
    const stripLowEl = document.getElementById('strip-low');
    const stripVolumeEl = document.getElementById('strip-volume');

    if (stripPriceEl) {
      stripPriceEl.textContent = this.formatPrice(asset.price);
      if (this._lastPrice !== null && asset.price !== this._lastPrice) {
        const cls = asset.price > this._lastPrice ? 'price-flash-up' : 'price-flash-down';
        stripPriceEl.classList.remove('price-flash-up', 'price-flash-down');
        void stripPriceEl.offsetWidth;
        stripPriceEl.classList.add(cls);
        setTimeout(() => stripPriceEl.classList.remove('price-flash-up', 'price-flash-down'), 350);
      }
      this._lastPrice = asset.price;
    }
    if (stripChangeEl) {
      const changeVal = asset.change || 0;
      stripChangeEl.textContent = `${changeVal >= 0 ? '+' : ''}${changeVal.toFixed(2)}%`;
      stripChangeEl.style.color = changeVal >= 0 ? '#10b981' : '#ef4444';
      stripChangeEl.style.background = changeVal >= 0 ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)';
    }

    // Update Market Analysis Parameters (Under Chart)
    const high24h = asset.high24h || asset.price;
    const low24h = asset.low24h || asset.price;

    if (stripHighEl) {
      stripHighEl.textContent = this.formatPrice(high24h);
    }
    if (stripLowEl) {
      stripLowEl.textContent = this.formatPrice(low24h);
    }
    if (stripVolumeEl) {
      const vol = asset.volume24h || (asset.price * (this.assetType === 'stock' ? 25000 : 500000));
      stripVolumeEl.textContent = this.formatVolume(vol);
    }

    // Update Market Cap & Available Supply (AuraEconomy)
    const ecoAsset = auraEconomy.getAsset(this.currentAsset);
    const stripMarketCapEl = document.getElementById('strip-market-cap');
    const stripSupplyEl = document.getElementById('strip-available-supply');

    if (stripMarketCapEl && ecoAsset) {
      stripMarketCapEl.textContent = this.formatMarketCap(ecoAsset.marketCap);
    }
    if (stripSupplyEl && ecoAsset) {
      const avail = this.formatSupply(ecoAsset.availableSupply);
      const total = this.formatSupply(ecoAsset.totalSupply);
      const pct = ((ecoAsset.availableSupply / (ecoAsset.totalSupply || 1)) * 100).toFixed(1);
      stripSupplyEl.textContent = `${avail} (${pct}%)`;
      stripSupplyEl.title = `Tersedia di AuraAssets: ${avail} dari total ${total} unit`;
    }

    // Update Order Book Buy vs Sell Ratio
    this.updateOrderBookRatioUI(asset);

    this.updateChartData();
    orderPanel.updateOrderTotal(asset, this.assetType);
    orderPanel.updatePositionCard(asset, this.assetType);
    tradeHistoryPanel.updateList();
  }

  /**
   * Refresh chart data using CandleGenerator
   */
  updateChartData() {
    if (!this.chart) return;
    const asset = this.getAsset();
    if (!asset || !asset.priceHistory) return;

    const hist = asset.priceHistory.slice(-300);
    const candles = candleGenerator.convertToCandles(hist, this.activeTimeframe || '1d', asset);

    this.chart.setData(candles);

    // Update Avg Volume and Volatility stats
    const avgVolEl = document.getElementById('stat-avg-volume');
    if (avgVolEl) {
      const avg = Math.round(candles.reduce((acc, c) => acc + c.volume, 0) / (candles.length || 1));
      avgVolEl.textContent = avg.toLocaleString();
    }
    const volEl = document.getElementById('stat-volatility');
    if (volEl) {
      const v = asset.volatility || 0.05;
      volEl.textContent = v > 0.15 ? 'HIGH' : (v > 0.08 ? 'MEDIUM' : 'LOW');
      volEl.style.color = v > 0.15 ? '#ef4444' : (v > 0.08 ? '#f59e0b' : '#10b981');
    }
  }

  /**
   * Switch chart timeframe: 1h, 1d, 1w, 1m
   */
  setTimeframe(tf) {
    if (!['1h', '1d', '1w', '1m'].includes(tf)) return;
    this.activeTimeframe = tf;

    document.querySelectorAll('.btn-timeframe').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tf === tf);
      btn.style.background = '';
      btn.style.color = '';
      btn.style.fontWeight = '';
    });

    this.updateChartData();
  }

  /**
   * Bind event listeners for chart controls, search triggers, and delegate to panels
   */
  bindEvents() {
    const asset = this.getAsset();
    if (!asset) return;

    // Search dialog trigger in top market strip
    document.getElementById('btn-search-asset-topbar')?.addEventListener('click', () => {
      this.openAssetSearch();
    });

    // Watchlist star toggle in header
    document.getElementById('btn-trading-watchlist')?.addEventListener('click', (e) => {
      if (typeof window.toggleMarketWatchlist === 'function') {
        const active = window.toggleMarketWatchlist(this.assetType, this.currentAsset, e);
        const btn = document.getElementById('btn-trading-watchlist');
        if (btn) {
          btn.classList.toggle('active', active);
          btn.setAttribute('aria-label', active ? 'Hapus dari Watchlist' : 'Tambah ke Watchlist');
          btn.setAttribute('title', active ? 'Hapus dari Watchlist' : 'Tambah ke Watchlist');
          const poly = btn.querySelector('svg');
          if (poly) poly.setAttribute('fill', active ? 'currentColor' : 'none');
        }
      }
    });

    // Price Alert modal trigger in header
    document.getElementById('btn-trading-alert')?.addEventListener('click', () => {
      const latestAsset = this.getAsset();
      if (latestAsset) this.showPriceAlertModal(latestAsset);
    });

    if (this._onPriceAlertsUpdated) {
      window.removeEventListener('priceAlertsUpdated', this._onPriceAlertsUpdated);
    }
    this._onPriceAlertsUpdated = () => this._syncAlertIndicator();
    window.addEventListener('priceAlertsUpdated', this._onPriceAlertsUpdated);

    // Mobile sticky quick Buy / Sell bar
    const triggerQuickFooterOrder = (side) => {
      const currentSide = document.querySelector('.order-tab-btn.active')?.dataset.side || 'buy';
      if (currentSide !== side) {
        const targetTab = document.querySelector(`.order-tab-btn[data-side="${side}"]`);
        if (targetTab) targetTab.click();
      }
      document.getElementById('execute-order')?.click();
    };

    document.getElementById('btn-mobile-quick-buy')?.addEventListener('click', () => triggerQuickFooterOrder('buy'));
    document.getElementById('btn-mobile-quick-sell')?.addEventListener('click', () => triggerQuickFooterOrder('sell'));

    // Timeframe selector (1h, 1d, 1w, 1m)
    document.querySelectorAll('.btn-timeframe').forEach(btn => {
      btn.addEventListener('click', () => {
        const tf = btn.dataset.tf;
        if (tf) this.setTimeframe(tf);
      });
    });

    // Switch to Line Chart
    document.getElementById('btn-chart-type-line')?.addEventListener('click', () => {
      if (this.chart) this.chart.setChartType('line');
    });

    // Switch to Candlestick Chart
    document.getElementById('btn-chart-type-candle')?.addEventListener('click', () => {
      if (this.chart) this.chart.setChartType('candlestick');
    });

    // Toggle Volume indicator
    document.getElementById('btn-toggle-volume')?.addEventListener('click', () => {
      if (this.chart) this.chart.toggleVolume();
    });

    // Reset Zoom / Fit Chart
    document.getElementById('btn-chart-fit')?.addEventListener('click', () => {
      if (this.chart) this.chart.fitContent();
    });

    // Bind Order Panel events
    orderPanel.bindEvents({
      asset,
      assetType: this.assetType,
      onOrderExecuted: () => {
        tradeHistoryPanel.updateList();
      },
      onReRender: () => {
        const updatedAsset = this.getAsset();
        if (updatedAsset) this.render(updatedAsset);
      },
      onSharePnl: () => {
        this.downloadPnlCard();
      }
    });

    // Bind Trade History Panel events
    tradeHistoryPanel.bindEvents(this.currentAsset);

    // Listen for live candle refresh from authoritative server
    if (this._onCandlesRefreshed) {
      window.removeEventListener('marketCandlesRefreshed', this._onCandlesRefreshed);
    }
    this._onCandlesRefreshed = (e) => {
      const sym = e.detail?.symbol;
      const currentSym = this.currentAsset?.toUpperCase();
      if (sym && currentSym && sym === currentSym) {
        this.updateChartData();
      }
    };
    window.addEventListener('marketCandlesRefreshed', this._onCandlesRefreshed);

    // Listen for live server order book updates
    this._orderBookHandler = (book) => {
      if (book && book.symbol === this.currentAsset) {
        const a = this.getAsset();
        if (a) this.updateOrderBookRatioUI(a);
      }
    };
    gameState.on('orderBookUpdate', this._orderBookHandler);
  }

  _syncAlertIndicator() {
    const btn = document.getElementById('btn-trading-alert');
    if (!btn || !this.currentAsset) return;
    const hasAlert = priceAlertManager.getAlerts(this.assetType, this.currentAsset).length > 0;
    btn.classList.toggle('has-alert', hasAlert);
    const dot = btn.querySelector('.alert-active-dot');
    if (dot) dot.style.display = hasAlert ? 'block' : 'none';
  }

  showPriceAlertModal(asset) {
    const symbol = this.currentAsset;
    const assetType = this.assetType;

    const renderModalBody = () => {
      const alerts = priceAlertManager.getAlerts(assetType, symbol);
      const listHTML = alerts.length > 0
        ? alerts.map(a => `
            <div class="price-alert-item">
              <div>
                <span class="price-alert-dir ${a.direction}">${a.direction === 'above' ? 'Naik ≥' : 'Turun ≤'}</span>
                <strong style="color:#fff;margin-left:6px;">${this.formatPrice(a.targetPrice)}</strong>
              </div>
              <button type="button" class="btn btn-secondary btn-sm btn-remove-alert" data-alert-id="${a.id}" style="min-height:32px;padding:4px 10px;">Hapus</button>
            </div>
          `).join('')
        : `<div style="font-size:0.78rem;color:var(--text-muted);text-align:center;padding:0.75rem;background:rgba(255,255,255,0.02);border-radius:8px;border:1px dashed rgba(255,255,255,0.1);">Belum ada alert harga aktif untuk ${symbol}.</div>`;

      const defaultTarget = asset.price >= 1 ? (asset.price * 1.05).toFixed(2) : (asset.price * 1.05).toFixed(4);
      const content = `
        <div style="display:flex;flex-direction:column;gap:1rem;">
          <div style="display:flex;justify-content:space-between;align-items:center;padding:0.75rem 0.9rem;background:rgba(255,255,255,0.03);border:1px solid var(--border-color);border-radius:10px;">
            <span style="font-size:0.78rem;color:var(--text-muted);">Harga Pasar ${symbol}</span>
            <strong style="font-size:1rem;color:#fff;">${this.formatPrice(asset.price)}</strong>
          </div>

          <div>
            <div style="font-size:0.72rem;font-weight:700;text-transform:uppercase;color:var(--text-muted);margin-bottom:0.45rem;">Alert Aktif (${alerts.length})</div>
            <div style="display:flex;flex-direction:column;gap:0.4rem;">${listHTML}</div>
          </div>

          <div style="border-top:1px solid rgba(255,255,255,0.08);padding-top:0.85rem;display:flex;flex-direction:column;gap:0.65rem;">
            <div style="font-size:0.75rem;font-weight:700;color:#fff;">Buat Alert Baru</div>
            <div style="display:grid;grid-template-columns:1fr 1.2fr;gap:0.5rem;">
              <select id="alert-direction-select" class="market-filter-select" style="width:100%;min-height:42px;">
                <option value="above">Naik ≥ (Target Atas)</option>
                <option value="below">Turun ≤ (Target Bawah)</option>
              </select>
              <input type="number" inputmode="decimal" step="any" id="alert-target-input" class="form-input" value="${defaultTarget}" style="min-height:42px;font-weight:700;">
            </div>
            <div class="commodity-quick-pills" style="display:flex;gap:0.4rem;flex-wrap:wrap;">
              <button type="button" class="btn-alert-pct" data-offset="-0.05" style="flex:1;padding:6px;border-radius:6px;border:1px solid rgba(239,68,68,0.3);background:rgba(239,68,68,0.08);color:#f87171;font-size:0.74rem;font-weight:700;cursor:pointer;">-5%</button>
              <button type="button" class="btn-alert-pct" data-offset="-0.02" style="flex:1;padding:6px;border-radius:6px;border:1px solid rgba(239,68,68,0.3);background:rgba(239,68,68,0.08);color:#f87171;font-size:0.74rem;font-weight:700;cursor:pointer;">-2%</button>
              <button type="button" class="btn-alert-pct" data-offset="0.02" style="flex:1;padding:6px;border-radius:6px;border:1px solid rgba(16,185,129,0.3);background:rgba(16,185,129,0.08);color:#34d399;font-size:0.74rem;font-weight:700;cursor:pointer;">+2%</button>
              <button type="button" class="btn-alert-pct" data-offset="0.05" style="flex:1;padding:6px;border-radius:6px;border:1px solid rgba(16,185,129,0.3);background:rgba(16,185,129,0.08);color:#34d399;font-size:0.74rem;font-weight:700;cursor:pointer;">+5%</button>
            </div>
            <button type="button" id="btn-save-price-alert" class="btn btn-primary" style="width:100%;min-height:42px;font-weight:800;">Simpan Alert Harga</button>
          </div>
        </div>
      `;

      ui.showModal({
        title: `Alert Harga ${symbol}`,
        content,
        onShow: () => {
          const dirSelect = document.getElementById('alert-direction-select');
          const targetInput = document.getElementById('alert-target-input');

          document.querySelectorAll('.btn-alert-pct').forEach(btn => {
            btn.addEventListener('click', () => {
              const offset = parseFloat(btn.dataset.offset);
              const val = asset.price * (1 + offset);
              if (targetInput) {
                targetInput.value = asset.price >= 1 ? val.toFixed(2) : val.toFixed(4);
              }
              if (dirSelect) {
                dirSelect.value = offset < 0 ? 'below' : 'above';
              }
            });
          });

          document.querySelectorAll('.btn-remove-alert').forEach(btn => {
            btn.addEventListener('click', () => {
              priceAlertManager.removeAlert(btn.dataset.alertId);
              this._syncAlertIndicator();
              renderModalBody();
            });
          });

          document.getElementById('btn-save-price-alert')?.addEventListener('click', () => {
            const targetPrice = parseFloat(targetInput?.value);
            const direction = dirSelect?.value || 'above';
            try {
              priceAlertManager.addAlert({ type: assetType, symbol, targetPrice, direction });
              this._syncAlertIndicator();
              ui.success(`Alert ${symbol} dipasang pada ${this.formatPrice(targetPrice)}`);
              renderModalBody();
            } catch (err) {
              ui.error(err.message);
            }
          });
        }
      });
    };

    renderModalBody();
  }

  /**
   * Open asset search modal
   */
  openAssetSearch() {
    assetSearchModal.open({
      currentSymbol: this.currentAsset,
      currentType: this.assetType,
      onSelectAsset: (symbol, type) => {
        this.open(symbol, type);
      }
    });
  }

  /**
   * Download PnL Card delegate
   */
  downloadPnlCard() {
    const asset = this.getAsset();
    if (asset) {
      tradeHistoryPanel.downloadPnlCard(asset, this.assetType);
    }
  }

  /**
   * Download History Card delegate
   */
  downloadHistoryCard() {
    tradeHistoryPanel.downloadHistoryCard(this.currentAsset);
  }

  /**
   * Open Trade History & Performance Analysis Modal
   */
  openTradeAnalysisModal(tab = 'analysis', tradeId = null) {
    tradeHistoryPanel.openAnalysisModal(this.currentAsset, tab, tradeId);
  }

  /**
   * Render trade history rows delegate
   */
  renderTradeHistoryRows() {
    return tradeHistoryPanel.renderTradeHistoryRows();
  }

  /**
   * Update trade history table delegate
   */
  updateTradeHistoryTable() {
    tradeHistoryPanel.updateList();
  }

  /**
   * Close trading terminal and restore main view state
   */
  close() {
    if (this.chart && typeof this.chart.destroy === 'function') {
      this.chart.destroy();
      this.chart = null;
    }
    if (this._resizeListener) {
      window.removeEventListener('resize', this._resizeListener);
      this._resizeListener = null;
    }
    if (this._orderBookHandler) {
      gameState.off('orderBookUpdate', this._orderBookHandler);
      this._orderBookHandler = null;
    }
    if (this._onCandlesRefreshed) {
      window.removeEventListener('marketCandlesRefreshed', this._onCandlesRefreshed);
      this._onCandlesRefreshed = null;
    }
    if (this._onPriceAlertsUpdated) {
      window.removeEventListener('priceAlertsUpdated', this._onPriceAlertsUpdated);
      this._onPriceAlertsUpdated = null;
    }
    this.stopRealTimeUpdates();

    document.body.classList.remove('trading-page-active');
    document.getElementById('trading-page')?.remove();
    document.getElementById('btn-close-trading-topbar')?.remove();
    document.getElementById('btn-close-trading-topbar-global')?.remove();
    
    const bottomNav = document.querySelector('.app-bottom-nav');
    if (bottomNav) bottomNav.style.display = '';

    // Restore previously active panels
    const activeView = document.querySelector('.nav-btn.active')?.dataset.view || 'home';
    if (activeView === 'home') {
      const homeSections = ['view-home', 'balance-card', 'market-pulse-widget', 'top-movers-widget', '.quick-actions', 'footer-dashboard-grid'];
      homeSections.forEach(sel => {
        const el = document.querySelector(sel) || document.getElementById(sel);
        if (el) el.style.display = '';
      });
    } else {
      const viewEl = document.getElementById('view-' + activeView);
      if (viewEl) viewEl.style.display = 'block';
    }

    this.currentAsset = null;
    this.assetType = null;
    document.dispatchEvent(new CustomEvent('tradingClosed'));
  }

  // Formatting utilities
  formatPrice(price) {
    const num = Number(price);
    if (price === undefined || price === null || !Number.isFinite(num) || num <= 0) return '$ 0';
    if (num >= 1000) return '$ ' + new Intl.NumberFormat('en-US').format(Math.round(num));
    if (num >= 1) return '$ ' + num.toFixed(2);
    if (num >= 0.01) return '$ ' + num.toFixed(4);
    if (num < 0.0001) return '$ ' + num.toFixed(7);
    return '$ ' + num.toFixed(6);
  }

  formatVolume(vol) {
    if (vol >= 1e9) return (vol / 1e9).toFixed(2) + 'B';
    if (vol >= 1e6) return (vol / 1e6).toFixed(2) + 'M';
    return (vol / 1e3).toFixed(2) + 'K';
  }

  formatMarketCap(cap) {
    if (!cap || isNaN(cap)) return '$ 0';
    if (cap >= 1e12) return '$ ' + (cap / 1e12).toFixed(2) + ' T';
    if (cap >= 1e9) return '$ ' + (cap / 1e9).toFixed(2) + ' B';
    if (cap >= 1e6) return '$ ' + (cap / 1e6).toFixed(2) + ' M';
    return '$ ' + new Intl.NumberFormat('en-US').format(Math.round(cap));
  }

  formatSupply(supply) {
    if (!supply || isNaN(supply)) return '0';
    if (supply >= 1e12) return (supply / 1e12).toFixed(2) + ' T';
    if (supply >= 1e9) return (supply / 1e9).toFixed(2) + ' B';
    if (supply >= 1e6) return (supply / 1e6).toFixed(2) + ' M';
    if (supply >= 1e3) return (supply / 1e3).toFixed(2) + ' K';
    return Math.round(supply).toLocaleString();
  }

  calculatePnL(holding, currentPrice) {
    if (!holding) return 0;
    const qty = holding.shares || holding.amount || 0;
    return qty * currentPrice - (holding.totalInvested || 0);
  }

  formatPnL(holding, currentPrice) {
    const pnl = this.calculatePnL(holding, currentPrice);
    const pct = (pnl / (holding.totalInvested || 1)) * 100;
    return `$ ${financeManager.formatCurrency(Math.abs(pnl))} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
  }
}

export const tradingPage = new TradingPage();

if (typeof window !== 'undefined') {
  window.openTradeAnalysisModal = (tab = 'analysis', tradeId = null) => {
    tradingPage.openTradeAnalysisModal(tab, tradeId);
  };
}

export default tradingPage;
