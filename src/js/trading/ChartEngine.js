/**
 * ChartEngine.js - High-Performance Interactive Trading Chart Powered by TradingView Lightweight Charts
 * Features:
 *  - Ultra-lightweight native Canvas financial chart engine
 *  - Incremental live bar updates via series.update() without resetting zoom/pan
 *  - Area/Line Chart & Candlestick Chart (OHLC) with instant switching
 *  - Floating in-canvas OHLC HUD overlay with zero toolbar layout shift
 *  - Touch-friendly pan, pinch-to-zoom, fitContent() reset & Volume overlay
 */

function addChartSeries(chart, lwc, kind, opts = {}) {
    if (typeof chart.addSeries === 'function') {
        const seriesClassMap = {
            area: lwc.AreaSeries,
            candlestick: lwc.CandlestickSeries,
            histogram: lwc.HistogramSeries
        };
        const SeriesType = seriesClassMap[kind];
        if (SeriesType) {
            return chart.addSeries(SeriesType, opts);
        }
    }
    if (kind === 'area' && typeof chart.addAreaSeries === 'function') return chart.addAreaSeries(opts);
    if (kind === 'candlestick' && typeof chart.addCandlestickSeries === 'function') return chart.addCandlestickSeries(opts);
    if (kind === 'histogram' && typeof chart.addHistogramSeries === 'function') return chart.addHistogramSeries(opts);
    throw new Error(`Unsupported Lightweight Charts series type: ${kind}`);
}

export function normalizeChartCandles(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const deduped = new Map();

    for (const c of raw) {
        if (!c) continue;
        let sec = 0;
        if (typeof c.time === 'number') {
            sec = c.time > 1e12 ? Math.floor(c.time / 1000) : Math.floor(c.time);
        } else if (typeof c.time === 'string') {
            const ms = Date.parse(c.time);
            if (!isNaN(ms)) sec = Math.floor(ms / 1000);
        }
        if (!sec || isNaN(sec)) continue;

        const open = Number(c.open);
        const close = Number(c.close);
        if (isNaN(open) || isNaN(close)) continue;

        const rawHigh = Number(c.high);
        const rawLow = Number(c.low);
        const high = isNaN(rawHigh) ? Math.max(open, close) : Math.max(rawHigh, open, close);
        const low = isNaN(rawLow) ? Math.min(open, close) : Math.min(rawLow, open, close);
        const volume = Math.max(0, Number(c.volume) || 0);

        deduped.set(sec, { time: sec, open, high, low, close, volume });
    }

    return Array.from(deduped.values()).sort((a, b) => a.time - b.time);
}

export function getChartPriceFormat(samplePrice) {
    const p = Math.abs(Number(samplePrice) || 0);
    if (p > 0 && p < 0.01) return { type: 'price', precision: 6, minMove: 0.000001 };
    if (p > 0 && p < 1) return { type: 'price', precision: 4, minMove: 0.0001 };
    return { type: 'price', precision: 2, minMove: 0.01 };
}

export function formatChartPrice(price) {
    const num = Number(price);
    if (!Number.isFinite(num)) return '$ --';
    const abs = Math.abs(num);
    const decimals = abs > 0 && abs < 0.01 ? 6 : (abs > 0 && abs < 1 ? 4 : 2);
    const formatted = new Intl.NumberFormat('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals
    }).format(num);
    return `$ ${formatted}`;
}

function formatCompactVolume(vol) {
    const n = Number(vol) || 0;
    if (n <= 0) return '0';
    if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
    return Math.round(n).toLocaleString('en-US');
}

class ChartEngine {
    constructor(containerId) {
        this.containerId = containerId;
        this.container = document.getElementById(containerId);
        this.chartType = 'line'; // 'line' or 'candlestick'
        this.showVolume = false;
        this.data = [];
        this.lwc = null;
        this.chart = null;
        this.mainSeries = null;
        this.volumeSeries = null;
        this._initialized = false;
        this._isRendering = false;
        this._pendingRender = false;
        this._resizeObserver = null;
        this._windowResizeHandler = null;
        this._resizeTimeout = null;
        this._lastWidth = 0;
        this._lastHeight = 0;

        // Incremental update tracking
        this._renderedChartType = null;
        this._renderedShowVolume = null;
        this._renderedFirstTime = null;
        this._renderedLastTime = null;
        this._renderedLength = 0;
        this._renderedIsUp = null;
        this._volumeByTime = new Map();
        this._candleByTime = new Map();
        this._latestCandle = null;
    }

    async init() {
        this.container = document.getElementById(this.containerId);
        if (!this.container) return;

        // Sleek initial loader
        this.container.innerHTML = `
            <div class="chart-loading-state">
                <span class="chart-loading-spinner"></span>
                <span>Memuat Grafik TradingView...</span>
            </div>
        `;

        try {
            this.lwc = await import('lightweight-charts');
            if (!this.container) return;

            this.container.innerHTML = '';

            const width = Math.max(260, this.container.clientWidth || 320);
            const height = Math.max(240, this.container.clientHeight || 340);
            const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768;

            this.chart = this.lwc.createChart(this.container, {
                width,
                height,
                localization: {
                    priceFormatter: (p) => formatChartPrice(p)
                },
                layout: {
                    background: { type: this.lwc.ColorType?.Solid ?? 'solid', color: 'transparent' },
                    textColor: '#9ca3af',
                    fontFamily: "'JetBrains Mono', 'Inter', sans-serif",
                    fontSize: isMobile ? 10 : 11,
                    attributionLogo: false
                },
                grid: {
                    vertLines: { color: 'rgba(255, 255, 255, 0.035)' },
                    horzLines: { color: 'rgba(255, 255, 255, 0.035)' }
                },
                rightPriceScale: {
                    borderColor: 'rgba(255, 255, 255, 0.08)',
                    scaleMargins: { top: 0.16, bottom: this.showVolume ? 0.24 : 0.1 }
                },
                timeScale: {
                    borderColor: 'rgba(255, 255, 255, 0.08)',
                    timeVisible: true,
                    secondsVisible: false,
                    rightOffset: isMobile ? 3 : 6,
                    barSpacing: isMobile ? 6 : 8,
                    minBarSpacing: 3
                },
                crosshair: {
                    mode: this.lwc.CrosshairMode?.Normal ?? 0,
                    vertLine: {
                        color: 'rgba(255, 255, 255, 0.24)',
                        width: 1,
                        style: this.lwc.LineStyle?.Dashed ?? 2,
                        labelBackgroundColor: '#1f2937'
                    },
                    horzLine: {
                        color: 'rgba(255, 255, 255, 0.24)',
                        width: 1,
                        style: this.lwc.LineStyle?.Dashed ?? 2,
                        labelBackgroundColor: '#1f2937'
                    }
                },
                handleScroll: {
                    mouseWheel: true,
                    pressedMouseMove: true,
                    horzTouchDrag: true,
                    vertTouchDrag: false
                },
                handleScale: {
                    axisPressedMouseMove: true,
                    mouseWheel: true,
                    pinch: true
                }
            });

            this.chart.subscribeCrosshairMove((param) => {
                if (!param || !param.time || !param.point || param.point.x < 0 || param.point.y < 0 || !this.mainSeries) {
                    this._renderOhlcHud(this._latestCandle, false);
                    return;
                }

                const cached = this._candleByTime.get(param.time);
                if (cached) {
                    this._renderOhlcHud(cached, true);
                    return;
                }

                const seriesData = param.seriesData?.get(this.mainSeries);
                if (!seriesData) return;

                const closeVal = seriesData.close !== undefined ? seriesData.close : seriesData.value;
                if (typeof closeVal !== 'number') return;

                this._renderOhlcHud({
                    time: param.time,
                    open: seriesData.open ?? closeVal,
                    high: seriesData.high ?? closeVal,
                    low: seriesData.low ?? closeVal,
                    close: closeVal,
                    volume: this._volumeByTime.get(param.time) ?? 0
                }, true);
            });

            this._initialized = true;
            this._lastWidth = width;
            this._lastHeight = height;

            if (this.data && this.data.length > 0) {
                await this.render();
            }

            // Debounced resize handler to prevent layout loops and flickering
            this._handleResize = () => {
                if (!this.chart || !this.container) return;
                const currentWidth = this.container.clientWidth;
                const currentHeight = this.container.clientHeight;
                if (currentWidth <= 0 || currentHeight <= 0) return;

                if (Math.abs(currentWidth - this._lastWidth) < 3 && Math.abs(currentHeight - this._lastHeight) < 3) {
                    return;
                }

                this._lastWidth = currentWidth;
                this._lastHeight = currentHeight;

                if (this._resizeTimeout) cancelAnimationFrame(this._resizeTimeout);
                this._resizeTimeout = requestAnimationFrame(() => {
                    if (this.chart && this.container) {
                        this.chart.applyOptions({
                            width: currentWidth,
                            height: Math.max(240, currentHeight)
                        });
                    }
                });
            };

            this._windowResizeHandler = () => this._handleResize();
            window.addEventListener('resize', this._windowResizeHandler);

            if (typeof ResizeObserver !== 'undefined') {
                this._resizeObserver = new ResizeObserver(() => this._handleResize());
                this._resizeObserver.observe(this.container);
            }
        } catch (err) {
            console.error('Failed to initialize Lightweight Charts:', err);
            if (this.container) {
                this.container.innerHTML = `
                    <div class="chart-loading-state is-error">
                        Gagal memuat pustaka grafik. Periksa koneksi internet.
                    </div>
                `;
            }
        }
    }

    setData(candles) {
        this.data = Array.isArray(candles) ? candles : [];
        if (!this._initialized || !this.chart) return;
        this.render();
    }

    fitContent() {
        if (this.chart) {
            this.chart.timeScale().fitContent();
        }
    }

    setChartType(type) {
        if (type !== 'line' && type !== 'candlestick') return;
        if (this.chartType === type) return;
        this.chartType = type;
        this._syncTypeButtons();
        if (this._initialized && this.data && this.data.length > 0) {
            this.render();
        }
    }

    toggleChartType() {
        const next = this.chartType === 'line' ? 'candlestick' : 'line';
        this.setChartType(next);
        return next;
    }

    toggleVolume() {
        this.showVolume = !this.showVolume;
        this._syncVolumeButton();
        if (this._initialized && this.data && this.data.length > 0) {
            this.render();
        }
        return this.showVolume;
    }

    toggleMA() {
        return this.toggleVolume();
    }

    toggleBB() {
        return false;
    }

    injectPatterns(_pts) {}

    _syncTypeButtons() {
        const lineBtn = document.getElementById('btn-chart-type-line');
        const candleBtn = document.getElementById('btn-chart-type-candle');

        if (lineBtn && candleBtn) {
            lineBtn.classList.toggle('active', this.chartType === 'line');
            candleBtn.classList.toggle('active', this.chartType === 'candlestick');
            lineBtn.style.cssText = '';
            candleBtn.style.cssText = '';
        }
    }

    _syncVolumeButton() {
        const btn = document.getElementById('btn-toggle-volume');
        if (btn) {
            btn.classList.toggle('active', this.showVolume);
            btn.style.cssText = '';
        }
    }

    _formatHudTime(unixSec) {
        if (typeof unixSec !== 'number' || !unixSec) return '--:--';
        const d = new Date(unixSec * 1000);
        return d.toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        });
    }

    _renderOhlcHud(candle, isHover = false) {
        const hudEl = document.getElementById('chart-ohlc-hud');
        if (!hudEl) return;

        if (!candle) {
            hudEl.innerHTML = '';
            hudEl.style.display = 'none';
            return;
        }

        hudEl.style.display = 'inline-flex';
        const isUp = candle.close >= candle.open;
        const toneClass = isUp ? 'is-up' : 'is-down';
        const timeBadge = isHover
            ? `<span class="ohlc-time">${this._formatHudTime(candle.time)}</span>`
            : `<span class="ohlc-live-badge"><span class="ohlc-live-dot"></span>LIVE</span>`;

        const volHtml = candle.volume > 0
            ? `<span class="ohlc-item"><span class="ohlc-label">V</span> <span class="ohlc-val">${formatCompactVolume(candle.volume)}</span></span>`
            : '';

        if (this.chartType === 'candlestick') {
            hudEl.innerHTML = `
                ${timeBadge}
                <span class="ohlc-item"><span class="ohlc-label">O</span> <span class="ohlc-val ${toneClass}">${formatChartPrice(candle.open)}</span></span>
                <span class="ohlc-item"><span class="ohlc-label">H</span> <span class="ohlc-val ${toneClass}">${formatChartPrice(candle.high)}</span></span>
                <span class="ohlc-item"><span class="ohlc-label">L</span> <span class="ohlc-val ${toneClass}">${formatChartPrice(candle.low)}</span></span>
                <span class="ohlc-item"><span class="ohlc-label">C</span> <span class="ohlc-val ${toneClass}">${formatChartPrice(candle.close)}</span></span>
                ${volHtml}
            `;
        } else {
            const baseOpen = candle.open || candle.close || 1;
            const pct = ((candle.close - baseOpen) / baseOpen) * 100;
            const pctStr = `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
            hudEl.innerHTML = `
                ${timeBadge}
                <span class="ohlc-item"><span class="ohlc-val ${toneClass}">${formatChartPrice(candle.close)}</span></span>
                <span class="ohlc-pct ${toneClass}">${pctStr}</span>
                ${volHtml}
            `;
        }
    }

    _clearSeries() {
        if (!this.chart) return;
        if (this.mainSeries) {
            try { this.chart.removeSeries(this.mainSeries); } catch (_) {}
            this.mainSeries = null;
        }
        if (this.volumeSeries) {
            try { this.chart.removeSeries(this.volumeSeries); } catch (_) {}
            this.volumeSeries = null;
        }
    }

    async render() {
        if (!this.chart || !this.lwc || !this.container) return;
        const candles = normalizeChartCandles(this.data);
        if (candles.length === 0) return;

        if (this._isRendering) {
            this._pendingRender = true;
            return;
        }

        this._isRendering = true;

        try {
            const firstCandle = candles[0];
            const lastCandle = candles[candles.length - 1];
            const isUp = lastCandle.close >= firstCandle.close;

            this._volumeByTime.clear();
            this._candleByTime.clear();
            for (const c of candles) {
                this._volumeByTime.set(c.time, c.volume);
                this._candleByTime.set(c.time, c);
            }
            this._latestCandle = lastCandle;

            const canIncrementalUpdate = Boolean(
                this.mainSeries &&
                this._renderedChartType === this.chartType &&
                this._renderedShowVolume === this.showVolume &&
                this._renderedFirstTime === firstCandle.time &&
                this._renderedLastTime !== null &&
                lastCandle.time >= this._renderedLastTime &&
                candles.length >= this._renderedLength &&
                candles.length <= this._renderedLength + 1 &&
                (this.chartType === 'candlestick' || this._renderedIsUp === isUp)
            );

            if (canIncrementalUpdate) {
                if (this.chartType === 'line') {
                    this.mainSeries.update({ time: lastCandle.time, value: lastCandle.close });
                } else {
                    this.mainSeries.update({
                        time: lastCandle.time,
                        open: lastCandle.open,
                        high: lastCandle.high,
                        low: lastCandle.low,
                        close: lastCandle.close
                    });
                }

                if (this.showVolume && this.volumeSeries) {
                    this.volumeSeries.update({
                        time: lastCandle.time,
                        value: lastCandle.volume,
                        color: lastCandle.close >= lastCandle.open ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'
                    });
                }

                this._renderedLastTime = lastCandle.time;
                this._renderedLength = candles.length;
                this._renderOhlcHud(lastCandle, false);
                return;
            }

            // Full series rebuild on asset/timeframe/type/volume change
            this._clearSeries();

            const themeColor = isUp ? '#10b981' : '#ef4444';
            const topColor = isUp ? 'rgba(16, 185, 129, 0.28)' : 'rgba(239, 68, 68, 0.28)';
            const bottomColor = isUp ? 'rgba(16, 185, 129, 0.0)' : 'rgba(239, 68, 68, 0.0)';
            const priceFormat = getChartPriceFormat(lastCandle.close);

            this.chart.priceScale('right').applyOptions({
                scaleMargins: { top: 0.16, bottom: this.showVolume ? 0.24 : 0.1 }
            });

            if (this.chartType === 'line') {
                this.mainSeries = addChartSeries(this.chart, this.lwc, 'area', {
                    lineColor: themeColor,
                    topColor,
                    bottomColor,
                    lineWidth: 2,
                    priceFormat,
                    crosshairMarkerVisible: true,
                    crosshairMarkerRadius: 4,
                    lastValueVisible: true,
                    priceLineVisible: true
                });
                this.mainSeries.setData(candles.map(c => ({ time: c.time, value: c.close })));
            } else {
                this.mainSeries = addChartSeries(this.chart, this.lwc, 'candlestick', {
                    upColor: '#10b981',
                    downColor: '#ef4444',
                    borderVisible: false,
                    wickUpColor: '#10b981',
                    wickDownColor: '#ef4444',
                    priceFormat,
                    lastValueVisible: true,
                    priceLineVisible: true
                });
                this.mainSeries.setData(candles.map(c => ({
                    time: c.time,
                    open: c.open,
                    high: c.high,
                    low: c.low,
                    close: c.close
                })));
            }

            if (this.showVolume) {
                this.volumeSeries = addChartSeries(this.chart, this.lwc, 'histogram', {
                    priceFormat: { type: 'volume' },
                    priceScaleId: 'volume'
                });
                this.chart.priceScale('volume').applyOptions({
                    scaleMargins: { top: 0.78, bottom: 0 }
                });
                this.volumeSeries.setData(candles.map(c => ({
                    time: c.time,
                    value: c.volume,
                    color: c.close >= c.open ? 'rgba(16, 185, 129, 0.35)' : 'rgba(239, 68, 68, 0.35)'
                })));
            }

            this.chart.timeScale().fitContent();

            this._renderedChartType = this.chartType;
            this._renderedShowVolume = this.showVolume;
            this._renderedFirstTime = firstCandle.time;
            this._renderedLastTime = lastCandle.time;
            this._renderedLength = candles.length;
            this._renderedIsUp = isUp;
            this._renderOhlcHud(lastCandle, false);
        } catch (err) {
            console.warn('Lightweight Charts render error:', err);
        } finally {
            this._isRendering = false;
            if (this._pendingRender) {
                this._pendingRender = false;
                this.render();
            }
        }
    }

    destroy() {
        if (this._windowResizeHandler) {
            window.removeEventListener('resize', this._windowResizeHandler);
            this._windowResizeHandler = null;
        }
        if (this._resizeObserver) {
            this._resizeObserver.disconnect();
            this._resizeObserver = null;
        }
        if (this._resizeTimeout) {
            cancelAnimationFrame(this._resizeTimeout);
            this._resizeTimeout = null;
        }
        if (this.chart) {
            try { this.chart.remove(); } catch (_) {}
            this.chart = null;
        }
        this.mainSeries = null;
        this.volumeSeries = null;
        this._initialized = false;
        this._isRendering = false;
        this._pendingRender = false;
        this._renderedChartType = null;
        this._renderedShowVolume = null;
        this._renderedFirstTime = null;
        this._renderedLastTime = null;
        this._renderedLength = 0;
        this._renderedIsUp = null;
        this._volumeByTime.clear();
        this._candleByTime.clear();
        this._latestCandle = null;
    }
}

export default ChartEngine;
